// Clipvault: synced clipboard + end-to-end encrypted vault. No dependencies (Node 24).
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { analyse, fromName } = require('./preview');
const share = require('./sharelink');
const APP_VERSION = require('./package.json').version; // sent in the SSE hello so open pages reload after a deploy

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || '/data';
const PUBLIC_DIR = path.join(__dirname, 'public');
// Hosts the app answers to (guards against DNS rebinding). Comma separated; empty = any.
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const RETENTION_DAYS = Number(process.env.CLIP_RETENTION_DAYS || 7);
// Default life of an unpinned clip (the "burn" timer). Pinning keeps a clip forever.
const DEFAULT_TTL = Number(process.env.CLIP_TTL_HOURS || 24) * 3600;
const MAX_CLIPS = Number(process.env.CLIP_MAX || 500);
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_MB || 2048) * 1024 * 1024;   // per file (a zipped folder is one file)
const MAX_TEXT = 2 * 1024 * 1024;
const MAX_BUNDLE = Number(process.env.MAX_BUNDLE_MB || 2048) * 1024 * 1024;   // per group (keeps zips under 4 GB)
const CHUNK_MAX = 16 * 1024 * 1024;        // one piece of a chunked upload (keeps each request short for the proxy)
const ANALYSE_FULL_MAX = 50 * 1024 * 1024; // files up to this size get full text extraction for previews
const KEEP_FREE = 5 * 1024 * 1024 * 1024;  // refuse uploads that would leave less disk than this
const MAX_BUNDLE_FILES = 1000;

