'use strict';
// Web Push without dependencies: VAPID (RFC 8292, ES256 JWT) and aes128gcm payload encryption (RFC 8291).
// Used for notifications on devices where Clipvault is closed: an iPad Home Screen app (iPadOS 16.4+),
// Chrome, Edge or Firefox. Payloads are end-to-end encrypted to each subscription, so the push service
// (Apple, Google, Mozilla, Microsoft) relays them without being able to read them.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const b64u = buf => Buffer.from(buf).toString('base64url');
const unb64u = s => Buffer.from(String(s), 'base64url');
// Only real push services: the server POSTs to the endpoint, so it must not be any URL a client names.
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

module.exports = function push({ db, dataDir, send, readJson, now, origin }) {
  db.exec(`CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
    device TEXT, previews INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, last_ok INTEGER)`);

  // The VAPID key pair is made once and kept in the data volume (never leaves the server).
  const dir = path.join(dataDir, 'push');
  const keyFile = path.join(dir, 'vapid.json');
  let vapid;
  try { vapid = JSON.parse(fs.readFileSync(keyFile, 'utf8')); }
  catch {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    vapid = { jwk: privateKey.export({ format: 'jwk' }), pub: b64u(publicKey.export({ format: 'der', type: 'spki' }).subarray(-65)) };
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(keyFile, JSON.stringify(vapid), { mode: 0o600 });
  }
  const signKey = crypto.createPrivateKey({ key: vapid.jwk, format: 'jwk' });

  function vapidHeader(endpoint) {
    const aud = new URL(endpoint).origin;
    const enc = o => b64u(JSON.stringify(o));
    const unsigned = enc({ typ: 'JWT', alg: 'ES256' }) + '.' + enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: origin });
    const sig = crypto.sign('sha256', Buffer.from(unsigned), { key: signKey, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${unsigned}.${b64u(sig)}, k=${vapid.pub}`;
  }

  // RFC 8291: ECDH with the browser's key, HKDF with its auth secret, one AES-128-GCM record.
  function encrypt(sub, payload) {
    const uaPublic = unb64u(sub.p256dh), authSecret = unb64u(sub.auth);
    const ecdh = crypto.createECDH('prime256v1');
    const asPublic = ecdh.generateKeys();
    const shared = ecdh.computeSecret(uaPublic);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret,
      Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
    const salt = crypto.randomBytes(16);
    const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
    const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
    const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
    const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
    const head = Buffer.alloc(21);
    salt.copy(head, 0); head.writeUInt32BE(4096, 16); head[20] = asPublic.length;
    return Buffer.concat([head, asPublic, body]);
  }

  async function deliver(sub, msg) {
    try {
      const r = await fetch(sub.endpoint, {
        method: 'POST',
        headers: { Authorization: vapidHeader(sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
        body: encrypt(sub, JSON.stringify(msg)),
        signal: AbortSignal.timeout(15000),
      });
      if (r.status === 404 || r.status === 410) db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(sub.endpoint);  // unsubscribed
      else if (r.ok) db.prepare('UPDATE push_subs SET last_ok = ? WHERE endpoint = ?').run(now(), sub.endpoint);
      else console.warn('push', new URL(sub.endpoint).host, r.status, (await r.text()).slice(0, 200));
      return r.status;
    } catch (e) { console.warn('push', e.message); return 0; }
  }

  const preview = t => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > 140 ? s.slice(0, 140) + '…' : s; };

  /** Called for every broadcast; sends the ones worth a notification to everyone else. */
  function onEvent(type, data) {
    if (type === 'clip' && data && data.id) {
      // sent to one device only: just that device is notified
      const subs = data.target ? db.prepare('SELECT * FROM push_subs WHERE device = ?').all(data.target)
        : db.prepare('SELECT * FROM push_subs WHERE device IS NOT ? OR device IS NULL').all(data.device);
      for (const s of subs) {
        const what = data.kind === 'text' ? (s.previews ? preview(data.text) : 'New text') :
          data.kind === 'image' ? (s.previews && data.filename ? 'Image: ' + data.filename : 'New image') :
          data.kind === 'bundle' ? 'New files' : (s.previews && data.filename ? 'File: ' + data.filename : 'New file');
        deliver(s, { type: 'clip', id: data.id, title: `From ${data.device}`, body: what, tag: 'clip-' + data.id, url: '/#clip=' + data.id });
      }
    } else if (type === 'broker' && data && data.type === 'request') {
      const n = (data.keys || []).length;
      const body = `${data.requester || 'AI'} wants ${n} vault key${n === 1 ? '' : 's'}: ${(data.keys || []).join(', ')}` + (data.reason ? ` · ${preview(data.reason)}` : '');
      for (const s of db.prepare('SELECT * FROM push_subs').all())
        deliver(s, { type: 'ai', title: 'AI access request', body, tag: 'ai-' + data.id, url: '/#vault' });
    }
  }

  async function handle(req, res, p, method) {
    if (p === '/api/push/key' && method === 'GET') return send(res, 200, { key: vapid.pub });
    if (method !== 'POST') return send(res, 405, { error: 'Method not allowed' });
    const b = await readJson(req);
    const endpoint = String(b.endpoint || b.subscription?.endpoint || '');
    if (p === '/api/push/subscribe') {
      const s = b.subscription || {};
      let host = '';
      try { const u = new URL(endpoint); if (u.protocol === 'https:') host = u.hostname; } catch {}
      if (!host || !PUSH_HOSTS.some(r => r.test(host))) return send(res, 400, { error: 'Not a known push service' });
      if (!s.keys || !s.keys.p256dh || !s.keys.auth) return send(res, 400, { error: 'Missing keys' });
      db.prepare(`INSERT INTO push_subs (endpoint, p256dh, auth, device, previews, created_at) VALUES (?, ?, ?, ?, ?, ?)
                  ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device, previews = excluded.previews`)
        .run(endpoint, String(s.keys.p256dh), String(s.keys.auth), String(b.device || '').slice(0, 40) || null, b.previews === false ? 0 : 1, now());
      return send(res, 200, { ok: true });
    }
    if (p === '/api/push/unsubscribe') {
      db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/push/test') {
      const s = db.prepare('SELECT * FROM push_subs WHERE endpoint = ?').get(endpoint);
      if (!s) return send(res, 404, { error: 'This device is not subscribed' });
      const status = await deliver(s, { type: 'test', title: 'Clipvault', body: 'Notifications work. New clips and AI access requests will show up here.', tag: 'test', url: '/' });
      return send(res, status >= 200 && status < 300 ? 200 : 502, { status });
    }
    return send(res, 404, { error: 'Not found' });
  }

  return { handle, onEvent, _encrypt: encrypt, _vapidHeader: vapidHeader, publicKey: vapid.pub };
};
