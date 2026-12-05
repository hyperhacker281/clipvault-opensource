// Secret broker: lets an AI use vault values by NAME inside a session the owner approved, without
// the values ever reaching the AI's conversation.
//
// Trust model
//  - The vault stays end-to-end encrypted. For items marked "Usable", the owner's device uploads an
//    extra copy of each field value encrypted to the broker's RSA key (hybrid RSA-OAEP + AES-GCM);
//    "Name only" items upload just names. Hidden items upload nothing.
//  - Everything that changes access (uploading items, approving/denying/ending sessions) must be signed
//    with the owner's ECDSA key. That private key lives inside the vault, so only an unlocked vault on
//    the owner's device can sign. An AI can REQUEST a session, never approve one.
//  - Values are handed out only to an approved, unexpired session token, only for approved keys, and
//    only for a declared purpose (an http request to an allowed site, or running a command), and each
//    hand-out is logged. The cvkeys CLI uses the value and masks it in all output.
//  - Limit (stated to the owner): this prevents accidental exposure. A process with root on this
//    server could still read the broker's private key.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

module.exports = function createBroker({ db, dataDir, send, readJson, broadcast, now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS broker_owner (id INTEGER PRIMARY KEY CHECK (id = 1), jwk TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS broker_items (
      name TEXT PRIMARY KEY, entry_id TEXT NOT NULL, entry_title TEXT, field_label TEXT,
      access TEXT NOT NULL,            -- 'name' | 'usable'
      domains TEXT NOT NULL DEFAULT '', -- comma separated, empty = any site
      wrapped TEXT, iv TEXT, ct TEXT, updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS broker_items_entry ON broker_items(entry_id);
    CREATE TABLE IF NOT EXISTS broker_sessions (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, status TEXT NOT NULL, -- pending|approved|denied|ended|expired
      requested TEXT NOT NULL, approved TEXT, reason TEXT, minutes INTEGER NOT NULL, requester TEXT,
      created_at INTEGER NOT NULL, decided_at INTEGER, expires_at INTEGER);
    CREATE TABLE IF NOT EXISTS broker_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, session_id TEXT, key TEXT, action TEXT NOT NULL, target TEXT, ok INTEGER NOT NULL, detail TEXT);
  `);

  // ---------- broker key pair (values are encrypted to its public key) ----------
  const dir = path.join(dataDir, 'broker');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const keyFile = path.join(dir, 'private.pem');
  if (!fs.existsSync(keyFile)) {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 3072 });
    fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const privateKey = crypto.createPrivateKey(fs.readFileSync(keyFile));
  const publicJwk = crypto.createPublicKey(privateKey).export({ format: 'jwk' });

  const MAX_MINUTES = 240;
  const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
  const err = (status, message) => Object.assign(new Error(message), { status });
  const log = (sessionId, key, action, target, ok, detail = '') =>
    db.prepare('INSERT INTO broker_log (ts, session_id, key, action, target, ok, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(now(), sessionId, key, action, target, ok ? 1 : 0, String(detail).slice(0, 300));
  const owner = () => db.prepare('SELECT jwk, fingerprint FROM broker_owner WHERE id = 1').get();
  const jwkFingerprint = jwk => sha256(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y })).slice(0, 16);

  // ---------- owner signatures ----------
  // Body: { msg: "<json string>", sig: "<base64 P1363 signature of msg>" }; msg = { path, ts, nonce, payload }
  const seenNonces = new Map();
  function verifySigned(body, expectedPath) {
    const o = owner();
    if (!o) throw err(409, 'The broker has no owner key yet: turn it on from the vault first');
    if (typeof body.msg !== 'string' || typeof body.sig !== 'string') throw err(400, 'Signed request expected');
    const ok = crypto.verify('sha256', Buffer.from(body.msg), { key: crypto.createPublicKey({ key: JSON.parse(o.jwk), format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(body.sig, 'base64'));
    if (!ok) throw err(403, 'Bad owner signature');
    const m = JSON.parse(body.msg);
    if (m.path !== expectedPath) throw err(403, 'Signature is for another action');
    if (Math.abs(now() - Number(m.ts)) > 120000) throw err(403, 'Signature expired: check the device clock');
    for (const [n, t] of seenNonces) if (now() - t > 300000) seenNonces.delete(n);
    if (!m.nonce || seenNonces.has(m.nonce)) throw err(403, 'Replayed request');
    seenNonces.set(m.nonce, now());
    return m.payload || {};
  }

  // ---------- sessions ----------
  function expireSessions() {
    const t = now();
    const gone = db.prepare("SELECT id FROM broker_sessions WHERE status = 'approved' AND expires_at <= ?").all(t);
    for (const s of gone) {
      db.prepare("UPDATE broker_sessions SET status = 'expired' WHERE id = ?").run(s.id);
      log(s.id, null, 'session-expired', null, true);
      broadcast('broker', { type: 'session', id: s.id, status: 'expired' });
    }
    db.prepare("UPDATE broker_sessions SET status = 'expired' WHERE status = 'pending' AND created_at <= ?").run(t - 30 * 60000);
  }
  setInterval(expireSessions, 15000).unref();
  function sessionFromToken(req) {
    expireSessions();
    const tok = String(req.headers['x-broker-session'] || '');
    if (!tok) throw err(401, 'No session: run  cvkeys request KEY ...  first');
    const s = db.prepare('SELECT * FROM broker_sessions WHERE token_hash = ?').get(sha256(tok));
    if (!s) throw err(401, 'Unknown session');
    return s;
  }
  const publicSession = s => s && ({
    id: s.id, status: s.status, requested: JSON.parse(s.requested), approved: s.approved ? JSON.parse(s.approved) : [],
    reason: s.reason, minutes: s.minutes, requester: s.requester, created_at: s.created_at, decided_at: s.decided_at, expires_at: s.expires_at,
  });
  const keyList = () => db.prepare('SELECT name, entry_id, entry_title, field_label, access, domains, updated_at FROM broker_items ORDER BY name').all();
  const NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
  const B64 = /^[A-Za-z0-9+/=]{1,200000}$/;

  function siteAllowed(domains, url) {
    if (!domains) return true;
    let host;
    try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
    return domains.split(',').map(d => d.trim().toLowerCase()).filter(Boolean).some(d => host === d || host.endsWith('.' + d));
  }
  function decryptItem(it) {
    const aesKey = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(it.wrapped, 'base64'));
    const ct = Buffer.from(it.ct, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.from(it.iv, 'base64'));
    d.setAuthTag(ct.subarray(ct.length - 16));
    return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8');
  }

  // ---------- routes (all under /api/broker/) ----------
  return async function handle(req, res, p, method) {
    expireSessions();
    // public info for the page: is the broker on, which owner key, the broker's public key
    if (p === '/api/broker/info' && method === 'GET') {
      const o = owner();
      return send(res, 200, { enabled: !!o, owner_fingerprint: o ? o.fingerprint : null, pubkey: publicJwk });
    }
    // first registration of the owner's signing key (later changes must be signed by the current key)
    if (p === '/api/broker/owner' && method === 'POST') {
      const b = await readJson(req, 16384);
      let jwk = b.jwk;
      if (owner()) jwk = verifySigned(b, p).jwk;
      if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y || jwk.d) throw err(400, 'Bad public key');
      const pub = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
      db.prepare('INSERT OR REPLACE INTO broker_owner (id, jwk, fingerprint, created_at) VALUES (1, ?, ?, ?)').run(JSON.stringify(pub), jwkFingerprint(pub), now());
      log(null, null, 'owner-key-set', null, true, jwkFingerprint(pub));
      return send(res, 200, { ok: true, owner_fingerprint: jwkFingerprint(pub) });
    }
    // names only, never values (for the page and for the AI)
    if (p === '/api/broker/keys' && method === 'GET') return send(res, 200, { keys: keyList() });

    // ---- owner-signed changes ----
    if (p === '/api/broker/items' && method === 'POST') {          // replace all keys of one vault entry
      const pl = verifySigned(await readJson(req, 2 * 1024 * 1024), p);
      const entry = String(pl.entry_id || '');
      if (!/^[\w-]{6,40}$/.test(entry) || !Array.isArray(pl.items)) throw err(400, 'Bad items');
      const ins = db.prepare('INSERT INTO broker_items (name, entry_id, entry_title, field_label, access, domains, wrapped, iv, ct, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM broker_items WHERE entry_id = ?').run(entry);
        for (const it of pl.items) {
          if (!NAME.test(it.name) || !['name', 'usable'].includes(it.access)) throw err(400, 'Bad item ' + it.name);
          if (it.access === 'usable' && (!B64.test(it.wrapped || '') || !B64.test(it.iv || '') || !B64.test(it.ct || ''))) throw err(400, 'Missing value for ' + it.name);
          db.prepare('DELETE FROM broker_items WHERE name = ?').run(it.name);  // a name moved to another entry
          ins.run(it.name, entry, String(it.entry_title || '').slice(0, 120), String(it.field_label || '').slice(0, 80), it.access,
            String(it.domains || '').toLowerCase().replace(/[^a-z0-9.,-]/g, '').slice(0, 500),
            it.access === 'usable' ? it.wrapped : null, it.access === 'usable' ? it.iv : null, it.access === 'usable' ? it.ct : null, now());
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      broadcast('broker', { type: 'keys' });
      return send(res, 200, { ok: true, count: pl.items.length });
    }
    if (p === '/api/broker/items/delete' && method === 'POST') {
      const pl = verifySigned(await readJson(req, 16384), p);
      db.prepare('DELETE FROM broker_items WHERE entry_id = ?').run(String(pl.entry_id || ''));
      broadcast('broker', { type: 'keys' });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/broker/items/reset' && method === 'POST') {
      verifySigned(await readJson(req, 16384), p);
      db.prepare('DELETE FROM broker_items').run();
      broadcast('broker', { type: 'keys' });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/broker/decide' && method === 'POST') {
      const pl = verifySigned(await readJson(req, 65536), p);
      const s = db.prepare("SELECT * FROM broker_sessions WHERE id = ? AND status = 'pending'").get(String(pl.id || ''));
      if (!s) throw err(404, 'No pending request with that id');
      if (!pl.approve) {
        db.prepare("UPDATE broker_sessions SET status = 'denied', decided_at = ? WHERE id = ?").run(now(), s.id);
        log(s.id, null, 'session-denied', null, true);
      } else {
        const requested = JSON.parse(s.requested);
        const keys = (Array.isArray(pl.keys) ? pl.keys : requested).filter(k => requested.includes(k));
        const minutes = Math.max(5, Math.min(MAX_MINUTES, Number(pl.minutes) || s.minutes));
        db.prepare("UPDATE broker_sessions SET status = 'approved', approved = ?, minutes = ?, decided_at = ?, expires_at = ? WHERE id = ?")
          .run(JSON.stringify(keys), minutes, now(), now() + minutes * 60000, s.id);
        log(s.id, null, 'session-approved', keys.join(','), true, minutes + ' min');
      }
      const out = publicSession(db.prepare('SELECT * FROM broker_sessions WHERE id = ?').get(s.id));
      broadcast('broker', { type: 'session', id: s.id, status: out.status });
      return send(res, 200, out);
    }
    if (p === '/api/broker/end' && method === 'POST') {         // owner ends one session or all
      const pl = verifySigned(await readJson(req, 16384), p);
      const ids = pl.id ? [String(pl.id)] : db.prepare("SELECT id FROM broker_sessions WHERE status IN ('approved','pending')").all().map(r => r.id);
      for (const id of ids) {
        db.prepare("UPDATE broker_sessions SET status = 'ended', expires_at = ? WHERE id = ? AND status IN ('approved','pending')").run(now(), id);
        log(id, null, 'session-ended-by-owner', null, true);
        broadcast('broker', { type: 'session', id, status: 'ended' });
      }
      return send(res, 200, { ok: true, ended: ids.length });
    }

    // ---- for the page: sessions and log (no tokens, no values) ----
    if (p === '/api/broker/sessions' && method === 'GET') {
      const rows = db.prepare('SELECT * FROM broker_sessions ORDER BY created_at DESC LIMIT 30').all();
      return send(res, 200, { sessions: rows.map(publicSession) });
    }
    if (p === '/api/broker/log' && method === 'GET') {
      return send(res, 200, { log: db.prepare('SELECT ts, session_id, key, action, target, ok, detail FROM broker_log ORDER BY id DESC LIMIT 100').all() });
    }

    // ---- for the AI (cvkeys) ----
    if (p === '/api/broker/request' && method === 'POST') {
      const b = await readJson(req, 16384);
      const known = new Set(keyList().map(k => k.name));
      const keys = [...new Set((Array.isArray(b.keys) ? b.keys : []).map(String))];
      if (!keys.length) throw err(400, 'Name at least one key');
      const unknown = keys.filter(k => !known.has(k));
      if (unknown.length) throw err(404, 'Unknown key(s): ' + unknown.join(', ') + '. See  cvkeys list');
      const id = crypto.randomBytes(6).toString('hex');
      const token = crypto.randomBytes(32).toString('base64url');
      const minutes = Math.max(5, Math.min(MAX_MINUTES, Number(b.minutes) || 60));
      db.prepare("INSERT INTO broker_sessions (id, token_hash, status, requested, reason, minutes, requester, created_at) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?)")
        .run(id, sha256(token), JSON.stringify(keys), String(b.reason || '').slice(0, 300), minutes, String(b.requester || 'Claude').slice(0, 40), now());
      log(id, null, 'session-requested', keys.join(','), true, String(b.reason || '').slice(0, 200));
      broadcast('broker', { type: 'request', id, keys, minutes, reason: String(b.reason || '').slice(0, 300), requester: String(b.requester || 'Claude').slice(0, 40) });
      return send(res, 201, { id, token, status: 'pending' });
    }
    if (p === '/api/broker/session' && method === 'GET') return send(res, 200, publicSession(sessionFromToken(req)));
    if (p === '/api/broker/session/end' && method === 'POST') {    // the AI ends its own session
      const s = sessionFromToken(req);
      db.prepare("UPDATE broker_sessions SET status = 'ended', expires_at = ? WHERE id = ? AND status IN ('approved','pending')").run(now(), s.id);
      log(s.id, null, 'session-ended-by-ai', null, true);
      broadcast('broker', { type: 'session', id: s.id, status: 'ended' });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/broker/value' && method === 'POST') {           // hand a value to cvkeys for one declared use
      const s = sessionFromToken(req);
      const b = await readJson(req, 16384);
      const key = String(b.key || '');
      const purpose = b.purpose || {};
      const target = purpose.type === 'http' ? String(purpose.url || '') : purpose.type === 'run' ? 'run: ' + String(purpose.command || '').slice(0, 200) : '';
      const deny = (status, msg) => { log(s.id, key, 'value-denied', target, false, msg); throw err(status, msg); };
      if (s.status !== 'approved') deny(403, `Session is ${s.status}`);
      if (!JSON.parse(s.approved || '[]').includes(key)) deny(403, `${key} is not approved in this session`);
      const it = db.prepare('SELECT * FROM broker_items WHERE name = ?').get(key);
      if (!it) deny(404, `${key} no longer exists`);
      if (it.access !== 'usable') deny(403, `${key} is "name only" in the vault`);
      if (purpose.type === 'http') { if (!siteAllowed(it.domains, purpose.url)) deny(403, `${key} may only be used for: ${it.domains}`); }
      else if (purpose.type !== 'run') deny(400, 'Say what the value is for (http or run)');
      let value;
      try { value = decryptItem(it); } catch { deny(500, 'Could not decrypt (re-save the item in the vault)'); }
      log(s.id, key, purpose.type === 'http' ? 'used-for-http' : 'used-for-run', target, true);
      return send(res, 200, { value, expires_at: s.expires_at });
    }
    throw err(404, 'Not found');
  };
};