// File contents live on disk (BLOB_DIR), the database only keeps their names. UPLOAD_DIR holds pieces
// of uploads still in progress.
const BLOB_DIR = path.join(DATA_DIR, 'blobs');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
for (const d of [DATA_DIR, BLOB_DIR, UPLOAD_DIR]) fs.mkdirSync(d, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'clipvault.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA secure_delete = ON;  -- deleted clips are overwritten in the database file, not just marked free
  CREATE TABLE IF NOT EXISTS clips (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,            -- text | image | file | bundle (several files / a folder)
    text TEXT,
    blob BLOB,
    mime TEXT,
    filename TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    device TEXT NOT NULL DEFAULT 'Unknown',
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    expires_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS clips_created ON clips(created_at DESC);
  CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE IF NOT EXISTS clip_files (
    id TEXT PRIMARY KEY,
    clip_id TEXT NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
    idx INTEGER NOT NULL,
    name TEXT NOT NULL,           -- path inside the folder, e.g. "Photos/IMG_1.jpg"
    mime TEXT, preview TEXT, size INTEGER NOT NULL, blob BLOB, text TEXT
  );
  CREATE INDEX IF NOT EXISTS clip_files_clip ON clip_files(clip_id, idx);
  CREATE TABLE IF NOT EXISTS vault_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    salt TEXT NOT NULL,
    iterations INTEGER NOT NULL,
    check_iv TEXT NOT NULL,
    check_ct TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS vault_entries (
    id TEXT PRIMARY KEY,
    iv TEXT NOT NULL,
    ct TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

try { db.exec('ALTER TABLE clips ADD COLUMN preview TEXT'); } catch { /* already there */ }
try { db.exec('ALTER TABLE clips ADD COLUMN pending INTEGER NOT NULL DEFAULT 0'); } catch { /* already there */ }
try { db.exec('ALTER TABLE clips ADD COLUMN path TEXT'); } catch { /* already there */ }
try { db.exec('ALTER TABLE clip_files ADD COLUMN path TEXT'); } catch { /* already there */ }
try { db.exec('ALTER TABLE clips ADD COLUMN zip_head TEXT'); } catch { /* already there */ }
try { db.exec('ALTER TABLE clips ADD COLUMN target TEXT'); } catch { /* already there */ }  // send to one device only (null = all)
db.exec('CREATE TABLE IF NOT EXISTS seen_devices (name TEXT PRIMARY KEY, last_seen INTEGER NOT NULL)');  // for "Send to" menus  // {count, first:[…]} for zipped folders

function newBlobName() { return crypto.randomBytes(12).toString('hex'); }

// One-time upgrades for rows saved by older versions
(function migrate() {
  const done = k => db.prepare('SELECT 1 FROM settings WHERE k = ?').get(k);
  const mark = k => db.prepare('INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)').run(k, String(Date.now()));
  if (!done('m1-previews')) {
    const rows = db.prepare("SELECT id, blob, mime, filename FROM clips WHERE kind IN ('image', 'file')").all();
    const upd = db.prepare('UPDATE clips SET kind = ?, mime = ?, preview = ?, text = ? WHERE id = ?');
    for (const r of rows) { const a = analyse(Buffer.from(r.blob), r.mime, r.filename); upd.run(a.kind, a.mime, a.preview, a.text, r.id); }
    mark('m1-previews');
  }
  if (!done('m2-default-ttl')) {
    db.prepare('UPDATE clips SET expires_at = created_at + ? WHERE pinned = 0 AND expires_at IS NULL').run(DEFAULT_TTL * 1000);
    mark('m2-default-ttl');
  }
  if (!done('m3-blobs-to-disk')) {
    let moved = 0;
    for (const table of ['clips', 'clip_files']) {
      const rows = db.prepare(`SELECT id, blob FROM ${table} WHERE blob IS NOT NULL AND path IS NULL`).all();
      const upd = db.prepare(`UPDATE ${table} SET path = ?, blob = NULL WHERE id = ?`);
      for (const r of rows) { const name = newBlobName(); fs.writeFileSync(path.join(BLOB_DIR, name), Buffer.from(r.blob)); upd.run(name, r.id); moved++; }
    }
    mark('m3-blobs-to-disk');
    if (moved) db.exec('VACUUM');
  }
})();

const now = () => Date.now();
const newId = () => crypto.randomBytes(9).toString('base64url');
// Device names may contain emoji (e.g. a phone named "📱"); anything else odd is dropped.
const cleanDevice = d => String(d || 'Unknown').replace(/[^\p{L}\p{N}\p{M}\p{Extended_Pictographic}\u200d\ufe0f ._'\u2019()-]/gu, '').trim().slice(0, 40) || 'Unknown';

// ---------- live events (Server-Sent Events) ----------
const streams = new Map(); // id -> { res, device }
function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const s of streams.values()) s.res.write(msg);
  if (pushHook) try { pushHook(type, data); } catch (e) { console.warn('push', e.message); }
}
let pushHook = null; // set once push.js is loaded (notifications for closed devices)
function presence() {
  const counts = {};
  for (const s of streams.values()) counts[s.device] = (counts[s.device] || 0) + 1;
  return Object.entries(counts).map(([name, tabs]) => ({ name, tabs }));
}
setInterval(() => { for (const s of streams.values()) s.res.write(': ping\n\n'); }, 25000).unref();

// ---------- clips ----------
const clipCols = 'id, kind, mime, filename, size, device, target, pinned, created_at, expires_at, preview, zip_head, substr(text, 1, 20000) AS text, length(text) AS text_len';
function publicClip(row) {
  if (!row) return null;
  const c = { ...row, pinned: !!row.pinned };
  c.truncated = row.text_len > 20000;
  delete c.text_len;
  if (c.zip_head) { try { c.zip = JSON.parse(c.zip_head); } catch {} }
  delete c.zip_head;
  if (c.kind === 'bundle') {
    c.files = db.prepare('SELECT id, name, mime, preview, size FROM clip_files WHERE clip_id = ? ORDER BY name COLLATE NOCASE').all(c.id);
    c.text = null;
  }
  return c;
}
function getClip(id) { return publicClip(db.prepare(`SELECT ${clipCols} FROM clips WHERE id = ?`).get(id)); }

const blobFile = name => path.join(BLOB_DIR, path.basename(name));
function deleteClips(ids, notify = true) {
  const filesOf = db.prepare('SELECT path FROM clip_files WHERE clip_id = ? AND path IS NOT NULL');
  const own = db.prepare('SELECT path FROM clips WHERE id = ?');
  const del = db.prepare('DELETE FROM clips WHERE id = ?');
  for (const id of ids) {
    const names = filesOf.all(id).map(r => r.path);
    const o = own.get(id); if (o && o.path) names.push(o.path);
    del.run(id);
    for (const n of names) { zipCache.delete(n); fs.rm(blobFile(n), { force: true }, () => {}); fs.rm(blobFile(n) + '.jpg', { force: true }, () => {}); }
    if (notify) broadcast('clip-deleted', { id });
  }
  return ids.length;
}

// ---------- uploads that arrive in pieces (big files) ----------
const uploads = new Map(); // uid -> { file, size, received, touched }
function diskFree() { try { const s = fs.statfsSync(DATA_DIR); return s.bavail * s.bsize; } catch { return Infinity; } }
function takeUpload(uid) {
  const u = uploads.get(String(uid || ''));
  if (!u) throw Object.assign(new Error('Upload not found (expired?)'), { status: 404 });
  if (u.received !== u.size) throw Object.assign(new Error(`Upload incomplete: ${u.received} of ${u.size} bytes`), { status: 400 });
  uploads.delete(String(uid));
  return { file: u.file, size: u.size };
}
// Streams a request body into a file (no memory buffering). Returns bytes written.
function bodyToFile(req, file, limit, flags = 'w') {
  return new Promise((resolve, reject) => {
    const ws = fs.createWriteStream(file, { flags });
    let n = 0, failed = false;
    const fail = err => { if (failed) return; failed = true; req.unpipe(ws); ws.destroy(); reject(err); };
    req.on('data', c => { n += c.length; if (n > limit) { fail(Object.assign(new Error('Too large'), { status: 413 })); req.resume(); } });
    req.on('aborted', () => fail(Object.assign(new Error('Upload interrupted'), { status: 400 })));
    req.on('error', fail);
    ws.on('error', fail);
    ws.on('finish', () => { if (!failed) resolve(n); });
    req.pipe(ws);
  });
}
// Gets the file for a POST/PUT: either a finished chunked upload (X-Upload header) or the body itself.
async function incomingFile(req, limit) {
  if (req.headers['x-upload']) { await readBody(req, 1024); return takeUpload(req.headers['x-upload']); }
  const len = Number(req.headers['content-length'] || 0);
  if (len > limit) throw Object.assign(new Error('Too large'), { status: 413 });
  if (len && diskFree() - len < KEEP_FREE) throw Object.assign(new Error('Server disk is nearly full'), { status: 507 });
  const file = path.join(UPLOAD_DIR, newBlobName());
  try { return { file, size: await bodyToFile(req, file, limit) }; }
  catch (e) { fs.rm(file, { force: true }, () => {}); throw e; }
}
function analyseFile(file, size, ctype, filename) {
  if (size <= ANALYSE_FULL_MAX) return analyse(fs.readFileSync(file), ctype, filename);
  const head = Buffer.alloc(65536);
  const fd = fs.openSync(file, 'r');
  try { const n = fs.readSync(fd, head, 0, head.length, 0); return analyse(head.subarray(0, n), ctype, filename); }
  finally { fs.closeSync(fd); }
}
// ---------- names, formatted text and HEIC ----------
const RICH_TEXT = /^(text\/rtf|application\/rtf|text\/html|text\/richtext)$/;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif',
  'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'application/pdf': 'pdf', 'application/zip': 'zip', 'text/plain': 'txt', 'text/csv': 'csv',
  'text/html': 'html', 'text/rtf': 'rtf', 'application/rtf': 'rtf', 'application/json': 'json', 'video/mp4': 'mp4', 'video/quicktime': 'mov',
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/wav': 'wav',
  'application/msword': 'doc', 'application/vnd.ms-excel': 'xls', 'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.android.package-archive': 'apk' };
/** filename="…" or filename*=UTF-8''… from a Content-Disposition header. */
function dispositionName(cd) {
  if (!cd) return '';
  let m = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(cd);
  if (m) { try { return decodeURIComponent(m[1].trim()); } catch {} }
  m = /filename\s*=\s*"?([^";]+)"?/.exec(cd);
  return m ? m[1].trim() : '';
}
/** Every stored file gets a usable name with the right extension, so all devices save and open it the same way. */
function nameWithExt(name, mime, kind) {
  const ext = EXT[mime] || '';
  if (!name) {
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    return `${kind === 'image' ? 'photo' : 'file'}-${stamp}${ext ? '.' + ext : ''}`;
  }
  return /\.\w{1,8}$/.test(name) || !ext ? name : `${name}.${ext}`;
}
/** Plain text from RTF (Apple and Microsoft style): paragraphs, tabs, \'hh and \u escapes; formatting dropped. */
// Windows-1252 characters 0x80-0x9F (€ ‚ ƒ „ … † ‡ ˆ ‰ Š ‹ Œ Ž ‘ ’ “ ” • – — ˜ ™ š › œ ž Ÿ), used by \'hh escapes
const CP1252 = '\u20ac\ufffd\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\ufffd\u017d\ufffd\ufffd\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\ufffd\u017e\u0178';
function rtfToText(rtf) {
  const SKIP = /^(fonttbl|colortbl|stylesheet|info|pict|object|themedata|colorschememapping|latentstyles|datastore|xmlnstbl|listtable|listoverridetable|rsidtbl|generator|header|footer|expandedcolortbl)$/;
  let out = '', i = 0, depth = 0, skipDepth = -1, uc = 1;
  while (i < rtf.length) {
    const ch = rtf[i];
    if (ch === '{') { depth++; i++; continue; }
    if (ch === '}') { if (depth === skipDepth) skipDepth = -1; depth--; i++; continue; }
    if (ch === '\\') {
      const m = /^\\(?:([a-zA-Z]+)(-?\d+)? ?|'([0-9a-fA-F]{2})|([^a-zA-Z]))/.exec(rtf.slice(i, i + 40));
      if (!m) { i++; continue; }
      i += m[0].length;
      if (skipDepth !== -1) continue;
      if (m[3]) { const c = parseInt(m[3], 16); out += c >= 0x80 && c <= 0x9f ? CP1252[c - 0x80] : String.fromCharCode(c); continue; }
      if (m[4]) {
        if (m[4] === '*') skipDepth = depth;
        else if (m[4] === '~') out += ' ';
        else if (m[4] === '\n' || m[4] === '\r') out += '\n';
        else if ('\\{}'.includes(m[4])) out += m[4];
        continue;
      }
      const w = m[1], n = m[2];
      if (SKIP.test(w)) { skipDepth = depth; continue; }
      if (w === 'par' || w === 'line' || w === 'row' || w === 'sect') out += '\n';
      else if (w === 'tab' || w === 'cell') out += '\t';
      else if (w === 'uc') uc = n === undefined ? 1 : Number(n);
      else if (w === 'u') {
        let cp = Number(n); if (cp < 0) cp += 65536;
        out += String.fromCharCode(cp);
        for (let k = 0; k < uc && i < rtf.length; k++) i += rtf.startsWith("\\'", i) ? 4 : 1;   // skip the fallback character
      }
      continue;
    }
    if (ch !== '\r' && ch !== '\n' && skipDepth === -1) out += ch;
    i++;
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
function htmlToText(html) {
  return html.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
}
// HEIC photos are kept as they are; devices that cannot use HEIC (Android, Chrome/Edge previews) ask for
// /raw?as=jpeg, converted once by heif-convert (libheif, installed in the image) and cached next to the file.
const isHeicMime = m => /^image\/hei[cf]$/.test(m || '');
function heicJpeg(stored) {
  const src = blobFile(stored), out = src + '.jpg';
  if (fs.existsSync(out)) return out;
  try { execFileSync('heif-convert', ['-q', '90', src, out + '.tmp.jpg'], { timeout: 60000, stdio: 'ignore' }); }
  catch (e) { console.warn('heic', e.message); return null; }
  const dir = path.dirname(out), base = path.basename(out + '.tmp');
  for (const n of fs.readdirSync(dir)) if (n.startsWith(base) && n !== base + '.jpg') fs.rm(path.join(dir, n), { force: true }, () => {});  // depth maps etc.
  fs.renameSync(out + '.tmp.jpg', out);
  return out;
}
// ---------- reading zip files in place (zipped folders: list, preview and serve single entries) ----------
function readAt(fd, pos, len) { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); return b.subarray(0, n); }
function zipList(file, size) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const tailLen = Math.min(size, 65557);
    const tail = readAt(fd, size - tailLen, tailLen);
    let e = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { e = i; break; }
    if (e < 0) return null;
    const count = tail.readUInt16LE(e + 10), cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
    if (count === 0xffff || cdOff === 0xffffffff || cdSize > 64 * 1024 * 1024 || cdOff + cdSize > size) return null; // zip64 or odd: no listing
    const cd = readAt(fd, cdOff, cdSize);
    const out = [];
    for (let p = 0, i = 0; i < count && p + 46 <= cd.length; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) break;
      const flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10);
      const csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
      const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32), off = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nlen).toString(flags & 0x800 ? 'utf8' : 'latin1');
      if (!name.endsWith('/') && !/(^|\/)__MACOSX\//.test(name)) out.push({ i, name, method, csize, usize, off });
      p += 46 + nlen + xlen + clen;
    }
    return out;
  } catch { return null; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
function zipEntryStart(file, entry) {
  const fd = fs.openSync(file, 'r');
  try { const h = readAt(fd, entry.off, 30); if (h.readUInt32LE(0) !== 0x04034b50) return -1; return entry.off + 30 + h.readUInt16LE(26) + h.readUInt16LE(28); }
  finally { fs.closeSync(fd); }
}
function zipEntryBuffer(file, entry, cap = 25 * 1024 * 1024) {
  if (entry.usize > cap) return null;
  const start = zipEntryStart(file, entry); if (start < 0) return null;
  const fd = fs.openSync(file, 'r');
  try {
    const raw = readAt(fd, start, entry.csize);
    if (entry.method === 0) return raw;
    if (entry.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: cap });
  } catch { return null; } finally { fs.closeSync(fd); }
  return null;
}
const zipCache = new Map(); // stored name -> entries (zip contents never change once stored)
function zipEntries(stored, size) {
  if (!zipCache.has(stored)) { if (zipCache.size > 50) zipCache.clear(); zipCache.set(stored, zipList(blobFile(stored), size)); }
  return zipCache.get(stored);
}
function zipSummary(list) {
  const shown = list.map(e => ({ id: e.i, name: e.name, size: e.usize, preview: fromName(e.name).preview }));
  return { head: JSON.stringify({ count: list.length, first: shown.slice(0, 8) }), names: list.map(e => e.name).join('\n').slice(0, 200000) };
}

