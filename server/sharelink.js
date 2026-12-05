'use strict';
// The private Clipvault's side of the public share page (see ../share). Everything here is OUTBOUND: this
// server calls the public one with HMAC-signed requests; the public one can never call in. Without SHARE_URL
// and SHARE_SECRET the feature is off and its menu entries stay hidden.
const crypto = require('node:crypto');

const URL_BASE = String(process.env.SHARE_URL || '').replace(/\/+$/, '');
const SECRET = String(process.env.SHARE_SECRET || '');
const configured = (/^https:\/\//.test(URL_BASE) || /^http:\/\/(127\.0\.0\.1|localhost)[:\/]/.test(URL_BASE)) && SECRET.length >= 32;
const AUTH_KEY = configured ? Buffer.from(crypto.hkdfSync('sha256', SECRET, 'clipvault-share', 'auth', 32)) : null;
// SHARE_VIA=host:port sends the calls to the proxy inside the VM (e.g. coolify-proxy:80) with the public host name
// in the Host header, so they never leave the machine and do not depend on public DNS.
const VIA = String(process.env.SHARE_VIA || '');
const http = require('node:http');
function viaRequest(method, path, headers, body) {
  const [host, port] = VIA.split(':');
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port: Number(port) || 80, method, path, headers: { ...headers, host: new URL(URL_BASE).host, 'content-length': String(body.length) }, timeout: 60000 }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), headers: res.headers }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

/** One signed call. Returns {status, body: Buffer, headers}. Never throws for HTTP errors, only for network ones. */
async function call(method, path, body = Buffer.alloc(0), query = '') {
  if (!configured) throw new Error('Public share is not set up');
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const ts = Date.now();
  const sig = crypto.createHmac('sha256', AUTH_KEY).update([ts, method, path + query, sha(buf)].join('\n')).digest('hex');
  const hdrs = { 'x-ts': String(ts), 'x-sig': sig, 'user-agent': 'clipvault-private' };
  if (VIA) return viaRequest(method, path + query, hdrs, method === 'GET' || method === 'DELETE' ? Buffer.alloc(0) : buf);
  const r = await fetch(URL_BASE + path + query, {
    method, body: method === 'GET' || method === 'DELETE' ? undefined : buf,
    headers: { 'x-ts': String(ts), 'x-sig': sig, 'user-agent': 'clipvault-private' },
    signal: AbortSignal.timeout(60000), redirect: 'error',
  });
  return { status: r.status, body: Buffer.from(await r.arrayBuffer()), headers: r.headers };
}
const json = r => { try { return JSON.parse(r.body.toString('utf8')); } catch { return {}; } };

module.exports = { configured, url: URL_BASE, call, json };
