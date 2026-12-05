import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SECRET = 'test-secret-'.padEnd(48, 'x');
const PASSWORD = 'correct horse 1!';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'share-'));
const hash = execFileSync(process.execPath, [new URL('../tools/hash.js', import.meta.url).pathname], { input: PASSWORD }).toString().trim();
const PORT = 18771;
const base = `http://127.0.0.1:${PORT}`;
let child;

const authKey = Buffer.from(crypto.hkdfSync('sha256', SECRET, 'clipvault-share', 'auth', 32));
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const sign = (ts, method, p, body) => crypto.createHmac('sha256', authKey).update([ts, method, p, sha(body)].join('\n')).digest('hex');
async function admin(method, p, body = '', query = '') {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const ts = Date.now();
  return fetch(base + p + query, { method, body: method === 'GET' ? undefined : buf, headers: { 'x-ts': String(ts), 'x-sig': sign(ts, method, p + query, buf) } });
}
const page = (p, o = {}, cookie = '', csrf = '') => fetch(base + p, { ...o, headers: { 'x-share': '1', ...(cookie ? { cookie } : {}), ...(csrf ? { 'x-csrf': csrf } : {}), ...(o.headers || {}) } });
async function login(pw = PASSWORD, ip = '9.9.9.9') {
  return fetch(base + '/api/login', { method: 'POST', headers: { 'x-share': '1', 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify({ password: pw }) });
}

before(async () => {
  child = spawn(process.execPath, [new URL('../server.js', import.meta.url).pathname], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dir, SHARE_SECRET: SECRET, SHARE_PASSWORD_HASH: hash, ALLOWED_HOSTS: '' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i += 1) { try { if ((await fetch(base + '/healthz')).ok) return; } catch { /* starting */ } await new Promise(r => setTimeout(r, 100)); }
  throw new Error('server did not start');
});
after(() => { child.kill(); });

test('off by default: every page and API answers 404, health still works', async () => {
  assert.equal((await fetch(base + '/')).status, 404);
  assert.equal((await page('/api/items')).status, 404);
  assert.equal((await login()).status, 404);
  assert.equal((await fetch(base + '/healthz')).status, 200);
});

test('admin routes: unsigned, wrong signature, replayed and old requests are 404', async () => {
  assert.equal((await fetch(base + '/_in/status')).status, 404);
  assert.equal((await fetch(base + '/_in/status', { headers: { 'x-ts': String(Date.now()), 'x-sig': 'a'.repeat(64) } })).status, 404);
  const ok = await admin('GET', '/_in/status');
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { enabled: false, items: 0, bytes: 0 });
  const ts = Date.now();
  const h = { 'x-ts': String(ts), 'x-sig': sign(ts, 'GET', '/_in/status', Buffer.alloc(0)) };
  assert.equal((await fetch(base + '/_in/status', { headers: h })).status, 200);
  assert.equal((await fetch(base + '/_in/status', { headers: h })).status, 404, 'a signed request cannot be replayed');
  const old = ts - 600000;
  assert.equal((await fetch(base + '/_in/status', { headers: { 'x-ts': String(old), 'x-sig': sign(old, 'GET', '/_in/status', Buffer.alloc(0)) } })).status, 404);
  assert.equal((await admin('POST', '/_in/publish', 'hello', '?kind=text')).status, 409, 'publishing while off is refused');
});

test('on: login, security headers, publish, list, drop, download, delete', async () => {
  assert.equal((await admin('PUT', '/_in/enabled', { on: true })).status, 200);
  const index = await fetch(base + '/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(index.headers.get('x-frame-options'), 'DENY');
  assert.equal((await page('/api/items')).status, 401);
  assert.equal((await login('wrong')).status, 401);
  const ok = await login();
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.match(ok.headers.get('set-cookie'), /__Host-cvs=.*HttpOnly.*Secure.*SameSite=Strict/);
  const { csrf } = await ok.json();
  const pub = await admin('POST', '/_in/publish', 'secret note', '?kind=text&ttl=3600');
  assert.equal(pub.status, 201);
  const file = await admin('POST', '/_in/publish', Buffer.from('<html><script>alert(1)</script></html>'), '?kind=file&name=a%2F..%2Fb.html&mime=text%2Fhtml');
  assert.equal(file.status, 201);
  const fid = (await file.json()).id;
  const list = await (await page('/api/items', {}, cookie)).json();
  assert.equal(list.items.length, 2);
  assert.ok(list.items.some(i => i.text === 'secret note'));
  const dl = await page(`/api/items/${fid}/raw`, {}, cookie);
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
  assert.match(dl.headers.get('content-disposition'), /^attachment; filename="a_\.\._b\.html"/);
  assert.match(dl.headers.get('content-security-policy'), /sandbox/);
  assert.equal(await dl.text(), '<html><script>alert(1)</script></html>');
  const drop = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'from outside' }) };
  assert.equal((await page('/api/drop', drop, cookie)).status, 403, 'needs the csrf token');
  assert.equal((await page('/api/drop', drop, cookie, csrf)).status, 201);
  assert.equal((await page('/api/drop', { method: 'POST', headers: { 'content-type': 'image/png', 'x-filename': 'pic.png' }, body: Buffer.from('PNGDATA') }, cookie, csrf)).status, 201);
  const inbox = await (await admin('GET', '/_in/inbox')).json();
  assert.equal(inbox.items.length, 2);
  const one = inbox.items.find(i => i.kind === 'text');
  assert.equal(await (await admin('GET', `/_in/inbox/${one.id}`)).text(), 'from outside');
  assert.equal((await admin('DELETE', `/_in/items/${one.id}`)).status, 200);
  assert.equal((await (await admin('GET', '/_in/inbox')).json()).items.length, 1);
  assert.equal((await page('/_in/status', {}, cookie)).status, 404, 'a visitor session is not admin');
  assert.equal((await page(`/api/items/${fid}`, { method: 'DELETE' }, cookie)).status, 403);
  assert.equal((await page(`/api/items/${fid}`, { method: 'DELETE' }, cookie, csrf)).status, 200);
  assert.equal((await page('/api/drop', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: Buffer.alloc(26 * 1024 * 1024) }, cookie, csrf)).status, 413);
});

test('five wrong passwords lock that address; the right password is refused while locked', async () => {
  for (let i = 0; i < 5; i += 1) assert.equal((await login('nope', '1.1.1.1')).status, 401);
  assert.equal((await login(PASSWORD, '1.1.1.1')).status, 429);
  assert.equal((await login(PASSWORD, '2.2.2.2')).status, 200, 'other addresses still work');
});

test('turning it off wipes every item and every login', async () => {
  const ok = await login(PASSWORD, '3.3.3.3');
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await admin('PUT', '/_in/enabled', { on: false })).status, 200);
  assert.equal((await page('/api/items', {}, cookie)).status, 404);
  assert.equal((await fetch(base + '/')).status, 404);
  assert.deepEqual(await (await admin('GET', '/_in/status')).json(), { enabled: false, items: 0, bytes: 0 });
  assert.deepEqual(fs.readdirSync(path.join(dir, 'blobs')), []);
  await admin('PUT', '/_in/enabled', { on: true });
  assert.equal((await page('/api/items', {}, cookie)).status, 401, 'nobody stays signed in');
});