// Moves an incoming file into permanent storage; synchronous so the sweeper can never see it half-done.
function keepFile(file) { const name = newBlobName(); fs.renameSync(file, blobFile(name)); return name; }

// Hourly: drop stale upload pieces and any stored file the database no longer knows about.
function sweep() {
  const t = now();
  for (const [uid, u] of uploads) if (t - u.touched > 6 * 3600e3) { uploads.delete(uid); fs.rm(u.file, { force: true }, () => {}); }
  const live = new Set([...uploads.values()].map(u => path.basename(u.file)));
  for (const f of fs.readdirSync(UPLOAD_DIR)) {
    if (live.has(f)) continue;
    try { if (t - fs.statSync(path.join(UPLOAD_DIR, f)).mtimeMs > 6 * 3600e3) fs.rmSync(path.join(UPLOAD_DIR, f), { force: true }); } catch {}
  }
  const known = new Set([...db.prepare('SELECT path FROM clips WHERE path IS NOT NULL').all(), ...db.prepare('SELECT path FROM clip_files WHERE path IS NOT NULL').all()].map(r => r.path));
  for (const f of fs.readdirSync(BLOB_DIR)) if (!known.has(f)) fs.rmSync(path.join(BLOB_DIR, f), { force: true });
}
setInterval(sweep, 3600e3).unref();
setTimeout(sweep, 60e3).unref();

function prune() {
  const t = now();
  const expired = db.prepare('SELECT id FROM clips WHERE pinned = 0 AND expires_at IS NOT NULL AND expires_at <= ?').all(t);
  const old = db.prepare('SELECT id FROM clips WHERE pinned = 0 AND created_at < ?').all(t - RETENTION_DAYS * 864e5);
  const over = db.prepare('SELECT id FROM clips WHERE pinned = 0 ORDER BY created_at DESC LIMIT -1 OFFSET ?').all(MAX_CLIPS);
  const stale = db.prepare('SELECT id FROM clips WHERE pending = 1 AND created_at < ?').all(t - 3600e3); // abandoned uploads
  deleteClips([...new Set([...expired, ...old, ...over, ...stale].map(r => r.id))]);
}
setInterval(prune, 15000).unref();
// Older versions could register a file clip whose bytes stayed on the sending device (column on_device, set
// by the removed local-first sharing). Those bytes will never arrive now, so such clips are dropped at start.
// (The old columns stay in the table; a database that never had them simply throws here.)
try { deleteClips(db.prepare('SELECT id FROM clips WHERE on_device = 1').all().map(r => r.id), false); } catch { /* no such column */ }

function clampTtl(v) {
  const n = Number(v);
  return n > 0 ? Math.min(n, 30 * 86400) : DEFAULT_TTL;
}
// Secrets copied from the vault: the browser sends a SHA-256 of the value right before copying it,
// and any clip with that exact text is dropped for a few minutes (so the laptop helper, another tab
// or another browser cannot push a password into the shared history). Kept in memory only.
const suppressed = new Map(); // sha256 hex -> expiry ms
const sha256 = t => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
// Passwords copied on one device: pushed live to the other devices' open streams, and kept IN MEMORY ONLY
// for 60 s so a device whose Clipvault is closed (iPad Shortcut / Control Center "Get latest") can still fetch it.
let pendingSecret = null;   // { from, text, at, clear }
function relaySecret(from, text, clear = 60) {
  const c = Math.min(Math.max(Number(clear) || 0, 0), 600);
  pendingSecret = { from, text, at: now(), clear: c };
  setTimeout(() => { if (pendingSecret && now() - pendingSecret.at >= 60000) pendingSecret = null; }, 61000).unref?.();
  const msg = `event: secret\ndata: ${JSON.stringify({ from, text, clear: c })}\n\n`;
  let n = 0;
  for (const st of streams.values()) if (st.device !== from) { st.res.write(msg); n++; }
  return n;
}
function freshSecretFor(requester) {
  const ps = pendingSecret;
  if (!ps || now() - ps.at > 60000) return null;
  return ps.from === requester ? null : ps;
}
function isSuppressed(text) {
  const t = now();
  for (const [h, exp] of suppressed) if (exp <= t) suppressed.delete(h);
  return suppressed.has(sha256(text)) || suppressed.has(sha256(text.trim()));
}

// Echo guard: a device that just received a clip puts it on its clipboard, and its helper (or an open
// browser tab) may see that as a fresh copy and send it straight back. The same text sent again within
// ECHO_WINDOW is treated as the clip that already exists, ignoring CRLF/LF and surrounding whitespace.
const ECHO_WINDOW = 120 * 1000;
const normText = t => String(t).replace(/\r\n?/g, '\n').trim();
function recentTwin(text) {
  const n = normText(text);
  const rows = db.prepare(`SELECT id, text FROM clips WHERE kind = 'text' AND pending = 0 AND created_at > ? ORDER BY created_at DESC LIMIT 20`)
    .all(now() - ECHO_WINDOW);
  const hit = rows.find(r => r.text != null && normText(r.text) === n);
  return hit ? getClip(hit.id) : null;
}

