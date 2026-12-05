'use strict';
// Clipvault Share: a small password-protected public drop box. Zero dependencies.
//
// What it is: the only thing on the internet that belongs to Clipvault. It holds nothing but the few clips
// the owner chose to send to the public page, and the few things a visitor dropped in. It cannot reach
// the private Clipvault, the VM or any other data: it runs alone in its own container with its own volume.
//
// Off by default. While off, every address answers a bare 404 and nothing is stored. The private Clipvault
// switches it on and off (and sends and collects items) with HMAC-signed requests on /_in/*; those routes
// answer 404 to anything that is not signed with the shared secret.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT || 8080);
const DATA_DIR = process.env.DATA_DIR || '/data';
const BLOB_DIR = path.join(DATA_DIR, 'blobs');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const PASSWORD_HASH = process.env.SHARE_PASSWORD_HASH || '';
const SECRET = process.env.SHARE_SECRET || '';
const MAX_ITEM = 25 * 1024 * 1024;      // one file
const MAX_TEXT = 200 * 1024;            // one text
const MAX_ITEMS = 200;
const MAX_TOTAL = 500 * 1024 * 1024;
const SESSION_MS = 8 * 3600 * 1000;
const DEFAULT_TTL_S = 24 * 3600;
const MAX_TTL_S = 7 * 24 * 3600;

if (SECRET.length < 32) { console.error('SHARE_SECRET must be at least 32 characters.'); process.exit(1); }
if (!/^scrypt\.\d+\.\d+\.\d+\.[\w-]+\.[\w-]+$/.test(PASSWORD_HASH)) { console.error('SHARE_PASSWORD_HASH is missing or malformed.'); process.exit(1); }

fs.mkdirSync(BLOB_DIR, { recursive: true, mode: 0o700 });
const hk = info => Buffer.from(crypto.hkdfSync('sha256', SECRET, 'clipvault-share', info, 32));
const AUTH_KEY = hk('auth');
const DATA_KEY = hk('data');

const db = new DatabaseSync(path.join(DATA_DIR, 'share.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA secure_delete = ON;
  CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,          -- out: sent from the private Clipvault; in: dropped by a visitor
    kind TEXT NOT NULL,            -- text | image | file
    name TEXT,
    mime TEXT,
    size INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
`);
const now = () => Date.now();
const newId = () => crypto.randomBytes(9).toString('base64url');
const isOn = () => (db.prepare("SELECT v FROM settings WHERE k = 'enabled'").get() || {}).v === '1';

// ---------- encrypted storage (AES-256-GCM, a fresh nonce per item) ----------
function blobPath(id) { return path.join(BLOB_DIR, id.replace(/[^\w-]/g, '')); }
function putBlob(id, buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', DATA_KEY, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  fs.writeFileSync(blobPath(id), Buffer.concat([iv, c.getAuthTag(), enc]), { mode: 0o600 });
}
function getBlob(id) {
  const raw = fs.readFileSync(blobPath(id));
  const d = crypto.createDecipheriv('aes-256-gcm', DATA_KEY, raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}
function dropItems(ids) {
  for (const id of ids) {
    const f = blobPath(id);
    try { const n = fs.statSync(f).size; fs.writeFileSync(f, Buffer.alloc(n)); } catch { /* already gone */ }   // overwrite, then remove
    fs.rmSync(f, { force: true });
    db.prepare('DELETE FROM items WHERE id = ?').run(id);
  }
}
function totalSize() { return db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM items').get().n; }
function sweep() { dropItems(db.prepare('SELECT id FROM items WHERE expires_at < ?').all(now()).map(r => r.id)); }
setInterval(sweep, 60000).unref();
sweep();

function addItem({ source, kind, name, mime, buf, ttl }) {
  if (db.prepare('SELECT COUNT(*) AS n FROM items').get().n >= MAX_ITEMS) throw Object.assign(new Error('Too many items. Delete some first.'), { status: 409 });
  if (totalSize() + buf.length > MAX_TOTAL) throw Object.assign(new Error('The share box is full. Delete some first.'), { status: 507 });
  const seconds = Math.min(MAX_TTL_S, Math.max(60, Number(ttl) || DEFAULT_TTL_S));
  const id = newId();
  putBlob(id, buf);
  db.prepare('INSERT INTO items (id, source, kind, name, mime, size, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, source, kind, name, mime, buf.length, now(), now() + seconds * 1000);
  return id;
}
const meta = r => ({ id: r.id, source: r.source, kind: r.kind, name: r.name, mime: r.mime, size: r.size, created_at: r.created_at, expires_at: r.expires_at });
function wipeAll() { dropItems(db.prepare('SELECT id FROM items').all().map(r => r.id)); sessions.clear(); }

// ---------- rate limits and lockouts ----------
const hits = new Map();   // key -> [timestamps]
function hit(key, limit, windowMs) {
  const t = now();
  const a = (hits.get(key) || []).filter(x => t - x < windowMs);
  a.push(t); hits.set(key, a);
  return a.length <= limit;
}
setInterval(() => { const t = now(); for (const [k, a] of hits) if (!a.some(x => t - x < 3600000)) hits.delete(k); }, 300000).unref();
const fails = new Map();  // ip -> {n, until}
let globalFails = [];     // timestamps of failed logins from anyone
let globalLockUntil = 0;
function ipOf(req) {
  // Only reachable through Cloudflare and Traefik, which set these.
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).trim();
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

// ---------- password and sessions ----------
function verifyPassword(pw) {
  const [, N, r, p, salt, hash] = PASSWORD_HASH.split('.');
  const want = Buffer.from(hash, 'base64url');
  const got = crypto.scryptSync(String(pw).normalize('NFKC'), Buffer.from(salt, 'base64url'), want.length, { N: +N, r: +r, p: +p, maxmem: 256 * 1024 * 1024 });
  return crypto.timingSafeEqual(got, want);
}
const sessions = new Map();   // sha256(token) -> {exp, csrf}
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function cookieOf(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
function sessionOf(req) {
  const tok = cookieOf(req, '__Host-cvs');
  if (!tok) return null;
  const s = sessions.get(sha(tok));
  if (!s || s.exp < now()) { sessions.delete(sha(tok)); return null; }
  return s;
}
setInterval(() => { for (const [k, s] of sessions) if (s.exp < now()) sessions.delete(k); }, 60000).unref();

// ---------- http helpers ----------
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-write=(self)',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};
function send(res, status, body, headers = {}) {
  const json = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  const data = json ? JSON.stringify(body) : (body === undefined || body === null ? '' : body);
  res.writeHead(status, { ...HEADERS, 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', ...headers });
  res.end(data);
}
// A bare 404 still names its type: a response with no type makes some browsers (Safari) download it as a file.
const nothing = res => { res.writeHead(404, { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '9' }); res.end('Not found'); };
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > limit) { req.resume(); return reject(Object.assign(new Error('Too large'), { status: 413 })); }
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { req.destroy(); reject(Object.assign(new Error('Too large'), { status: 413 })); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f\u007f\\/"<>|:*?]/g, '_').slice(0, max);
const MIME_OK = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;
const INLINE_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };
function serveStatic(res, p) {
  const e = STATIC[p];
  if (!e) return nothing(res);
  send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, e[0])), { 'Content-Type': e[1] });
}

// ---------- signed requests from the private Clipvault ----------
const seenSigs = new Map();
async function signed(req, p, query) {
  const ts = Number(req.headers['x-ts']);
  const sig = String(req.headers['x-sig'] || '');
  if (!Number.isFinite(ts) || Math.abs(now() - ts) > 120000 || !/^[0-9a-f]{64}$/.test(sig)) return null;
  const body = await readBody(req, MAX_ITEM + 4096);
  const want = crypto.createHmac('sha256', AUTH_KEY).update([ts, req.method, p + query, sha(body)].join('\n')).digest();
  if (!crypto.timingSafeEqual(want, Buffer.from(sig, 'hex'))) return null;
  if (seenSigs.has(sig)) return null;
  seenSigs.set(sig, now());
  for (const [k, t] of seenSigs) if (now() - t > 300000) seenSigs.delete(k);
  return body;
}

async function adminRoute(req, res, p, url) {
  const ip = ipOf(req);
  if (!hit('admin:' + ip, 60, 60000)) return send(res, 429, { error: 'Slow down' });
  let body;
  try { body = await signed(req, p, url.search); } catch (e) { return nothing(res); }
  if (body === null) {
    if (!hit('adminfail:' + ip, 10, 600000)) return send(res, 429, { error: 'Slow down' });
    return nothing(res);
  }
  const on = isOn();
  let m;
  if (p === '/_in/status' && req.method === 'GET') {
    const r = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM items').get();
    return send(res, 200, { enabled: on, items: r.n, bytes: r.bytes });
  }
  if (p === '/_in/enabled' && req.method === 'PUT') {
    let want;
    try { want = JSON.parse(body.toString('utf8')).on === true; } catch { return send(res, 400, { error: 'Bad body' }); }
    db.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('enabled', ?)").run(want ? '1' : '0');
    if (!want) wipeAll();           // off means nothing is kept: no items, no logins
    return send(res, 200, { enabled: want });
  }
  if (!on) return send(res, 409, { error: 'Public share is off' });
  if (p === '/_in/publish' && req.method === 'POST') {
    const kind = ['text', 'image', 'file'].includes(url.searchParams.get('kind')) ? url.searchParams.get('kind') : 'file';
    if (!body.length) return send(res, 400, { error: 'Empty' });
    if (kind === 'text' && body.length > MAX_TEXT) return send(res, 413, { error: 'Text is too long for the public page' });
    const mime = MIME_OK.test(url.searchParams.get('mime') || '') ? url.searchParams.get('mime').toLowerCase() : 'application/octet-stream';
    try {
      return send(res, 201, { id: addItem({ source: 'out', kind, name: kind === 'text' ? null : clean(url.searchParams.get('name'), 120) || 'file', mime: kind === 'text' ? 'text/plain' : mime, buf: body, ttl: url.searchParams.get('ttl') }) });
    } catch (e) { return send(res, e.status || 500, { error: e.message }); }
  }
  if (p === '/_in/inbox' && req.method === 'GET') return send(res, 200, { items: db.prepare("SELECT * FROM items WHERE source = 'in' ORDER BY created_at").all().map(meta) });
  if ((m = p.match(/^\/_in\/inbox\/([\w-]{6,20})$/)) && req.method === 'GET') {
    const r = db.prepare("SELECT * FROM items WHERE id = ? AND source = 'in'").get(m[1]);
    if (!r) return send(res, 404, { error: 'Not found' });
    return send(res, 200, getBlob(r.id), { 'Content-Type': 'application/octet-stream', 'X-Meta': encodeURIComponent(JSON.stringify(meta(r))) });
  }
  if ((m = p.match(/^\/_in\/items\/([\w-]{6,20})$/)) && req.method === 'DELETE') {
    dropItems([m[1]]);
    return send(res, 200, { ok: true });
  }
  return nothing(res);
}

// ---------- the public page ----------
async function pageRoute(req, res, p, url, host) {
  const ip = ipOf(req);
  if (!hit('req:' + ip, 240, 60000)) return send(res, 429, { error: 'Slow down' });
  if (!p.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    return serveStatic(res, p);
  }
  const mutating = req.method !== 'GET' && req.method !== 'HEAD';
  if (mutating) {
    if (req.headers['x-share'] !== '1') return send(res, 403, { error: 'Bad request' });
    const origin = req.headers.origin;
    if (origin) { try { if (new URL(origin).hostname.toLowerCase() !== host) return send(res, 403, { error: 'Bad origin' }); } catch { return send(res, 403, { error: 'Bad origin' }); } }
  }

  if (p === '/api/login' && req.method === 'POST') {
    const t = now();
    const f = fails.get(ip);
    if (t < globalLockUntil || (f && f.until > t)) return send(res, 429, { error: 'Too many attempts. Try again later.' });
    let pw = '';
    try { pw = JSON.parse((await readBody(req, 2048)).toString('utf8')).password; } catch { return send(res, 400, { error: 'Bad request' }); }
    if (typeof pw !== 'string' || !pw || pw.length > 200) return send(res, 400, { error: 'Bad request' });
    if (verifyPassword(pw)) {
      fails.delete(ip);
      const token = crypto.randomBytes(32).toString('base64url');
      const csrf = crypto.randomBytes(16).toString('base64url');
      sessions.set(sha(token), { exp: t + SESSION_MS, csrf });
      return send(res, 200, { ok: true, csrf }, { 'Set-Cookie': `__Host-cvs=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MS / 1000}` });
    }
    // 5 wrong passwords lock that address for 15 minutes; 25 wrong passwords from anyone lock everyone for 15 minutes.
    const cur = f && f.until === 0 ? f : { n: 0, until: 0 };
    cur.n += 1;
    if (cur.n >= 5) { cur.until = t + 900000; cur.n = 0; }
    fails.set(ip, cur);
    globalFails = globalFails.filter(x => t - x < 900000); globalFails.push(t);
    if (globalFails.length >= 25) { globalLockUntil = t + 900000; globalFails = []; }
    return send(res, 401, { error: 'Wrong password' });
  }

  const s = sessionOf(req);
  if (p === '/api/session' && req.method === 'GET') return send(res, 200, s ? { authed: true, csrf: s.csrf } : { authed: false });
  if (!s) return send(res, 401, { error: 'Sign in first' });
  if (mutating && req.headers['x-csrf'] !== s.csrf) return send(res, 403, { error: 'Bad request' });
  let m;

  if (p === '/api/logout' && req.method === 'POST') {
    sessions.delete(sha(cookieOf(req, '__Host-cvs')));
    return send(res, 200, { ok: true }, { 'Set-Cookie': '__Host-cvs=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
  }
  if (p === '/api/items' && req.method === 'GET') {
    sweep();
    const rows = db.prepare('SELECT * FROM items ORDER BY created_at DESC').all();
    return send(res, 200, { items: rows.map(r => ({ ...meta(r), text: r.kind === 'text' ? getBlob(r.id).toString('utf8') : undefined })) });
  }
  if ((m = p.match(/^\/api\/items\/([\w-]{6,20})\/raw$/)) && req.method === 'GET') {
    const r = db.prepare('SELECT * FROM items WHERE id = ?').get(m[1]);
    if (!r || r.expires_at < now()) return send(res, 404, { error: 'Not found' });
    const inline = r.kind === 'image' && INLINE_IMAGES.has(r.mime) && !url.searchParams.has('download');
    const name = clean(r.name || 'item', 120);
    return send(res, 200, getBlob(r.id), {
      'Content-Type': inline ? r.mime : 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
  }
  if (p === '/api/drop' && req.method === 'POST') {
    // JSON {text}, or one file as the raw body with X-Filename (a visitor's file drop)
    const ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    let body;
    try { body = await readBody(req, MAX_ITEM); } catch (e) { return send(res, e.status || 400, { error: e.message }); }
    try {
      if (ctype === 'application/json') {
        const text = JSON.parse(body.toString('utf8')).text;
        if (typeof text !== 'string' || !text.trim()) return send(res, 400, { error: 'Nothing to send' });
        if (Buffer.byteLength(text) > MAX_TEXT) return send(res, 413, { error: 'Text is too long' });
        return send(res, 201, { id: addItem({ source: 'in', kind: 'text', name: null, mime: 'text/plain', buf: Buffer.from(text) }) });
      }
      if (!body.length) return send(res, 400, { error: 'Empty file' });
      let name = '';
      try { name = decodeURIComponent(String(req.headers['x-filename'] || '')); } catch { name = ''; }
      const mime = MIME_OK.test(ctype) ? ctype : 'application/octet-stream';
      return send(res, 201, { id: addItem({ source: 'in', kind: INLINE_IMAGES.has(mime) ? 'image' : 'file', name: clean(name, 120) || 'file', mime, buf: body }) });
    } catch (e) { return send(res, e.status || 400, { error: e.status ? e.message : 'Bad request' }); }
  }
  if ((m = p.match(/^\/api\/items\/([\w-]{6,20})$/)) && req.method === 'DELETE') {
    dropItems([m[1]]);
    return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p === '/healthz') return send(res, 200, 'ok');
    if (ALLOWED_HOSTS.length && !ALLOWED_HOSTS.includes(host) && host !== 'localhost' && host !== '127.0.0.1') return nothing(res);
    if (p.startsWith('/_in/')) return await adminRoute(req, res, p, url);
    if (!isOn()) return nothing(res);                  // off: the site does not exist
    return await pageRoute(req, res, p, url, host);
  } catch (e) {
    console.error('request failed:', e && e.message);
    if (!res.headersSent) send(res, 500, { error: 'Server error' });
  }
});
server.headersTimeout = 20000;
server.requestTimeout = 120000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 50;
server.listen(PORT, () => console.log(`clipvault-share on :${PORT}, public page ${isOn() ? 'ON' : 'off'}`));