// "Send to" one device: from X-Target / ?to= / body.target. Empty or "All devices" means everyone.
const cleanTarget = t => { const s = String(t || '').trim(); return !s || /^all( devices)?$/i.test(s) ? null : cleanDevice(s); };
function addClip({ kind, text = null, stored = null, size = 0, mime = null, filename = null, preview = null, zipHead = null, device, ttl, target = null }) {
  if (kind === 'text') { const twin = recentTwin(text); if (twin) return { ...twin, duplicate: true }; }
  const id = newId();
  const t = now();
  if (kind === 'text') size = Buffer.byteLength(text);
  const expires = t + clampTtl(ttl) * 1000;
  db.prepare(`INSERT INTO clips (id, kind, text, path, mime, filename, size, device, created_at, expires_at, preview, zip_head, target)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, kind, text, stored, mime, filename, size, cleanDevice(device), t, expires, preview, zipHead, cleanTarget(target));
  const clip = getClip(id);
  broadcast('clip', clip);
  prune();
  return clip;
}

// ---------- helpers ----------
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), clipboard-read=(self), clipboard-write=(self)',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};
function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const payload = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    ...SEC_HEADERS,
    'Content-Type': isBuf || typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(payload);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req, limit = MAX_TEXT) {
  const buf = await readBody(req, limit);
  try { return JSON.parse(buf.toString('utf8') || '{}'); }
  catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
}
const B64 = /^[A-Za-z0-9+/=_-]{1,4000000}$/;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};
function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, 'Not found');
  fs.readFile(file, (err, data) => {
    if (err) {
      // SPA fallback for unknown non-file paths
      if (!path.extname(p)) return serveStatic(req, res, '/');
      return send(res, 404, 'Not found');
    }
    const ext = path.extname(file);
    res.writeHead(200, {
      ...SEC_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // the app shell is always revalidated, so an installed app never runs an old UI
      'Cache-Control': ['.html', '.js', '.css', '.webmanifest'].includes(ext) ? 'no-cache' : 'public, max-age=300',
    });
    res.end(data);
  });
}

// ---------- secret broker (see broker.js) ----------
const brokerHandle = require('./broker')({ db, dataDir: DATA_DIR, send, readJson, broadcast, now });
const push = require('./push')({ db, dataDir: DATA_DIR, send, readJson, now, origin: process.env.PUBLIC_ORIGIN || 'http://127.0.0.1:' + PORT });
pushHook = push.onEvent;

// ---------- request handling ----------
// Takes what visitors dropped on the public page into the clipboard, then deletes it there.
let pulling = false;
async function pullPublicInbox() {
  if (!share.configured || pulling) return;
  pulling = true;
  try {
    const list = await share.call('GET', '/_in/inbox');
    if (list.status !== 200) return;
    for (const it of (share.json(list).items || []).slice(0, 20)) {
      const raw = await share.call('GET', `/_in/inbox/${encodeURIComponent(it.id)}`);
      if (raw.status !== 200) continue;
      if (it.kind === 'text') {
        const text = raw.body.toString('utf8');
        if (text.trim()) addClip({ kind: 'text', text, device: 'Public page' });
      } else {
        const file = path.join(UPLOAD_DIR, newBlobName());
        fs.writeFileSync(file, raw.body);
        try {
          const a = analyseFile(file, raw.body.length, it.mime || 'application/octet-stream', it.name);
          const filename = nameWithExt(String(it.name || 'file').replace(/[\\/\r\n"]/g, '_').slice(0, 120), a.mime, a.kind);
          addClip({ kind: a.kind, stored: keepFile(file), size: raw.body.length, mime: a.mime, preview: a.preview, text: a.text, filename, device: 'Public page' });
        } finally { fs.rm(file, { force: true }, () => {}); }
      }
      await share.call('DELETE', `/_in/items/${encodeURIComponent(it.id)}`);
    }
  } finally { pulling = false; }
}
if (share.configured) setInterval(() => {
  if ((db.prepare("SELECT v FROM settings WHERE k = 'public_on'").get() || {}).v === '1') pullPublicInbox().catch(() => {});
}, 15000).unref();

async function handle(req, res) {
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  if (ALLOWED_HOSTS.length && !ALLOWED_HOSTS.includes(host) && host !== 'localhost' && host !== '127.0.0.1') {
    return send(res, 421, 'Unknown host');
  }
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const method = req.method;

  if (p === '/healthz') return send(res, 200, 'ok');
  if (!p.startsWith('/api/')) {
    if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(req, res, p);
  }

  // CSRF guard: every state-changing API call needs the custom header (forces a CORS preflight,
  // which this server never answers) and, if the browser sends an Origin, it must be our own.
  if (method !== 'GET' && method !== 'HEAD') {
    if (req.headers['x-clipvault'] !== '1') return send(res, 403, { error: 'Missing X-Clipvault header' });
    const origin = req.headers.origin;
    if (origin) {
      try { if (new URL(origin).hostname.toLowerCase() !== host) return send(res, 403, { error: 'Bad origin' }); }
      catch { return send(res, 403, { error: 'Bad origin' }); }
    }
  }

  if (p.startsWith('/api/broker/')) return brokerHandle(req, res, p, method);
  if (p.startsWith('/api/push/')) return push.handle(req, res, p, method);

  // Senders without a name (e.g. an iPad Shortcut) are named after their app instead of 'Unknown'.
  const uaName = ua => /BackgroundShortcutRunner|Shortcuts|Clipvault(iOS|Widgets)|iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone'
    : /Dalvik|Android/.test(ua) ? 'Android phone' : /Windows/.test(ua) ? 'Windows laptop' : 'Unknown';
  let device = req.headers['x-device'] || url.searchParams.get('device') || uaName(String(req.headers['user-agent'] || ''));
  try { device = decodeURIComponent(device); } catch { /* keep as sent */ }
  let m;

  // --- live stream ---
  if (p === '/api/events' && method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const sid = newId();
    // remember real devices for "Send to" menus; the pages inside the Android and Windows apps have their own
    // names next to the apps', so only the apps themselves and ordinary browsers count
    const ua = String(req.headers['user-agent'] || '');
    streams.set(sid, { res, device: cleanDevice(device) });
    if (!(/^Mozilla/.test(ua) && /ClipvaultApp\/|ClipvaultDesktop\//.test(ua)))
      db.prepare('INSERT INTO seen_devices (name, last_seen) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET last_seen = excluded.last_seen').run(cleanDevice(device), now());
    res.write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ sid, ver: APP_VERSION })}\n\n`);
    broadcast('presence', presence());
    req.on('close', () => { streams.delete(sid); broadcast('presence', presence()); });
    return;
  }

  // --- clips ---
  if (p === '/api/clips' && method === 'GET') {
    const rows = db.prepare(`SELECT ${clipCols} FROM clips WHERE pending = 0 ORDER BY pinned DESC, created_at DESC LIMIT ?`).all(MAX_CLIPS);
    return send(res, 200, { clips: rows.map(publicClip), devices: presence(), retentionDays: RETENTION_DAYS });
  }
  if (p === '/api/clips' && method === 'POST') {
    const ttl = req.headers['x-ttl'] || url.searchParams.get('ttl') || 0;
    let target = '';
    try { target = decodeURIComponent(String(req.headers['x-target'] || url.searchParams.get('to') || '')); } catch { target = String(req.headers['x-target'] || ''); }
    let ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ctype === 'application/json') {
      const body = await readJson(req);
      const text = typeof body.text === 'string' ? body.text : '';
      if (!text.trim()) return send(res, 400, { error: 'Empty text' });
      if (isSuppressed(text)) return send(res, 200, { ignored: true, reason: 'vault secret', relayed: relaySecret(cleanDevice(device), text, 60) });
      return send(res, 201, addClip({ kind: 'text', text, device: body.device || device, ttl: body.ttl || ttl, target: body.target || target }));
    }
    let filename = null;
    try { filename = decodeURIComponent(String(req.headers['x-filename'] || '')); } catch { filename = String(req.headers['x-filename']); }
    if (!filename) filename = dispositionName(req.headers['content-disposition']);   // a name sent the standard way
    filename = filename.replace(/[\\/\r\n"]/g, '_').slice(0, 120) || null;
    const inc = await incomingFile(req, MAX_UPLOAD);
    try {
      if (!inc.size) return send(res, 400, { error: 'Empty body' });
      // Text, also when it comes as formatted text (copying in Safari or Notes gives the iPad Shortcut RTF or HTML)
      // and when the name is just a label without extension ("Text", "Clipboard")
      const textish = ctype === 'text/plain' || !ctype || RICH_TEXT.test(ctype);
      // a real extension has a letter: the iPad names clipboard text "Clipboard 12. Nov 2026 at 20.22" (".22" is the time)
      const realExt = filename && /\.(?=\w*[a-z])\w{1,8}$/i.test(filename) && !/^(clipboard|text|zwischenablage|presse-papiers)\b/i.test(filename);
      if (textish && !realExt && inc.size <= MAX_TEXT) {
        const raw = fs.readFileSync(inc.file, 'utf8');
        const text = /rtf/.test(ctype) || raw.startsWith('{\\rtf') ? rtfToText(raw) : /html/.test(ctype) ? htmlToText(raw) : raw;
        if (!text.trim()) return send(res, 400, { error: 'Empty text' });
        if (isSuppressed(text)) return send(res, 200, { ignored: true, reason: 'vault secret', relayed: relaySecret(cleanDevice(device), text, 60) });
        return send(res, 201, addClip({ kind: 'text', text, device, ttl, target }));
      }
      const a = analyseFile(inc.file, inc.size, ctype, filename);
      filename = nameWithExt(filename, a.mime, a.kind);
      let zipHead = null;
      if (a.mime === 'application/zip') {
        const list = zipList(inc.file, inc.size);
        if (list && list.length) { const z = zipSummary(list); a.preview = 'zip'; a.text = z.names; zipHead = z.head; }
      }
      const stored = keepFile(inc.file);
      return send(res, 201, addClip({ kind: a.kind, stored, size: inc.size, mime: a.mime, preview: a.preview, text: a.text, zipHead, filename, device, ttl, target }));
    } finally { fs.rm(inc.file, { force: true }, () => {}); }
  }
  // Chunked upload for big files: POST {size} -> {uid}; PUT pieces in order with X-Offset; then use
  // the uid as X-Upload on POST /api/clips or PUT /api/clips/:id/files.
  if (p === '/api/uploads' && method === 'POST') {
    const b = await readJson(req, 4096);
    const size = Number(b.size);
    if (!(size > 0)) return send(res, 400, { error: 'Bad size' });
    if (size > MAX_UPLOAD) return send(res, 413, { error: `Files up to ${MAX_UPLOAD / 1073741824} GB` });
    if (diskFree() - size < KEEP_FREE) return send(res, 507, { error: 'Server disk is nearly full' });
    const uid = newId();
    const file = path.join(UPLOAD_DIR, newBlobName());
    fs.writeFileSync(file, '');
    uploads.set(uid, { file, size, received: 0, touched: now() });
    return send(res, 201, { uid, chunk: 8 * 1024 * 1024 });
  }
  if ((m = p.match(/^\/api\/uploads\/([\w-]{6,20})$/)) && method === 'PUT') {
    const u = uploads.get(m[1]);
    if (!u) return send(res, 404, { error: 'Upload not found (expired?)' });
    if (Number(req.headers['x-offset']) !== u.received) { req.resume(); return send(res, 409, { error: 'Wrong offset', received: u.received }); }
    const before = u.received;
    try {
      const n = await bodyToFile(req, u.file, Math.min(CHUNK_MAX, u.size - before), 'a');
      u.received = before + n; u.touched = now();
    } catch (e) {
      try { fs.truncateSync(u.file, before); } catch {}
      u.received = before;
      throw e;
    }
    return send(res, 200, { received: u.received });
  }
  if ((m = p.match(/^\/api\/uploads\/([\w-]{6,20})$/)) && method === 'DELETE') {
    const u = uploads.get(m[1]);
    if (u) { uploads.delete(m[1]); fs.rm(u.file, { force: true }, () => {}); }
    return send(res, 200, { ok: true });
  }
  if (p === '/api/clips/suppress' && method === 'POST') {
    const b = await readJson(req, 4096);
    if (!/^[0-9a-f]{64}$/.test(b.hash || '')) return send(res, 400, { error: 'Bad hash' });
    if (suppressed.size > 1000) suppressed.clear();
    suppressed.set(b.hash, now() + Math.min(Math.max(Number(b.seconds) || 120, 10), 600) * 1000);
    return send(res, 200, { ok: true });
  }
  // A password copied from the vault, handed to the other devices' apps right now: never stored, logged or pushed.
  // The apps put it on the clipboard (out of clipboard history) and clear it after `clear` seconds.
  if (p === '/api/clips/secret' && method === 'POST') {
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const b = ct === 'application/json' ? await readJson(req, 16384)
      : { text: (await readBody(req, 16384)).toString('utf8').replace(/\r?\n$/, ''), clear: url.searchParams.get('clear') || 60 };
    const text = typeof b.text === 'string' ? b.text : '';
    if (!text || text.length > 8192) return send(res, 400, { error: 'Bad secret' });
    return send(res, 200, { delivered: relaySecret(cleanDevice(device), text, b.clear) });
  }
  if (p === '/api/clips' && method === 'DELETE') {
    const ids = db.prepare('SELECT id FROM clips WHERE pinned = 0 AND pending = 0').all().map(r => r.id);
    return send(res, 200, { deleted: deleteClips(ids) });
  }
  // id + device + kind of the newest clip, for the desktop helpers: "id\tdevice\tkind"
  if (p === '/api/clips/latest.id' && method === 'GET') {
    const row = db.prepare('SELECT id, device, kind FROM clips WHERE pending = 0 ORDER BY created_at DESC LIMIT 1').get();
    return send(res, 200, row ? `${row.id}\t${row.device}\t${row.kind}` : '');
  }
  // latest clip, handy for iOS Shortcuts / curl: /api/clips/latest(.txt)
  if ((m = p.match(/^\/api\/clips\/latest(\.txt|\/raw)?$/)) && method === 'GET') {
    // ?not=iPad skips clips sent from that device (the iPad Shortcut "Get latest clip" wants the others')
    const not = url.searchParams.get('not');
    const me = not ? cleanDevice(not) : '';
    // never app releases or clips sent to another device
    const skip = "pending = 0 AND kind != 'bundle' AND device NOT IN ('Clipvault release', 'DevCon release') AND (target IS NULL OR target = '' OR target = ?)";
    const row = not
      ? db.prepare(`SELECT id, created_at FROM clips WHERE ${skip} AND device IS NOT ? ORDER BY created_at DESC LIMIT 1`).get(me, me)
      : db.prepare(`SELECT id, created_at FROM clips WHERE ${skip} ORDER BY created_at DESC LIMIT 1`).get(me);
    const ps = m[1] ? freshSecretFor(me) : null;
    if (ps && (!row || ps.at >= row.created_at)) return send(res, 200, ps.text, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Clipvault-Secret': '1' });
    if (!row) return send(res, 404, m[1] ? '' : { error: 'No clips' });
    // ?max=25 (MB): a bigger clip is not handed to the iPad clipboard, just a short note instead
    const max = Number(url.searchParams.get('max')) * 1048576;
    if (m[1] && max > 0) {
      const big = db.prepare('SELECT filename, size FROM clips WHERE id = ?').get(row.id);
      if (big.size > max) return send(res, 200, `Too big for the clipboard (${Math.round(big.size / 1048576)} MB): open Clipvault to download ${big.filename || 'it'}.`, { 'X-Clipvault-Too-Big': '1' });
    }
    if (m[1]) return sendRaw(res, row.id, false);
    return send(res, 200, getClip(row.id));
  }
  // Device names for "Send to" menus (the iPad Share shortcut): devices that sent something lately or get notifications.
  // (Online page names are left out: the page inside the Android app has its own name next to the app's.)
  if ((m = p.match(/^\/api\/devices(\.txt)?$/)) && method === 'GET') {
    const skip = new Set(['Clipvault release', 'Claude', 'Claude test', 'cvkeys', 'check', 'Unknown']);
    const names = new Set();
    for (const r of db.prepare('SELECT name FROM seen_devices WHERE last_seen > ?').all(now() - 30 * 864e5)) names.add(r.name);
    for (const r of db.prepare('SELECT DISTINCT device FROM clips WHERE created_at > ? ORDER BY created_at DESC').all(now() - 30 * 864e5)) names.add(r.device);
    try { for (const r of db.prepare('SELECT DISTINCT device FROM push_subs WHERE device IS NOT NULL').all()) names.add(r.device); } catch {}
    const list = [...names].filter(n => n && !skip.has(n)).sort((a, b) => a.localeCompare(b));
    return m[1] ? send(res, 200, ['All devices', ...list].join('\n'), { 'Content-Type': 'text/plain; charset=utf-8' }) : send(res, 200, { devices: list });
  }
  // --- bundles: several files or a whole folder as one clip ---
  // 1) POST /api/clips/bundle {title, count, ttl} -> {id}   2) PUT each file   3) POST .../done
  if (p === '/api/clips/bundle' && method === 'POST') {
    const b = await readJson(req, 8192);
    const count = Number(b.count);
    if (!(count >= 1 && count <= MAX_BUNDLE_FILES)) return send(res, 400, { error: `1 to ${MAX_BUNDLE_FILES} files` });
    if (Number(b.total) > MAX_BUNDLE) return send(res, 413, { error: `Up to ${MAX_BUNDLE / 1073741824} GB in one group` });
    if (diskFree() - Number(b.total || 0) < KEEP_FREE) return send(res, 507, { error: 'Server disk is nearly full' });
    const id = newId();
    const title = String(b.title || `${count} files`).replace(/[\\/\r\n"]/g, '_').slice(0, 120);
    db.prepare(`INSERT INTO clips (id, kind, filename, size, device, created_at, expires_at, pending, target) VALUES (?, 'bundle', ?, 0, ?, ?, ?, 1, ?)`)
      .run(id, title, cleanDevice(b.device || device), now(), now() + clampTtl(b.ttl) * 1000, cleanTarget(b.target || req.headers['x-target']));
    return send(res, 201, { id });
  }
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})\/files$/)) && method === 'PUT') {
    const clip = db.prepare("SELECT size FROM clips WHERE id = ? AND kind = 'bundle' AND pending = 1").get(m[1]);
    if (!clip) return send(res, 404, { error: 'Upload not found or already finished' });
    const n = db.prepare('SELECT count(*) AS n FROM clip_files WHERE clip_id = ?').get(m[1]).n;
    if (n >= MAX_BUNDLE_FILES) return send(res, 413, { error: 'Too many files' });
    const inc = await incomingFile(req, MAX_UPLOAD);
    try {
    if (clip.size + inc.size > MAX_BUNDLE) return send(res, 413, { error: `Up to ${MAX_BUNDLE / 1073741824} GB in one group` });
    let name = '';
    try { name = decodeURIComponent(String(req.headers['x-filename'] || '')); } catch { name = String(req.headers['x-filename'] || ''); }
    name = name.replace(/\\/g, '/').split('/').filter(seg => seg && seg !== '.' && seg !== '..').map(seg => seg.replace(/[\r\n"]/g, '_').slice(0, 120)).join('/').slice(0, 400) || `file-${n + 1}`;
    const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const a = analyseFile(inc.file, inc.size, ctype, name.split('/').pop());
    const fid = newId();
    if (!db.prepare("SELECT 1 FROM clips WHERE id = ? AND pending = 1").get(m[1])) return send(res, 404, { error: 'Upload was cancelled' });
    const stored = keepFile(inc.file);
    db.prepare('INSERT INTO clip_files (id, clip_id, idx, name, mime, preview, size, path, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(fid, m[1], n, name, a.mime, a.preview, inc.size, stored, a.text);
    db.prepare('UPDATE clips SET size = size + ? WHERE id = ?').run(inc.size, m[1]);
    return send(res, 201, { id: fid, name, mime: a.mime, preview: a.preview, size: inc.size });
    } finally { fs.rm(inc.file, { force: true }, () => {}); }
  }
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})\/done$/)) && method === 'POST') {
    const clip = db.prepare("SELECT 1 FROM clips WHERE id = ? AND kind = 'bundle' AND pending = 1").get(m[1]);
    if (!clip) return send(res, 404, { error: 'Upload not found or already finished' });
    const names = db.prepare('SELECT name FROM clip_files WHERE clip_id = ? ORDER BY idx').all(m[1]).map(r => r.name);
    if (!names.length) { deleteClips([m[1]], false); return send(res, 400, { error: 'No files arrived' }); }
    // file names go in text so the history search finds them (the list hides this field for bundles)
    db.prepare('UPDATE clips SET pending = 0, text = ?, created_at = ? WHERE id = ?').run(names.join('\n'), now(), m[1]);
    const c = getClip(m[1]);
    broadcast('clip', c);
    prune();
    return send(res, 200, c);
  }
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})\/files\/([\w-]{6,20})\/(raw|text)$/)) && method === 'GET') {
    const f = db.prepare('SELECT name, mime, path, blob, size, text FROM clip_files WHERE clip_id = ? AND id = ?').get(m[1], m[2]);
    if (!f) return send(res, 404, 'Not found');
    if (m[3] === 'text') return f.text != null ? send(res, 200, f.text) : send(res, 404, 'No text');
    return sendRaw(res, null, url.searchParams.has('download'), req.headers.range, { kind: 'file', mime: f.mime, path: f.path, blob: f.blob, size: f.size, filename: f.name.split('/').pop() });
  }
  // zipped folder: full listing, and single files inside it (preview / download)
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})\/entries$/)) && method === 'GET') {
    const c = db.prepare("SELECT path, size FROM clips WHERE id = ? AND preview = 'zip'").get(m[1]);
    const list = c && zipEntries(c.path, c.size);
    if (!list) return send(res, 404, { error: 'Not a readable zip' });
    return send(res, 200, { entries: list.map(e => ({ id: e.i, name: e.name, size: e.usize, preview: fromName(e.name).preview })) });
  }
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})\/zip\/(\d+)\/(raw|text)$/)) && method === 'GET') {
    const c = db.prepare("SELECT path, size FROM clips WHERE id = ? AND preview = 'zip'").get(m[1]);
    const list = c && zipEntries(c.path, c.size);
    const entry = list && list.find(e => e.i === Number(m[2]));
    if (!entry) return send(res, 404, 'Not found');
    const file = blobFile(c.path);
    const { mime } = fromName(entry.name);
    const fname = entry.name.split('/').pop();
    if (m[3] === 'text') {
      const buf = zipEntryBuffer(file, entry);
      const t = buf && analyse(buf, mime, fname).text;
      return t ? send(res, 200, t) : send(res, 404, 'No text');
    }
    const start = zipEntryStart(file, entry);
    if (start < 0) return send(res, 404, 'Not found');
    if (entry.method === 0) return sendRaw(res, null, url.searchParams.has('download'), req.headers.range, { kind: 'file', mime, path: c.path, base: start, size: entry.usize, filename: fname });
    if (entry.method !== 8) return send(res, 415, 'Unsupported compression');
    return sendRaw(res, null, url.searchParams.has('download'), null, { kind: 'file', mime, path: c.path, base: start, csize: entry.csize, size: entry.usize, inflate: true, filename: fname });
  }
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})\/zip$/)) && method === 'GET') {
    const clip = db.prepare("SELECT filename FROM clips WHERE id = ? AND kind = 'bundle' AND pending = 0").get(m[1]);
    if (!clip) return send(res, 404, 'Not found');
    return sendZip(res, m[1], clip.filename || 'files');
  }
  // AltStore-format source for the iPad app: an operator-owned signing service can follow it and
  // installs each new pinned release (Clipvault-iPad-x.y.z.ipa) on the iPad by itself.
  if (p === '/api/altstore.json' && method === 'GET') {
    const base = `https://${req.headers.host}`;
    // ?app=devcon: the owner's DevCon iPad app, released the same way (pinned "DevCon-iPad-x.y.z.ipa")
    const which = url.searchParams.get('app'), dev = which === 'devcon', enc = which === 'encore';
    const pattern = enc ? 'Encore-iPad-%.ipa' : dev ? 'DevCon-iPad-%.ipa' : 'Clipvault-iPad-%.ipa';
    const rows = db.prepare("SELECT id, filename, size, created_at FROM clips WHERE pinned = 1 AND device = 'Clipvault release' AND filename LIKE ? ORDER BY created_at DESC LIMIT 5").all(pattern);
    const versions = rows.map(r => ({ version: (r.filename.match(/iPad-([\d.]+)\.ipa$/) || [])[1] || '1.0', date: new Date(r.created_at).toISOString(),
      downloadURL: `${base}/api/clips/${r.id}/raw?download`, size: r.size, minOSVersion: '17.0' }));
    const app = enc
      ? { name: 'Encore', bundleIdentifier: 'org.selfhosted.encore', developerName: 'Encore', subtitle: 'Your music, your DJ',
          localizedDescription: 'Private music player with AI DJ.', iconURL: `${base}/icon-512.png`, tintColor: '8B7CF6', versions }
      : dev
      ? { name: 'DevCon', bundleIdentifier: 'org.selfhosted.devcon', developerName: 'DevCon', subtitle: 'Your devices, over Tailscale',
          localizedDescription: 'Private remote access to your own phone and laptop.', iconURL: `${base}/icon-512.png`, tintColor: '14B8A6', versions }
      : { name: 'Clipvault', bundleIdentifier: 'org.selfhosted.clipvault', developerName: 'Clipvault', subtitle: 'Synced clipboard and vault',
          localizedDescription: 'Your private synced clipboard and encrypted vault.', iconURL: `${base}/icon-512.png`, tintColor: '6366F1', versions };
    if (versions[0]) Object.assign(app, { version: versions[0].version, versionDate: versions[0].date, downloadURL: versions[0].downloadURL, size: versions[0].size });
    return send(res, 200, { name: app.name, identifier: app.bundleIdentifier + '.source', apps: [app], news: [] });
  }
  // newest released app, uploaded as a pinned clip by "Clipvault release" (same as the Android APK)
  if ((m = p.match(/^\/api\/download\/(windows|android|ipad)$/)) && method === 'GET') {
    const like = { windows: 'Clipvault-Windows-%.exe', android: 'clipvault-%.apk', ipad: 'Clipvault-iPad-%.ipa' }[m[1]];  // Encore: own feed ?app=encore
    const row = db.prepare("SELECT id FROM clips WHERE pinned = 1 AND device = 'Clipvault release' AND filename LIKE ? ORDER BY created_at DESC LIMIT 1").get(like);
    if (!row) return send(res, 404, { error: 'Not released yet' });
    res.writeHead(302, { Location: `/api/clips/${row.id}/raw?download`, 'Cache-Control': 'no-store' });
    return res.end();
  }
  // --- public share page (the separate, password-protected site; off by default) ---
  if (p === '/api/public' && method === 'GET') {
    if (!share.configured) return send(res, 200, { configured: false });
    try {
      const r = await share.call('GET', '/_in/status');
      if (r.status !== 200) return send(res, 200, { configured: true, reachable: false, url: share.url });
      return send(res, 200, { configured: true, reachable: true, url: share.url, ...share.json(r) });
    } catch { return send(res, 200, { configured: true, reachable: false, url: share.url }); }
  }
  if (p === '/api/public' && method === 'PUT') {
    if (!share.configured) return send(res, 404, { error: 'Public share is not set up' });
    const body = await readJson(req, 1024);
    const on = body.on === true;
    try {
      if (!on) await pullPublicInbox();   // fetch what visitors sent before everything there is wiped
      const r = await share.call('PUT', '/_in/enabled', { on });
      if (r.status !== 200) return send(res, 502, { error: 'The public site did not accept the change' });
      db.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('public_on', ?)").run(on ? '1' : '0');
      if (on) pullPublicInbox().catch(() => {});
      return send(res, 200, { enabled: on });
    } catch { return send(res, 502, { error: 'Could not reach the public site' }); }
  }
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})\/public$/)) && method === 'POST') {
    if (!share.configured) return send(res, 404, { error: 'Public share is not set up' });
    const row = db.prepare('SELECT kind, text, path, size, mime, filename FROM clips WHERE id = ?').get(m[1]);
    if (!row) return send(res, 404, { error: 'No such clip' });
    if (row.kind === 'bundle') return send(res, 400, { error: 'Groups of files cannot go to the public page. Send one file or zip it first.' });
    const body = await readJson(req, 1024);
    const ttl = [3600, 86400, 604800].includes(Number(body.ttl)) ? Number(body.ttl) : 86400;
    let buf, query;
    if (row.kind === 'text') {
      buf = Buffer.from(row.text || '', 'utf8');
      query = `?kind=text&ttl=${ttl}`;
    } else {
      if (row.size > 25 * 1024 * 1024) return send(res, 413, { error: 'Files over 25 MB cannot go to the public page' });
      try { buf = fs.readFileSync(blobFile(row.path)); } catch { return send(res, 404, { error: 'The file is gone' }); }
      query = `?kind=${row.kind === 'image' ? 'image' : 'file'}&ttl=${ttl}&name=${encodeURIComponent(row.filename || 'file')}&mime=${encodeURIComponent(row.mime || 'application/octet-stream')}`;
    }
    try {
      const r = await share.call('POST', '/_in/publish', buf, query);
      if (r.status === 409) return send(res, 409, { error: r.body.length && share.json(r).error === 'Public share is off' ? 'The public page is off. Turn it on in Settings first.' : (share.json(r).error || 'The public page is full') });
      if (r.status !== 201) return send(res, 502, { error: share.json(r).error || 'The public site did not accept it' });
      return send(res, 200, { ok: true, hours: ttl / 3600 });
    } catch { return send(res, 502, { error: 'Could not reach the public site' }); }
  }
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})\/raw$/)) && method === 'GET') {
    return sendRaw(res, m[1], url.searchParams.has('download'), req.headers.range, undefined, url.searchParams.get('as') === 'jpeg');
  }
  // full extracted text of a file clip (documents, sheets, slides, text files)
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})\/text$/)) && method === 'GET') {
    const row = db.prepare('SELECT text FROM clips WHERE id = ?').get(m[1]);
    return row && row.text != null ? send(res, 200, row.text) : send(res, 404, 'No text');
  }
  if ((m = p.match(/^\/api\/clips\/([\w-]{6,20})$/))) {
    const id = m[1];
    if (method === 'GET') { const c = getClip(id); return c ? send(res, 200, c) : send(res, 404, { error: 'Not found' }); }
    if (method === 'PATCH') {
      const body = await readJson(req);
      if (typeof body.pinned === 'boolean') db.prepare('UPDATE clips SET pinned = ?, expires_at = ? WHERE id = ?').run(body.pinned ? 1 : 0, body.pinned ? null : now() + DEFAULT_TTL * 1000, id);
      const c = getClip(id);
      if (!c) return send(res, 404, { error: 'Not found' });
      broadcast('clip-updated', c);
      return send(res, 200, c);
    }
    if (method === 'DELETE') {
      deleteClips([id]);
      return send(res, 200, { ok: true });
    }
  }

  // --- vault (server only ever sees ciphertext) ---
  if (p === '/api/vault' && method === 'GET') {
    const meta = db.prepare('SELECT salt, iterations, check_iv, check_ct, updated_at FROM vault_meta WHERE id = 1').get();
    const entries = meta ? db.prepare('SELECT id, iv, ct, updated_at FROM vault_entries ORDER BY updated_at DESC').all() : [];
    return send(res, 200, { meta: meta || null, entries });
  }
  if (p === '/api/vault/setup' && method === 'POST') {
    const b = await readJson(req);
    if (db.prepare('SELECT 1 FROM vault_meta WHERE id = 1').get()) return send(res, 409, { error: 'Vault already exists' });
    if (![b.salt, b.check_iv, b.check_ct].every(v => typeof v === 'string' && B64.test(v)) || !(b.iterations >= 100000)) return send(res, 400, { error: 'Bad setup' });
    db.prepare('INSERT INTO vault_meta (id, salt, iterations, check_iv, check_ct, updated_at) VALUES (1, ?, ?, ?, ?, ?)').run(b.salt, b.iterations, b.check_iv, b.check_ct, now());
    broadcast('vault', { reason: 'setup' });
    return send(res, 201, { ok: true });
  }
  // Re-key: replace meta and every entry atomically (master password change / import)
  if (p === '/api/vault/rekey' && method === 'POST') {
    const b = await readJson(req, 50 * 1024 * 1024);
    const meta = db.prepare('SELECT check_ct FROM vault_meta WHERE id = 1').get();
    if (!meta) return send(res, 404, { error: 'No vault' });
    if (b.old_check_ct !== meta.check_ct) return send(res, 409, { error: 'Vault changed, reload and retry' });
    if (![b.salt, b.check_iv, b.check_ct].every(v => typeof v === 'string' && B64.test(v)) || !(b.iterations >= 100000) || !Array.isArray(b.entries)) return send(res, 400, { error: 'Bad request' });
    for (const e of b.entries) if (!/^[\w-]{6,40}$/.test(e.id) || !B64.test(e.iv) || !B64.test(e.ct)) return send(res, 400, { error: 'Bad entry' });
    const t = now();
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE vault_meta SET salt = ?, iterations = ?, check_iv = ?, check_ct = ?, updated_at = ? WHERE id = 1').run(b.salt, b.iterations, b.check_iv, b.check_ct, t);
      db.prepare('DELETE FROM vault_entries').run();
      const ins = db.prepare('INSERT INTO vault_entries (id, iv, ct, updated_at) VALUES (?, ?, ?, ?)');
      for (const e of b.entries) ins.run(e.id, e.iv, e.ct, t);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    broadcast('vault', { reason: 'rekey' });
    return send(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/vault\/entries\/([\w-]{6,40})$/))) {
    if (!db.prepare('SELECT 1 FROM vault_meta WHERE id = 1').get()) return send(res, 404, { error: 'No vault' });
    if (method === 'PUT') {
      const b = await readJson(req, 4 * 1024 * 1024);
      if (!B64.test(b.iv || '') || !B64.test(b.ct || '')) return send(res, 400, { error: 'Bad entry' });
      const t = now();
      db.prepare('INSERT INTO vault_entries (id, iv, ct, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET iv = excluded.iv, ct = excluded.ct, updated_at = excluded.updated_at').run(m[1], b.iv, b.ct, t);
      broadcast('vault', { reason: 'entry', id: m[1] });
      return send(res, 200, { id: m[1], updated_at: t });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM vault_entries WHERE id = ?').run(m[1]);
      broadcast('vault', { reason: 'delete', id: m[1] });
      return send(res, 200, { ok: true });
    }
  }

  return send(res, 404, { error: 'Not found' });
}

// Types the browser may show inline (inside the page's viewer). Everything else is a download,
// and every raw response carries a sandbox CSP, so an uploaded HTML/SVG file can never run script.
const INLINE = /^(image\/(png|jpeg|gif|webp|heic|heif|avif|bmp|svg\+xml|x-icon)|application\/pdf|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|aac|wav|ogg|flac)|text\/plain)$/;
function sendRaw(res, id, download, range, row = db.prepare('SELECT kind, text, path, blob, size, mime, filename FROM clips WHERE id = ?').get(id), asJpeg = false) {
  if (!row) return send(res, 404, 'Not found');
  if (row.kind === 'bundle') { res.writeHead(302, { Location: `/api/clips/${id}/zip` }); return res.end(); }
  if (row.kind === 'text') return send(res, 200, row.text, download ? { 'Content-Disposition': 'attachment; filename="clip.txt"' } : {});
  let mime = row.mime || 'application/octet-stream';
  if (asJpeg && isHeicMime(mime) && row.path && !row.base) {
    const jpg = heicJpeg(row.path);
    if (jpg) { row = { ...row, path: path.relative(BLOB_DIR, jpg), size: fs.statSync(jpg).size, mime: 'image/jpeg', filename: (row.filename || 'photo').replace(/\.(heic|heif)$/i, '') + '.jpg' }; mime = 'image/jpeg'; }
  }
  const name = nameWithExt(row.filename, mime, row.kind).replace(/[^\x20-\x7e]/g, '_');
  const inline = !download && INLINE.test(mime);
  const buf = row.path ? null : Buffer.from(row.blob || []);
  const total = row.path ? row.size : buf.length;
  const base = row.base || 0;  // where the bytes start inside the stored file (files inside a zip)
  const body = (start, end) => {  // inclusive range
    if (buf) return res.end(buf.subarray(start, end + 1));
    if (row.inflate) {  // deflated entry inside a zip: whole file only, decompressed on the fly
      const rs = fs.createReadStream(blobFile(row.path), { start: base, end: base + row.csize - 1 });
      const inf = zlib.createInflateRaw();
      rs.on('error', () => res.destroy()); inf.on('error', () => res.destroy());
      return rs.pipe(inf).pipe(res);
    }
    const rs = fs.createReadStream(blobFile(row.path), { start: base + start, end: base + end });
    rs.on('error', () => res.destroy());
    rs.pipe(res);
  };
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    // the real type also for downloads (Content-Disposition: attachment keeps browsers from showing it), so
    // phones save a PDF as a PDF and not as .bin
    'Content-Type': mime + (mime === 'text/plain' ? '; charset=utf-8' : ''),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(nameWithExt(row.filename, mime, row.kind))}`,
    'Cache-Control': 'private, no-store',  // deleted clips must not linger in browser caches
    'Accept-Ranges': row.inflate ? 'none' : 'bytes',
    // PDFs need the browser's own viewer, which a sandbox would block; nothing else gets to run anything.
    'Content-Security-Policy': mime === 'application/pdf' ? "frame-ancestors 'self'" : "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'; frame-ancestors 'self'",
    'X-Frame-Options': 'SAMEORIGIN',
  };
  const m = row.inflate ? null : /^bytes=(\d*)-(\d*)$/.exec(range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? +m[1] : Math.max(0, total - +m[2]);
    let end = m[1] && m[2] ? Math.min(+m[2], total - 1) : total - 1;
    if (start >= total || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${total}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Length': end - start + 1 });
    return body(start, end);
  }
  res.writeHead(200, { ...headers, 'Content-Length': total });
  if (!total) return res.end();
  body(0, total - 1);
}

// Streams a bundle as a .zip straight from disk (stored, with data descriptors, so nothing large is
// ever held in memory). Groups are capped at 2 GB, which keeps every offset inside plain zip limits.
async function sendZip(res, clipId, title) {
  const files = db.prepare('SELECT id, name, size, path FROM clip_files WHERE clip_id = ? ORDER BY name COLLATE NOCASE').all(clipId);
  const legacy = db.prepare('SELECT blob FROM clip_files WHERE id = ?');
  const safe = title.replace(/[^\w .()-]/g, '_') || 'files';
  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${safe}.zip"; filename*=UTF-8''${encodeURIComponent(title)}.zip`,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  const write = async chunk => { if (!res.write(chunk)) await new Promise(r => res.once('drain', r)); };
  let closed = false; res.on('close', () => { closed = true; });
  const central = []; let offset = 0;
  const d = new Date(); const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const used = new Set();
  for (const f of files) {
    if (closed) return;
    let name = f.name; for (let i = 2; used.has(name); i++) name = f.name.replace(/(\.[^./]*)?$/, ` (${i})$1`);
    used.add(name);
    const nameBuf = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0808, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt16LE(nameBuf.length, 26);
    await write(local); await write(nameBuf);
    let crc = 0, size = 0;
    const chunks = f.path ? fs.createReadStream(blobFile(f.path), { highWaterMark: 1 << 20 }) : [Buffer.from(legacy.get(f.id).blob || [])];
    for await (const chunk of chunks) { if (closed) return; crc = zlib.crc32(chunk, crc); size += chunk.length; await write(chunk); }
    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(0x08074b50, 0); desc.writeUInt32LE(crc, 4); desc.writeUInt32LE(size, 8); desc.writeUInt32LE(size, 12);
    await write(desc);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0808, 8); cen.writeUInt16LE(0, 10);
    cen.writeUInt16LE(dosTime, 12); cen.writeUInt16LE(dosDate, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(size, 20);
    cen.writeUInt32LE(size, 24); cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + size + 16;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  await write(cd); res.end(end);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(err => {
    if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'Server error' });
    if (!err.status) console.error(err);
  });
});
server.requestTimeout = 15 * 60 * 1000; // direct (non-chunked) uploads from Shortcuts/curl can be slow
server.listen(PORT, process.env.BIND_ADDRESS || '127.0.0.1', () => console.log(`Clipvault listening on :${PORT}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(); db.close(); process.exit(0); });
