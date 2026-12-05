/* Clipvault front end. Plain JS, no build step. */
'use strict';

// ---------------------------------------------------------------- utilities
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const store = {
  get(k, d) { try { const v = localStorage.getItem('cv.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cv.' + k, JSON.stringify(v)); } catch {} },
};
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'html') el.innerHTML = v; // only ever used with constant icon strings
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}
const I = {
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5L20 7"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 17v5M9 3h6l-1 6 4 4H6l4-4z"/></svg>',
  globe: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 4v12m-5-5 5 5 5-5M5 20h14"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6C3.8 8.4 2 12 2 12s3.6 7 10 7a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/></svg>',
  starOn: '<svg viewBox="0 0 24 24" style="fill:currentColor"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  dice: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/></svg>',
  robot: '<svg viewBox="0 0 24 24"><rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3v4M9 12h.01M15 12h.01M9 16h6"/></svg>',
  view: '<svg viewBox="0 0 24 24"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
  play: '<svg viewBox="0 0 24 24" style="fill:currentColor;stroke:none"><path d="M8 5v14l11-7z"/></svg>',
  dup: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>',
};
const icon = name => h('span', { html: I[name], style: 'display:contents' });

// Toasts live in a popover so they sit in the browser's top layer, above any open page or pop-up.
function raiseToasts() {
  const box = $('#toasts');
  if (!box.showPopover) return;
  try { if (box.matches(':popover-open')) box.hidePopover(); if (box.children.length) box.showPopover(); } catch {}
}
function toast(msg, opts = {}) {
  const t = h('div', { class: 'toast' + (opts.bad ? ' bad' : '') }, h('span', { text: msg }));
  if (opts.action) t.append(h('button', { text: opts.action, onclick: () => { opts.onAction(); t.remove(); raiseToasts(); } }));
  $('#toasts').append(t);
  raiseToasts();
  setTimeout(() => { t.remove(); raiseToasts(); }, opts.ms || 2600);
}
function ago(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
const fmtSize = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const hue = s => { let x = 0; for (const c of s) x = (x * 31 + c.codePointAt(0)) >>> 0; return x % 360; };

function ask(title, text, { input = null, ok = 'OK', danger = false } = {}) {
  const d = $('#ask');
  $('#ask-title').textContent = title;
  $('#ask-text').textContent = text || '';
  const inp = $('#ask-input');
  inp.hidden = input === null;
  inp.value = input ?? '';
  inp.type = 'text';
  const okBtn = $('#ask-ok');
  okBtn.textContent = ok;
  okBtn.classList.toggle('danger', danger);
  okBtn.style.background = danger ? 'var(--bad)' : '';
  okBtn.style.borderColor = danger ? 'var(--bad)' : '';
  d.returnValue = '';
  d.showModal();
  if (input !== null) setTimeout(() => { inp.focus(); inp.select(); }, 30);
  return new Promise(res => d.addEventListener('close', () => res(d.returnValue === 'ok' ? (input !== null ? inp.value : true) : null), { once: true }));
}
document.addEventListener('click', e => { const c = e.target.closest('[data-close]'); if (c) c.closest('dialog').close(); });

// ---------------------------------------------------------------- device + api
function guessDevice() {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Mac/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows laptop';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Browser';
}
// Inside the Android and Windows apps the page uses the app's own device name, so each device shows up once
// in the online list (the app and its page are one device).
const appDevice = (() => {
  try {
    if (window.ClipvaultApp && typeof window.ClipvaultApp.deviceName === 'function') return window.ClipvaultApp.deviceName() || null;
    if (window.__cvDesk && window.__cvDesk.device) return window.__cvDesk.device;
    if (window.__cvIOS && window.__cvIOS.device) return window.__cvIOS.device;
  } catch {}
  return null;
})();
let device = appDevice || store.get('device', null) || guessDevice();
const settings = Object.assign({ autocopy: true, autodetect: true, autolock: 5, clear: 45, lockOnLeave: true, relaySecrets: true }, store.get('settings', {}));
if (!settings.v2) { settings.autocopy = true; settings.autodetect = true; settings.v2 = true; store.set('settings', settings); }
const saveSettings = () => store.set('settings', settings);

async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const opts = { method, headers: { 'X-Clipvault': '1', 'X-Device': encodeURIComponent(device).replace(/%20/g, ' '), ...headers } };
  if (body !== undefined) {
    if (body instanceof Blob || body instanceof ArrayBuffer || typeof body === 'string') opts.body = body;
    else { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  }
  const r = await fetch(path, opts);
  if (raw) return r;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'Request failed (' + r.status + ')'), { status: r.status });
  return data;
}

// ---------------------------------------------------------------- clipboard helpers
async function writeText(text) {
  lastLocal.text = text; saveLastLocal();
  if (window.ClipvaultApp && window.ClipvaultApp.noteCopied) try { window.ClipvaultApp.noteCopied(text); } catch {}
  if (window.chrome && window.chrome.webview) try { window.chrome.webview.postMessage({ type: 'noteCopied', text }); } catch {}
  // iPad app: the app writes the clipboard (no focus/tap rules there)
  if (window.__cvIOS && /ClipvaultiOS\//.test(navigator.userAgent)) { window.__cvIOS.post({ type: 'copy', text }); return true; }
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0;top:0' });
    ta.value = text; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {}
    ta.remove(); return ok;
  }
}
// What this device's clipboard held when we last looked (or last wrote to it ourselves)
const lastLocal = store.get('lastLocal', { text: null, img: null, imgSkip: false });
const saveLastLocal = () => store.set('lastLocal', { text: typeof lastLocal.text === 'string' && lastLocal.text.length < 100000 ? lastLocal.text : null, img: lastLocal.img, imgSkip: lastLocal.imgSkip });
let lastSecretCopy = 0;
async function suppressSecret(text) {
  try {
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
    await api('/api/clips/suppress', { method: 'POST', body: { hash, seconds: settings.clear > 0 ? Math.min(settings.clear + 60, 600) : 600 } });
  } catch { /* offline: the local checks still apply */ }
}
async function copySecret(text, what = 'Copied') {
  await suppressSecret(text);
  const ok = await writeText(text);
  if (!ok) return toast('Could not copy on this browser', { bad: true });
  if (settings.relaySecrets !== false) api('/api/clips/secret', { method: 'POST', body: { text, clear: settings.clear } }).catch(() => {});
  const token = ++lastSecretCopy;
  if (settings.clear > 0) {
    toast(`${what}. Clears in ${settings.clear}s`);
    setTimeout(async () => {
      if (token !== lastSecretCopy) return;
      try { if ((await navigator.clipboard.readText()) !== text) return; } catch { if (!document.hasFocus()) return; }
      writeText('').catch(() => {});
    }, settings.clear * 1000);
  } else toast(what);
}
function flash(btn) {
  btn.classList.add('done');
  const old = btn.innerHTML;
  btn.innerHTML = I.check + (btn.classList.contains('copy-btn') ? ' Copied' : '');
  setTimeout(() => { btn.classList.remove('done'); btn.innerHTML = old; }, 1300);
}
async function toPng(blob) {
  if (blob.type === 'image/png') return blob;
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  return new Promise(r => c.toBlob(r, 'image/png'));
}

// ================================================================= CLIPBOARD VIEW
let clips = [];
let clipFilter = 'all';
let unread = 0;
const fresh = new Set();

async function loadClips() {
  try {
    const d = await api('/api/clips');
    clips = d.clips;
    renderDevices(d.devices);
    renderClips();
  } catch (e) { toast(e.message, { bad: true }); }
}

function renderDevices(list) {
  const box = $('#devices');
  box.replaceChildren(h('span', { class: 'lbl', text: list.length ? 'Online now:' : 'No devices online' }));
  for (const d of list.sort((a, b) => (b.name === device) - (a.name === device))) {
    box.append(h('span', { class: 'dev' + (d.name === device ? ' me' : ''), title: d.tabs > 1 ? d.tabs + ' tabs' : '' },
      h('i'), d.name === device ? d.name + ' (this)' : d.name));
  }
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]]/g;
function linkified(text) {
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    frag.append(text.slice(last, m.index));
    frag.append(h('a', { href: m[0], target: '_blank', rel: 'noopener noreferrer', text: m[0], onclick: e => e.stopPropagation() }));
    last = m.index + m[0].length;
  }
  frag.append(text.slice(last));
  return frag;
}

function burnText(c) {
  if (c.pinned || !c.expires_at) return null;
  const s = Math.max(0, Math.round((c.expires_at - Date.now()) / 1000));
  const t = s < 60 ? s + 's' : s < 3600 ? Math.ceil(s / 60) + 'm' : s < 172800 ? Math.round(s / 3600) + 'h' : Math.round(s / 86400) + 'd';
  return 'deletes in ' + t;
}
// c._base is set for a file inside a bundle (/api/clips/<bundle>/files/<file>)
const rawUrl = c => (c._base || `/api/clips/${c.id}`) + '/raw';
// HEIC photos (iPad/iPhone) are stored as they are; Chrome, Edge and Android get a JPG copy to show or copy
const imgUrl = c => rawUrl(c) + (/^image\/hei[cf]$/.test(c.mime || '') && !c._base ? '?as=jpeg' : '');
const TEXTISH = ['text', 'doc', 'slides', 'table'];
const hasText = c => !!c.text || (!!c._base && TEXTISH.includes(c.preview));
const PREVIEW_LABEL = { pdf: 'PDF', video: 'Video', audio: 'Audio', text: 'Text file', table: 'Spreadsheet', doc: 'Document', slides: 'Slides', image: 'Image', none: 'File' };
function fileLabel(c) {
  const e = ((c.filename || '').match(/\.([a-z0-9]{1,8})$/i) || [])[1];
  return (e ? e.toUpperCase() + ' · ' : '') + fmtSize(c.size);
}
function tableFrom(text, maxRows, maxCols) {
  const rows = (text || '').split('\n').slice(0, maxRows).map(r => r.split('\t').slice(0, maxCols));
  const width = Math.max(1, ...rows.map(r => r.length));
  rows.forEach(r => { while (r.length < width) r.push(''); });
  return h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' },
    rows.map((r, i) => h('tr', {}, r.map(cell => h(i === 0 ? 'th' : 'td', { text: cell }))))));
}
function fileHead(c) {
  return h('div', { class: 'clip-file' }, icon('file'), h('div', {}, c.filename || PREVIEW_LABEL[c.preview] || 'File', h('small', { text: fileLabel(c) })));
}
async function copyImage(c, btn) {
  try {
    lastLocal.imgSkip = true; saveLastLocal();
    const blob = fetch(imgUrl(c)).then(r => r.blob()).then(toPng);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    if (btn) flash(btn);
  } catch { lastLocal.imgSkip = false; toast('This browser cannot copy images. Use Download.', { bad: true }); }
}
async function fullText(c) {
  if (c.kind === 'text') return c.truncated ? (await api(`/api/clips/${c.id}/raw`, { raw: true })).text() : c.text;
  return c.truncated || c._base ? (await api((c._base || `/api/clips/${c.id}`) + '/text', { raw: true })).text() : c.text;
}

// ---------- public share page (a separate password-protected site, off by default) ----------
const publicState = { configured: false, enabled: false, reachable: false, url: '' };
async function loadPublic() {
  try { Object.assign(publicState, { configured: false }, await api('/api/public')); } catch { publicState.configured = false; }
  renderPublic();
}
async function sendPublic(c) {
  if (c.kind === 'bundle') return toast('Groups of files cannot go to the public page. Send one file.', { bad: true });
  if (!publicState.enabled) return toast('The public page is off. Turn it on in Settings first.', { bad: true });
  try {
    const r = await api(`/api/clips/${c.id}/public`, { method: 'POST', body: { ttl: 86400 } });
    toast(`On the public page for ${r.hours} hours`);
  } catch (e) { toast(e.message, { bad: true }); }
}
function renderPublic() {
  const g = $('#public-group');
  if (!g) return;
  g.hidden = !publicState.configured;
  if (!publicState.configured) return;
  const on = publicState.reachable && publicState.enabled;
  $('#set-public').checked = on;
  $('#set-public').disabled = !publicState.reachable;
  $('#public-note').textContent = !publicState.reachable ? 'The public site cannot be reached right now.'
    : on ? `ON · ${publicState.items} item${publicState.items === 1 ? '' : 's'} there · ${publicState.url}` : 'OFF · the public site does not exist while this is off';
  renderClips();
}
// A zipped folder is shown like a group: its first entries come with the clip, the rest on demand.
function asZipGroup(c) {
  return { ...c, _zip: true, _count: c.zip.count, files: c.zip.first };
}
function clipCard(c) {
  if (c.kind === 'bundle') return bundleCard(c);
  if (c.preview === 'zip' && c.zip) return bundleCard(asZipGroup(c));
  const burn = burnText(c);
  const head = h('div', { class: 'clip-head' },
    c.pinned ? h('span', { class: 'pin-ic', html: I.pin, title: 'Pinned: kept until you unpin it' }) : null,
    h('span', { class: 'who', text: c.device }),
    c.target ? h('span', { class: 'to', text: '→ ' + c.target, title: 'Sent to this device only' }) : null,
    h('span', { text: '· ' + ago(c.created_at), 'data-ts': c.created_at }),
    burn ? h('span', { class: 'burn', text: '· ' + burn, 'data-exp': c.expires_at, title: 'Deleted automatically' }) : null);

  const pv = c.kind === 'text' ? 'cliptext' : c.kind === 'image' ? 'image' : (c.preview || 'none');
  const open = () => openViewer(c);
  let body;
  if (pv === 'cliptext') {
    const pre = h('pre', { class: 'clip-text' + (c.text.length > 400 || c.text.split('\n').length > 8 ? ' long' : '') }, linkified(c.text));
    body = h('div', { class: 'clip-body', title: 'Tap to expand' }, pre);
    body.addEventListener('click', () => body.parentElement.classList.toggle('open'));
  } else if (pv === 'image') {
    const img = h('img', { class: 'clip-img', src: imgUrl(c), alt: c.filename || 'Image', loading: 'lazy' });
    img.addEventListener('error', () => img.replaceWith(h('div', { class: 'clip-file' }, icon('file'), h('div', {}, c.filename || 'Image', h('small', { text: 'This browser cannot show ' + (c.mime || 'this image') + ' · ' + fmtSize(c.size) })))));
    body = h('div', { class: 'clip-body', title: 'Open' }, img);
    body.addEventListener('click', open);
  } else if (pv === 'pdf' && inApp) {
    // the Android WebView can't show a PDF inside the page (it would download it instead)
    body = h('div', { class: 'clip-body' }, fileHead(c));
  } else if (pv === 'pdf') {
    body = h('div', { class: 'clip-body' }, fileHead(c),
      h('div', { class: 'pdf-thumb' },
        h('iframe', { src: rawUrl(c) + '#toolbar=0&navpanes=0&scrollbar=0&view=FitH', loading: 'lazy', tabindex: '-1', title: 'PDF preview', 'aria-hidden': 'true' }),
        h('button', { class: 'thumb-cover', 'aria-label': 'Open PDF', onclick: open })));
  } else if (pv === 'video') {
    body = h('div', { class: 'clip-body' },
      h('div', { class: 'video-thumb' },
        h('video', { src: rawUrl(c) + '#t=0.1', preload: 'metadata', muted: true, playsinline: true }),
        h('button', { class: 'thumb-cover play', html: I.play, 'aria-label': 'Play video', onclick: open })),
      h('div', { class: 'thumb-cap', text: (c.filename || 'Video') + ' · ' + fmtSize(c.size) }));
  } else if (pv === 'audio') {
    body = h('div', { class: 'clip-body' }, fileHead(c), h('audio', { src: rawUrl(c), controls: true, preload: 'none', class: 'clip-audio' }));
  } else if (pv === 'table' && c.text) {
    body = h('div', { class: 'clip-body', title: 'Open' }, fileHead(c), tableFrom(c.text, 6, 5));
    body.addEventListener('click', open);
  } else if ((pv === 'text' || pv === 'doc' || pv === 'slides') && c.text) {
    body = h('div', { class: 'clip-body', title: 'Open' }, fileHead(c), h('pre', { class: 'clip-text long snippet' + (pv === 'text' ? '' : ' prose'), text: c.text.slice(0, 700) }));
    body.addEventListener('click', open);
  } else {
    body = h('div', { class: 'clip-body' }, fileHead(c));
  }

  let primary;
  const dl = () => h('a', { class: 'copy-btn', html: I.down + ' Download', href: rawUrl(c) + '?download', download: c.filename || '' });
  if (pv === 'cliptext') {
    primary = h('button', { class: 'copy-btn', html: I.copy + ' Copy', onclick: async e => {
      const btn = e.currentTarget;
      if (await writeText(await fullText(c))) flash(btn); else toast('Could not copy', { bad: true });
    } });
  } else if (pv === 'image') {
    primary = h('button', { class: 'copy-btn', html: I.copy + ' Copy', onclick: e => copyImage(c, e.currentTarget) });
  } else if (c.text && ['text', 'doc', 'slides', 'table'].includes(pv)) {
    primary = h('button', { class: 'copy-btn', html: I.copy + ' Copy text', title: 'Copy the text inside this file', onclick: async e => {
      const btn = e.currentTarget;
      if (await writeText(await fullText(c))) flash(btn); else toast('Could not copy', { bad: true });
    } });
  } else primary = dl();

  const canView = pv !== 'cliptext' && !(pv === 'none' || ((pv === 'text' || pv === 'doc' || pv === 'slides' || pv === 'table') && !c.text));
  const foot = h('div', { class: 'clip-foot' },
    h('span', { class: 'meta', text: c.kind === 'text' ? `${c.text.length.toLocaleString()} chars` : fmtSize(c.size) }),
    canView ? h('button', { class: 'icon-btn sm', html: I.view, title: 'Preview', 'aria-label': 'Preview', onclick: open }) : null,
    c.kind !== 'text' && primary.tagName !== 'A' ? h('a', { class: 'icon-btn sm', html: I.down, title: 'Download', 'aria-label': 'Download', href: rawUrl(c) + '?download', download: c.filename || '' }) : null,
    publicState.configured ? h('button', { class: 'icon-btn sm', html: I.globe, title: 'Send to the public page', 'aria-label': 'Send to the public page', onclick: () => sendPublic(c) }) : null,
    h('button', { class: 'icon-btn sm', html: I.pin, title: c.pinned ? 'Unpin' : 'Pin (keeps it until you unpin it)', 'aria-label': 'Pin', style: c.pinned ? 'color:var(--accent)' : '',
      onclick: () => api(`/api/clips/${c.id}`, { method: 'PATCH', body: { pinned: !c.pinned } }).catch(e => toast(e.message, { bad: true })) }),
    h('button', { class: 'icon-btn sm', html: I.trash, title: 'Delete', 'aria-label': 'Delete',
      onclick: () => api(`/api/clips/${c.id}`, { method: 'DELETE' }).catch(e => toast(e.message, { bad: true })) }),
    primary);
  return h('li', { class: 'clip card' + (fresh.has(c.id) ? ' fresh' : ''), 'data-id': c.id }, head, body, foot);
}

// ---------- bundles (several files or a folder in one clip) ----------
const fileClip = (b, f) => ({ id: b.id, _base: b._zip ? `/api/clips/${b.id}/zip/${f.id}` : `/api/clips/${b.id}/files/${f.id}`, kind: f.preview === 'image' ? 'image' : 'file',
  preview: f.preview, mime: f.mime, filename: f.name.split('/').pop(), path: f.name, size: f.size, device: b.device, created_at: b.created_at, text: null });
function extBadge(name) { return ((name.match(/\.([a-z0-9]{1,5})$/i) || [])[1] || 'file').toUpperCase(); }
function fileTile(b, f, onOpen) {
  const fc = fileClip(b, f);
  const inner = f.preview === 'image'
    ? h('img', { src: rawUrl(fc), alt: '', loading: 'lazy', onerror: e => e.target.replaceWith(h('span', { class: 'ext', text: extBadge(f.name) })) })
    : h('span', { class: 'ext ext-' + (f.preview || 'none'), text: extBadge(f.name) });
  return h('button', { class: 'tile', title: f.name, onclick: e => { e.stopPropagation(); onOpen(fc); } }, h('span', { class: 'tile-thumb' }, inner), h('span', { class: 'tile-name', text: f.name.split('/').pop() }));
}
const zipHref = c => c._zip ? rawUrl(c) + '?download' : `/api/clips/${c.id}/zip`;
function bundleCard(c) {
  const files = c.files || [];
  const count = c._count ?? files.length;
  const burn = burnText(c);
  const head = h('div', { class: 'clip-head' },
    c.pinned ? h('span', { class: 'pin-ic', html: I.pin, title: 'Pinned: kept until you unpin it' }) : null,
    h('span', { class: 'who', text: c.device }),
    c.target ? h('span', { class: 'to', text: '→ ' + c.target, title: 'Sent to this device only' }) : null,
    h('span', { text: '· ' + ago(c.created_at), 'data-ts': c.created_at }),
    burn ? h('span', { class: 'burn', text: '· ' + burn, 'data-exp': c.expires_at, title: 'Deleted automatically' }) : null);
  const MAX = 8;
  const shown = files.slice(0, count > MAX ? MAX - 1 : MAX);
  const grid = h('div', { class: 'tiles' }, shown.map(f => fileTile(c, f, fc => openViewer(fc, c))),
    count > shown.length ? h('button', { class: 'tile more', onclick: e => { e.stopPropagation(); openBundle(c); } }, h('span', { class: 'tile-thumb', text: '+' + (count - shown.length).toLocaleString() }), h('span', { class: 'tile-name', text: 'more' })) : null);
  const label = (c.filename || 'Files').replace(/\.zip$/i, '');
  const body = h('div', { class: 'clip-body', title: 'Open' },
    h('div', { class: 'clip-file' }, icon('folder'), h('div', {}, label, h('small', { text: `${count.toLocaleString()} file${count === 1 ? '' : 's'} · ${fmtSize(c.size)}${c._zip ? ' · zip, folders kept' : ''}` }))), grid);
  body.addEventListener('click', () => openBundle(c));
  const foot = h('div', { class: 'clip-foot' },
    h('span', { class: 'meta', text: `${count.toLocaleString()} files` }),
    h('button', { class: 'icon-btn sm', html: I.view, title: 'Show all files', 'aria-label': 'Show all files', onclick: () => openBundle(c) }),
    h('button', { class: 'icon-btn sm', html: I.pin, title: c.pinned ? 'Unpin' : 'Pin (keeps it until you unpin it)', 'aria-label': 'Pin', style: c.pinned ? 'color:var(--accent)' : '',
      onclick: () => api(`/api/clips/${c.id}`, { method: 'PATCH', body: { pinned: !c.pinned } }).catch(e => toast(e.message, { bad: true })) }),
    h('button', { class: 'icon-btn sm', html: I.trash, title: 'Delete', 'aria-label': 'Delete',
      onclick: () => api(`/api/clips/${c.id}`, { method: 'DELETE' }).catch(e => toast(e.message, { bad: true })) }),
    h('a', { class: 'copy-btn', html: I.down + ' Download all', href: zipHref(c), download: label + '.zip', title: 'Download every file as one .zip' }));
  return h('li', { class: 'clip card bundle' + (fresh.has(c.id) ? ' fresh' : ''), 'data-id': c.id }, head, body, foot);
}
async function openBundle(c) {
  const d = $('#viewer'), body = $('#vw-body');
  if (c._zip && !c._full) {
    body.className = 'vw-body'; body.replaceChildren(h('p', { class: 'vw-note', text: 'Reading the folder…' }));
    if (!d.open) d.showModal();
    try { c.files = (await api(`/api/clips/${c.id}/entries`)).entries; c._full = true; }
    catch (e) { body.replaceChildren(h('p', { class: 'vw-note', text: e.message })); return; }
  }
  const files = c.files || [];
  const label = (c.filename || 'Files').replace(/\.zip$/i, '');
  $('#vw-name').textContent = label;
  $('#vw-meta').textContent = `${files.length.toLocaleString()} files · ${fmtSize(c.size)} · from ${c.device} · ${ago(c.created_at)}`;
  $('#vw-acts').replaceChildren(h('a', { class: 'btn primary', html: I.down + ' Download all (.zip)', href: zipHref(c), download: label + '.zip' }));
  body.className = 'vw-body vw-bundle';
  const q = h('input', { type: 'search', placeholder: `Filter ${files.length} files`, 'aria-label': 'Filter files', class: 'vw-filter' });
  const grid = h('div', { class: 'tiles big' });
  const list = h('ul', { class: 'flist' });
  const paint = () => {
    const term = q.value.trim().toLowerCase();
    const sel = files.filter(f => !term || f.name.toLowerCase().includes(term));
    const imgs = sel.filter(f => f.preview === 'image');
    grid.replaceChildren(...imgs.slice(0, 60).map(f => fileTile(c, f, fc => openViewer(fc, c))));
    grid.hidden = !imgs.length;
    list.replaceChildren(...sel.slice(0, 2000).map(f => {
      const fc = fileClip(c, f);
      const dir = f.name.includes('/') ? f.name.slice(0, f.name.lastIndexOf('/') + 1) : '';
      return h('li', {},
        h('span', { class: 'ext ext-' + (f.preview || 'none'), text: extBadge(f.name) }),
        h('button', { class: 'fname', onclick: () => openViewer(fc, c) }, dir ? h('small', { text: dir }) : null, f.name.split('/').pop()),
        h('span', { class: 'fsize', text: fmtSize(f.size) }),
        f.preview !== 'none' ? h('button', { class: 'icon-btn sm', html: I.view, title: 'Preview', 'aria-label': 'Preview ' + f.name, onclick: () => openViewer(fc, c) }) : h('span', { class: 'icon-sp' }),
        h('a', { class: 'icon-btn sm', html: I.down, title: 'Download', 'aria-label': 'Download ' + f.name, href: rawUrl(fc) + '?download', download: f.name.split('/').pop() }));
    }));
  };
  q.addEventListener('input', paint);
  paint();
  if (files.length > 2000) list.after(h('p', { class: 'vw-note', text: `Showing the first 2,000 of ${files.length.toLocaleString()} files. Type in the filter to find others.` }));
  body.replaceChildren(files.length > 8 ? q : '', grid, list);
  if (!d.open) d.showModal();
}

// ---------- full-screen viewer ----------
async function openViewer(c, parent) {
  const d = $('#viewer'), body = $('#vw-body');
  const pv = c.kind === 'image' ? 'image' : (c.preview || 'none');
  $('#vw-name').textContent = c.filename || PREVIEW_LABEL[pv] || 'Clip';
  $('#vw-meta').textContent = `${parent ? parent.filename + ' · ' : ''}${PREVIEW_LABEL[pv] || 'File'} · ${fmtSize(c.size)} · from ${c.device} · ${ago(c.created_at)}`;
  const acts = [];
  if (pv === 'image') acts.push(h('button', { class: 'btn ghost', html: I.copy + ' Copy', onclick: e => copyImage(c, e.currentTarget) }));
  if (parent) acts.push(h('button', { class: 'btn ghost', html: I.back + ' All files', onclick: () => openBundle(parent) }));
  if (hasText(c) && TEXTISH.includes(pv)) acts.push(h('button', { class: 'btn ghost', html: I.copy + ' Copy text', onclick: async () => { if (await writeText(await fullText(c))) toast('Text copied'); } }));
  if (['pdf', 'image', 'video', 'audio'].includes(pv) && !(inApp && pv === 'pdf')) acts.push(h('a', { class: 'btn ghost', html: I.open + ' Open', href: rawUrl(c), target: '_blank', rel: 'noopener' }));
  acts.push(h('a', { class: 'btn primary', html: I.down + ' Download', href: rawUrl(c) + '?download', download: c.filename || '' }));
  $('#vw-acts').replaceChildren(...acts);
  body.className = 'vw-body vw-' + pv;
  if (pv === 'image') body.replaceChildren(h('img', { src: imgUrl(c), alt: c.filename || 'Image' }));
  else if (pv === 'pdf' && inApp) body.replaceChildren(h('div', { class: 'vw-audio' }, icon('file'), h('p', { class: 'vw-note', text: 'Tap Download to open this PDF in your PDF app.' })));
  else if (pv === 'pdf') body.replaceChildren(h('iframe', { src: rawUrl(c) + '#view=FitH', title: c.filename || 'PDF' }),
    h('p', { class: 'vw-note', text: 'If the PDF shows only its first page (iPad), press Open to read all pages.' }));
  else if (pv === 'video') body.replaceChildren(h('video', { src: rawUrl(c), controls: true, autoplay: true, playsinline: true }));
  else if (pv === 'audio') body.replaceChildren(h('div', { class: 'vw-audio' }, icon('file'), h('audio', { src: rawUrl(c), controls: true, autoplay: true })));
  else if (hasText(c)) {
    body.replaceChildren(h('p', { class: 'vw-note', text: 'Loading…' }));
    const text = await fullText(c);
    if (pv === 'table') body.replaceChildren(tableFrom(text, 200, 30));
    else body.replaceChildren(h('pre', { class: pv === 'text' ? '' : 'prose', text }));
    if (pv === 'doc' || pv === 'slides' || pv === 'table') body.append(h('p', { class: 'vw-note', text: 'Text preview. Formatting, images and charts are not shown; download the file to see it exactly.' }));
  } else body.replaceChildren(h('div', { class: 'vw-none' }, icon('file'), h('p', { text: 'No preview for this file type.' })));
  if (!d.open) d.showModal();
}

function renderClips() {
  const q = $('#clip-search').value.trim().toLowerCase();
  const list = clips
    .filter(c => clipFilter === 'all' || (clipFilter === 'pinned' ? c.pinned : clipFilter === 'file' ? (c.kind === 'file' || c.kind === 'bundle') : c.kind === clipFilter))
    .filter(c => !q || (c.text || '').toLowerCase().includes(q) || (c.filename || '').toLowerCase().includes(q) || c.device.toLowerCase().includes(q)
      || (c.files || []).some(f => f.name.toLowerCase().includes(q)))
    .sort((a, b) => (b.pinned - a.pinned) || (b.created_at - a.created_at));
  $('#clips').replaceChildren(...list.map(clipCard));
  $('#clips-empty').hidden = list.length > 0;
}

async function sendText(text, auto = false) {
  if (!text || !text.trim()) return auto ? null : toast('Nothing to send');
  const latest = clips.filter(c => !c.pinned).sort((a, b) => b.created_at - a.created_at)[0];
  if (latest && latest.kind === 'text' && latest.text === text) return auto ? null : toast('That is already the latest clip');
  const ttl = Number($('#ttl').value);
  const r = await api('/api/clips', { method: 'POST', body: { text, ttl } });
  if (r.ignored) return auto ? null : toast('Not sent: that is a password copied from the vault');
  toast(auto ? 'Copied text sent to your devices' : 'Sent to all devices');
}
const GB = 1024 * 1024 * 1024;
const MAX_FILE = 2 * GB, MAX_GROUP = 2 * GB;
const DIRECT_MAX = 16 * 1024 * 1024;   // bigger files go up in 8 MB pieces (each request stays short)
const CHUNK = 8 * 1024 * 1024;
// Uploads a big file in pieces; resumes from the server's count after a hiccup. Returns the upload id.
async function uploadInPieces(file, onBytes) {
  const { uid } = await api('/api/uploads', { method: 'POST', body: { size: file.size, name: file.name } });
  let offset = 0, tries = 0;
  while (offset < file.size) {
    const piece = file.slice(offset, Math.min(offset + CHUNK, file.size));
    try {
      const r = await fetch(`/api/uploads/${uid}`, { method: 'PUT', body: piece, headers: { 'X-Clipvault': '1', 'X-Offset': String(offset), 'Content-Type': 'application/octet-stream' } });
      const d = await r.json().catch(() => ({}));
      if (r.status === 409 && typeof d.received === 'number') { onBytes(d.received - offset); offset = d.received; continue; }
      if (!r.ok) throw Object.assign(new Error(d.error || 'Upload failed (' + r.status + ')'), { status: r.status });
      onBytes(d.received - offset); offset = d.received; tries = 0;
    } catch (e) {
      if (e.status && e.status !== 502 && e.status !== 503 && e.status !== 504) throw e;
      if (++tries > 5) throw new Error('Upload keeps failing; check the connection and try again');
      await new Promise(r => setTimeout(r, 1000 * tries));
    }
  }
  return uid;
}
const progress = {
  timer: 0,
  show(text, frac) { clearTimeout(progress.timer); $('#upload').hidden = false; $('#upload-text').textContent = text; $('#upload-bar').style.width = (Math.min(1, frac) * 100).toFixed(1) + '%'; },
  hide() { clearTimeout(progress.timer); progress.timer = setTimeout(() => { $('#upload').hidden = true; }, 600); },
};
async function sendBlob(blob, name, auto = false) {
  if (blob.size > MAX_FILE) return toast(`Files up to 2 GB (this one is ${fmtSize(blob.size)})`, { bad: true, ms: 4000 });
  const headers = { 'Content-Type': blob.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(name || blob.name || ''), 'X-TTL': $('#ttl').value };
  if (blob.size <= DIRECT_MAX) {
    const barUp = !$('#upload').hidden;
    if (barUp) progress.show(`Sending “${name || blob.name || 'file'}”…`, 1);
    try { await api('/api/clips', { method: 'POST', body: blob, headers }); }
    finally { if (barUp) progress.hide(); }
  }
  else {
    const label = name || blob.name || 'file';
    let sent = 0;
    progress.show(`Sending “${label}”: 0 of ${fmtSize(blob.size)}`, 0);
    try {
      const uid = await uploadInPieces(blob, n => { sent += n; progress.show(`Sending “${label}”: ${fmtSize(sent)} of ${fmtSize(blob.size)}`, sent / blob.size); });
      progress.show(`Finishing “${label}”…`, 1);
      await api('/api/clips', { method: 'POST', body: '', headers: { ...headers, 'X-Upload': uid } });
    } finally { progress.hide(); }
  }
  toast(auto ? 'Copied image sent to your devices' : 'Sent to all devices');
}
// ---------- packing a folder into one .zip in the browser ----------
// Files are stored (not recompressed) so packing is fast; the zip Blob just points at the original
// files, so nothing is copied in memory. Only the CRC needs one read through each file.
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
async function crc32File(file, onBytes) {
  let crc = 0xffffffff;
  for (let off = 0; off < file.size; off += 8 * 1024 * 1024) {
    const b = new Uint8Array(await file.slice(off, off + 8 * 1024 * 1024).arrayBuffer());
    for (let i = 0; i < b.length; i++) crc = CRC_TABLE[(crc ^ b[i]) & 255] ^ (crc >>> 8);
    onBytes(b.length);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
async function zipItems(items, onBytes) {
  const enc = new TextEncoder(), parts = [], central = [];
  let offset = 0;
  for (const it of items) {
    const name = enc.encode(it.path);
    const d = new Date(it.file.lastModified || Date.now());
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const crc = await crc32File(it.file, onBytes);
    const size = it.file.size;
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, size, true); lh.setUint32(22, size, true); lh.setUint16(26, name.length, true);
    parts.push(lh.buffer, name, it.file);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, size, true); ch.setUint32(24, size, true); ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(ch.buffer, name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((n, x) => n + x.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, items.length, true); end.setUint16(10, items.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}
async function sendZipped(items, title) {
  const total = items.reduce((n, it) => n + it.file.size, 0);
  if (items.length > 65000) return toast('Up to 65,000 files in one folder', { bad: true });
  if (total > MAX_GROUP - 64 * 1024 * 1024) return toast(`That folder is ${fmtSize(total)}. Up to 2 GB.`, { bad: true, ms: 4000 });
  let done = 0;
  progress.show(`Packing “${title}” (${items.length.toLocaleString()} files)…`, 0);
  let blob;
  try { blob = await zipItems(items, n => { done += n; progress.show(`Packing “${title}”: ${fmtSize(done)} of ${fmtSize(total)}`, total ? done / total : 1); }); }
  catch (e) { progress.hide(); throw e; }
  try { return await sendBlob(new File([blob], title.replace(/\.zip$/i, '') + '.zip', { type: 'application/zip', lastModified: Date.now() })); }
  finally { progress.hide(); }
}

// Several files go up as one clip; a folder (or more than 1000 files) goes up as one .zip that keeps
// the folder structure. items: [{ file, path }]
const JUNK = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|\._[^/]*|__MACOSX\/.*)$/i;
async function sendFiles(items, title) {
  items = items.filter(it => !JUNK.test(it.path || it.file.name));
  if (!items.length) return toast('No files to send');
  if (items.length === 1 && !title) return sendBlob(items[0].file);
  if (title || items.length > 1000) return sendZipped(items, title || `${items.length} files`);
  const big = items.find(it => it.file.size > MAX_FILE);
  if (big) return toast(`"${big.file.name}" is over 1 GB`, { bad: true, ms: 4000 });
  const total = items.reduce((n, it) => n + it.file.size, 0);
  if (total > MAX_GROUP) return toast(`That is ${fmtSize(total)}. Up to 2 GB in one group.`, { bad: true, ms: 4000 });
  if (items.length > 1000) return toast('Up to 1000 files in one go', { bad: true });
  const first = (items[0].path || items[0].file.name).split("/").pop();
  const name = title || `${first} + ${items.length - 1} more`;
  const box = $('#upload'), bar = $('#upload-bar'), txt = $('#upload-text');
  clearTimeout(progress.timer); box.hidden = false;
  let done = 0, bytes = 0;
  const paint = () => { txt.textContent = `Sending “${name}”: ${done} of ${items.length} files · ${fmtSize(bytes)} of ${fmtSize(total)}`; bar.style.width = (total ? bytes / total * 100 : done / items.length * 100).toFixed(1) + '%'; };
  paint();
  let id;
  try {
    ({ id } = await api('/api/clips/bundle', { method: 'POST', body: { title: name, count: items.length, total, ttl: Number($('#ttl').value) } }));
    let next = 0;
    const worker = async () => {
      while (next < items.length) {
        const it = items[next++];
        const headers = { 'Content-Type': it.file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(it.path || it.file.name) };
        if (it.file.size <= DIRECT_MAX) {
          await api(`/api/clips/${id}/files`, { method: 'PUT', body: it.file, headers });
          bytes += it.file.size;
        } else {
          const uid = await uploadInPieces(it.file, n => { bytes += n; paint(); });
          await api(`/api/clips/${id}/files`, { method: 'PUT', body: '', headers: { ...headers, 'X-Upload': uid } });
        }
        done++; paint();
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await api(`/api/clips/${id}/done`, { method: 'POST', body: {} });
    toast(`Sent ${items.length} files as one clip`);
  } catch (e) {
    toast(e.message, { bad: true, ms: 4000 });
    if (id) api(`/api/clips/${id}`, { method: 'DELETE' }).catch(() => {});
  } finally { progress.hide(); }
}
// Folder drops: walk the directory entries the browser hands us
async function itemsFromDrop(dt) {
  const entries = [...(dt.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!entries.some(e => e.isDirectory)) return { items: [...(dt.files || [])].map(file => ({ file, path: file.name })), title: null };
  const out = [];
  const walk = async (entry, prefix) => {
    if (entry.isFile) { const file = await new Promise((res, rej) => entry.file(res, rej)); out.push({ file, path: prefix + file.name }); return; }
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await walk(e, prefix + entry.name + '/');
    }
  };
  for (const e of entries) await walk(e, '');
  const dirs = entries.filter(e => e.isDirectory);
  return { items: out, title: entries.length === 1 ? dirs[0].name : `${dirs[0].name} and ${entries.length - 1} more` };
}

async function pasteFromDevice() {
  if (inApp) return window.ClipvaultApp.sendClipboard();
  if (inIOS) return window.__cvIOS.post({ type: 'sendClipboard' });
  try {
    if (navigator.clipboard && navigator.clipboard.read) {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const img = item.types.find(t => t.startsWith('image/'));
        if (img) { const b = await item.getType(img); return await sendBlob(new File([b], 'pasted.' + img.split('/')[1], { type: img })); }
        if (item.types.includes('text/plain')) return await sendText(await (await item.getType('text/plain')).text());
      }
      return toast('The clipboard is empty');
    }
    if (navigator.clipboard && navigator.clipboard.readText) return await sendText(await navigator.clipboard.readText());
    throw new Error('unsupported');
  } catch (e) {
    if (e.status) return toast(e.message, { bad: true });
    $('#compose-text').focus();
    toast('Clipboard access was blocked. Press Ctrl/⌘+V here instead.', { ms: 4000 });
  }
}

// Computers: suggest the background helper, since a closed page cannot sync.
function initHelperTip() {
  const ua = navigator.userAgent;
  const touchApple = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  if (inApp || /iPhone|iPad|Android/.test(ua) || touchApple || store.get('helperTipHidden', false)) return;
  const win = /Windows/.test(ua);
  const a = $('#helper-dl');
  a.href = win ? '/helper/clipvault-setup.cmd' : '/helper/clipvault-sync.sh';
  a.textContent = win ? 'Download for Windows' : 'Download for Mac / Linux';
  a.addEventListener('click', () => setTimeout(() => toast(win ? 'Now double-click clipvault-setup.cmd (if Windows warns: More info > Run anyway)' : 'Now run in Terminal: bash ~/Downloads/clipvault-sync.sh', { ms: 7000 }), 400));
  $('#helper-tip').hidden = false;
  $('#helper-x').addEventListener('click', () => { $('#helper-tip').hidden = true; store.set('helperTipHidden', true); toast('The helper is still in Settings'); });
}

function initClipboard() {
  $('#paste-btn').addEventListener('click', pasteFromDevice);
  const ta = $('#compose-text');
  const doSend = async () => {
    try { await sendText(ta.value); ta.value = ''; } catch (e) { toast(e.message, { bad: true }); }
  };
  $('#send-btn').addEventListener('click', doSend);
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doSend(); } });
  $('#file-input').addEventListener('change', async e => {
    const files = [...e.target.files]; e.target.value = '';
    try { await sendFiles(files.map(file => ({ file, path: file.name }))); } catch (err) { toast(err.message, { bad: true }); }
  });
  const fi = $('#folder-input');
  // iPhone/iPad Safari cannot pick folders; there, several files picked together still go as one clip
  if (inApp || !('webkitdirectory' in fi) || /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) $('#folder-btn').hidden = true;
  fi.addEventListener('change', async e => {
    const files = [...e.target.files]; e.target.value = '';
    if (!files.length) return;
    const title = (files[0].webkitRelativePath || '').split('/')[0] || 'Folder';
    try { await sendFiles(files.map(file => ({ file, path: file.webkitRelativePath || file.name })), title); } catch (err) { toast(err.message, { bad: true }); }
  });
  $('#clip-search').addEventListener('input', renderClips);
  $('#clip-filters').addEventListener('click', e => {
    const b = e.target.closest('.pill'); if (!b) return;
    clipFilter = b.dataset.f;
    $$('#clip-filters .pill').forEach(p => p.classList.toggle('on', p === b));
    renderClips();
  });
  $('#clear-btn').addEventListener('click', async () => {
    if (await ask('Clear history?', 'Deletes every clip that is not pinned, on all devices.', { ok: 'Clear', danger: true }))
      api('/api/clips', { method: 'DELETE' }).then(r => toast(`Deleted ${r.deleted} clips`)).catch(e => toast(e.message, { bad: true }));
  });

  // paste anywhere on the clipboard view sends straight away
  document.addEventListener('paste', async e => {
    if (currentView !== 'clip' || document.querySelector('dialog[open]')) return;
    const t = e.target;
    if (t.closest && t.closest('input, textarea, select, [contenteditable]')) return;
    const files = [...(e.clipboardData?.files || [])];
    const text = e.clipboardData?.getData('text/plain');
    e.preventDefault();
    try {
      if (files.length) await sendFiles(files.map(file => ({ file, path: file.name })));
      else if (text) await sendText(text);
    } catch (err) { toast(err.message, { bad: true }); }
  });

  // drag and drop
  const comp = $('#composer');
  let depth = 0;
  const view = $('#view-clip');
  view.addEventListener('dragenter', e => { if (e.dataTransfer?.types.includes('Files')) { depth++; comp.classList.add('drag'); } });
  view.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; comp.classList.remove('drag'); } });
  view.addEventListener('dragover', e => e.preventDefault());
  view.addEventListener('drop', async e => {
    e.preventDefault(); depth = 0; comp.classList.remove('drag');
    try {
      const { items, title } = await itemsFromDrop(e.dataTransfer);
      if (items.length) await sendFiles(items, title);
      else { const t = e.dataTransfer.getData('text/plain'); if (t) await sendText(t); }
    } catch (err) { toast(err.message, { bad: true }); }
  });

  setInterval(() => {
    $$('#clips [data-ts]').forEach(el => { el.textContent = '· ' + ago(+el.dataset.ts); });
    $$('#clips [data-exp]').forEach(el => { el.textContent = '· ' + burnText({ expires_at: +el.dataset.exp }); });
  }, 20000);
  $('#viewer').addEventListener('click', e => { if (e.target.id === 'viewer') $('#viewer').close(); });
  $('#vw-close').addEventListener('click', () => $('#viewer').close());
  $('#viewer').addEventListener('close', () => $('#vw-body').replaceChildren());
  initAutoDetect();
  initHelperTip();
}

function onClipEvent(c) {
  clips = clips.filter(x => x.id !== c.id);
  clips.push(c);
  if (c.device !== device) {
    fresh.add(c.id);
    setTimeout(() => { fresh.delete(c.id); const el = $(`#clips [data-id="${c.id}"]`); if (el) el.classList.remove('fresh'); }, 8000);
    if (document.hidden) { unread++; document.title = `(${unread}) Clipvault`; setBadge(unread); }
    if (inIOS) window.__cvIOS.post({ type: 'clipsChanged' });
    if (inIOS && settings.autocopy && (!c.target || c.target === device) && !c.truncated && !document.hidden) {
      if (c.kind === 'text') { lastLocal.text = c.text; saveLastLocal(); writeText(c.text); toast(`On your clipboard: text from ${c.device}`); }
      else if ((c.kind === 'image' || c.kind === 'file') && (c.size || 0) <= 25 * 1048576) { window.__cvIOS.post({ type: 'copyClip', id: c.id }); }
    }
    if (!inApp && !inDesktop && !inIOS && settings.autocopy && (!c.target || c.target === device) && c.kind === 'text' && !c.truncated && document.hasFocus() && clipPerm !== 'unsupported') {
      lastLocal.text = c.text; saveLastLocal();
      navigator.clipboard.writeText(c.text).then(() => toast(`On your clipboard: text from ${c.device}`)).catch(() => {});
    }
  }
  renderClips();
}

// ---------------------------------------------------------------- automatic clipboard detection
// Chrome/Edge: once allowed, the page reads the clipboard every second while it is in front and
// sends anything new. Safari/Firefox do not allow this, so there the banner explains the one-tap way.
let clipPerm = 'unknown';
// Inside the Android app: the app reads/writes the clipboard natively (window.ClipvaultApp bridge)
const inApp = /ClipvaultApp\//.test(navigator.userAgent) && !!window.ClipvaultApp;
// Inside the Windows app (tray panel): the app syncs the clipboard natively, the page only shows and copies
const inDesktop = /ClipvaultDesktop\//.test(navigator.userAgent) && !!(window.chrome && window.chrome.webview);
// Inside the iPad app (WKWebView): window.__cvIOS = { device, version, bio, bioOn, autoSend, post(msg) }
const inIOS = /ClipvaultiOS\//.test(navigator.userAgent) && !!window.__cvIOS;
if (inDesktop) document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !document.querySelector('dialog[open]')) window.chrome.webview.postMessage({ type: 'hide' });
});
const isApple = /iPad|iPhone|Macintosh/.test(navigator.userAgent) && /Safari/.test(navigator.userAgent) && !/Chrome|Chromium|Edg/.test(navigator.userAgent);
async function initAutoDetect() {
  try {
    const st = await navigator.permissions.query({ name: 'clipboard-read' });
    clipPerm = st.state;
    st.addEventListener('change', () => { clipPerm = st.state; renderAutoBanner(); pollClipboard(); });
  } catch { clipPerm = 'unsupported'; }
  if (!navigator.clipboard || !navigator.clipboard.read) clipPerm = 'unsupported';
  renderAutoBanner();
  setInterval(pollClipboard, 1000);
  window.addEventListener('focus', () => setTimeout(pollClipboard, 150));
}
function renderAutoBanner() {
  const b = $('#auto-banner');
  b.hidden = false;
  b.className = 'auto';
  if (inApp) {
    b.classList.add('on');
    b.replaceChildren(h('i'), h('span', {}, h('b', { text: 'Android app. ' }), 'Clips from your other devices land on this phone by themselves. To send, tap below, the button in the Clipvault notification, or the Quick Settings tile.'),
      h('button', { class: 'btn ghost', text: 'Send clipboard now', onclick: () => window.ClipvaultApp.sendClipboard() }));
    return;
  }
  if (inIOS) {
    b.classList.add('on');
    b.replaceChildren(h('i'), h('span', {}, h('b', { text: 'iPad app. ' }), 'What you copy is sent when you open Clipvault, and clips from your other devices are copied while it is open. For no paste prompts: Settings › Clipvault › Paste from Other Apps › Allow.'),
      h('button', { class: 'btn ghost', text: 'Send clipboard now', onclick: () => window.__cvIOS.post({ type: 'sendClipboard' }) }),
      h('button', { class: 'btn ghost', text: 'iPad settings', onclick: () => window.__cvIOS.post({ type: 'openSettings' }) }));
    return;
  }
  if (inDesktop) {
    b.classList.add('on');
    b.replaceChildren(h('i'), h('span', {}, h('b', { text: 'Windows app. ' }), 'Everything you copy on this laptop is sent by itself, and clips from your other devices land on its clipboard, even with this panel closed.'));
    return;
  }
  if (!settings.autodetect) {
    b.replaceChildren(h('span', { text: 'Automatic sending is off (Settings).' }));
  } else if (clipPerm === 'granted') {
    b.classList.add('on');
    b.replaceChildren(h('i'), h('span', {}, h('b', { text: 'Auto-sync on. ' }), 'Anything you copy on this device is sent to your other devices while this page is open.'));
  } else if (clipPerm === 'prompt') {
    b.replaceChildren(h('button', { class: 'btn ghost', text: 'Turn on automatic sync', onclick: async () => {
      try { await navigator.clipboard.readText(); clipPerm = 'granted'; renderAutoBanner(); pollClipboard(); }
      catch { toast('The browser did not allow clipboard access', { bad: true }); }
    } }), h('span', { text: 'Then everything you copy here is sent by itself.' }));
  } else if (clipPerm === 'denied') {
    b.replaceChildren(h('span', { text: 'Clipboard access is blocked for this site. Allow it with the lock icon next to the address (Clipboard → Allow), then reload.' }));
  } else {
    b.replaceChildren(h('span', { text: isApple
      ? 'Safari only lets websites read the clipboard when you tap, so tap the button above after copying. On iPad, the Shortcut in Settings can send it from anywhere.'
      : 'This browser cannot read the clipboard by itself. Use Chrome or Edge, or the laptop helper in Settings.' }));
  }
}
let polling = false;
function vaultSecrets() {
  const out = new Set();
  for (const e of vault.entries.values()) for (const f of e.fields || []) if (SECRET_TYPES.has(f.type) && f.value) out.add(f.value);
  return out;
}
async function hashBlob(b) {
  return b64.enc(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()));
}
async function pollClipboard() {
  if (inApp || inDesktop) return;  // the app's own service handles the clipboard
  if (!settings.autodetect || clipPerm !== 'granted' || document.hidden || !document.hasFocus() || polling) return;
  Object.assign(lastLocal, store.get('lastLocal', {}));  // another tab may have copied something
  if (document.querySelector('dialog[open]')) return;
  polling = true;
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const img = item.types.find(t => t.startsWith('image/'));
      if (img) {
        const blob = await item.getType(img);
        const hsh = await hashBlob(blob);
        if (hsh !== lastLocal.img) {
          const first = lastLocal.img === null && lastLocal.text === null;
          const skip = lastLocal.imgSkip;
          lastLocal.img = hsh; lastLocal.imgSkip = false; lastLocal.text = null; saveLastLocal();
          if (!first && !skip) await sendBlob(new File([blob], 'clipboard.' + img.split('/')[1], { type: img }), null, true);
        }
        return;
      }
      if (item.types.includes('text/plain')) {
        const text = await (await item.getType('text/plain')).text();
        if (text !== lastLocal.text) {
          const first = lastLocal.text === null && lastLocal.img === null;
          lastLocal.text = text; lastLocal.img = null; saveLastLocal();
          if (!first && text.trim() && text.length <= 2e6 && !vaultSecrets().has(text) && !clips.some(c => c.kind === 'text' && c.text === text))
            await sendText(text, true);
        }
        return;
      }
    }
    // empty clipboard: remember that as the starting point, so the next copy counts as new
    if (lastLocal.text === null && lastLocal.img === null) { lastLocal.text = ''; saveLastLocal(); }
  } catch { /* clipboard busy, empty or not allowed right now */ }
  finally { polling = false; }
}

// ---------------------------------------------------------------- live events
let es;
// After a deploy the server restarts, the live link reconnects and its hello carries the new version:
// reload so an installed app (PWA) never keeps showing an old UI. Waits while a dialog or text field is in use.
let appVer = null, reloadPending = false, reconnectTimer = null, reconnectWait = 2000;
window.addEventListener('online', () => { if (!es || es.readyState === 2) connect(); });
// The Windows app calls this when its panel opens: make sure the list is live and current.
window.__cvPanelShown = () => {
  if (!es || es.readyState === 2) connect(); else loadClips();
  // each time the Windows panel opens on a locked vault, Windows Hello asks again
  bioAutoTried = false;
  if (currentView === 'vault' && !vault.key && vault.meta) showVaultGate();
};
function noteServerVersion(data) {
  let ver = null;
  try { ver = JSON.parse(data).ver; } catch {}
  if (!ver) return;
  if (!appVer) { appVer = ver; return; }
  if (ver !== appVer) { reloadPending = true; maybeReload(); }
}
function maybeReload() {
  if (!reloadPending) return;
  const busy = document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  if (document.hidden || !busy) location.reload();
}
setInterval(maybeReload, 20000);
function connect() {
  if (es) es.close();
  es = new EventSource('/api/events?device=' + encodeURIComponent(device));
  const live = $('#live');
  es.addEventListener('hello', e => { reconnectWait = 2000; noteServerVersion(e.data); live.classList.add('on'); $('#live-text').textContent = 'Live'; live.title = 'Connected'; loadClips(); if (vault.key) refreshVault(); else if (!vault.known) loadVaultMeta(); });
  es.addEventListener('error', () => {
    live.classList.remove('on'); $('#live-text').textContent = 'Reconnecting'; live.title = 'Reconnecting';
    // A failed response (e.g. 503 while the server restarts after an update) closes an EventSource for
    // good; reopen it ourselves, or a page that stays on screen (the Windows panel) keeps showing old clips.
    if (es.readyState === 2) { clearTimeout(reconnectTimer); reconnectTimer = setTimeout(connect, reconnectWait); reconnectWait = Math.min(reconnectWait * 2, 30000); }
  });
  es.addEventListener('presence', e => renderDevices(JSON.parse(e.data)));
  es.addEventListener('clip', e => onClipEvent(JSON.parse(e.data)));
  es.addEventListener('clip-updated', e => onClipEvent(JSON.parse(e.data)));
  es.addEventListener('clip-deleted', e => { const { id } = JSON.parse(e.data); clips = clips.filter(c => c.id !== id); renderClips(); });
  es.addEventListener('vault', e => onVaultEvent(JSON.parse(e.data)));
  es.addEventListener('broker', e => onBrokerEvent(JSON.parse(e.data)));
  es.addEventListener('secret', e => onSecretEvent(JSON.parse(e.data)));
}
// A password copied on another device (its vault or a password manager). The Android and Windows apps put it
// on the clipboard themselves; a browser (iPad) may only write the clipboard on a tap, so it offers a button.
function onSecretEvent(s) {
  if (inIOS && s && s.text && s.from !== device) {
    const clear = Number(s.clear) || settings.clear || 60;
    suppressSecret(s.text).catch(() => {});
    window.__cvIOS.post({ type: 'copySecret', text: s.text, seconds: clear });
    return toast(`Password from ${s.from} copied. Clears in ${clear}s`);
  }
  if (inApp || inDesktop || !s || !s.text || s.from === device) return;
  toast(`Password from ${s.from}`, { action: 'Copy', ms: 30000, onAction: async () => {
    await suppressSecret(s.text);
    if (!(await writeText(s.text))) return toast('Could not copy on this browser', { bad: true });
    const clear = Number(s.clear) || settings.clear;
    const token = ++lastSecretCopy;
    toast(clear > 0 ? `Copied. Clears in ${clear}s` : 'Copied');
    if (clear > 0) setTimeout(async () => {
      if (token !== lastSecretCopy) return;
      try { if ((await navigator.clipboard.readText()) !== s.text) return; } catch { if (!document.hasFocus()) return; }
      writeText('').catch(() => {});
    }, clear * 1000);
  } });
}
document.addEventListener('visibilitychange', () => {
  maybeReload();
  if (!document.hidden) setBadge(0);
  // Home Screen app on a touch device: leaving it locks the vault, like the Android app
  if (document.hidden && !inApp && isStandalone() && isTouch && settings.lockOnLeave !== false && vault.key) lockVault();
  if (!document.hidden) { unread = 0; document.title = 'Clipvault'; checkAutolock(); if (es && es.readyState === 2) connect(); }
});

// ================================================================= VAULT
const b64 = {
  enc: buf => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); },
  dec: str => Uint8Array.from(atob(str), c => c.charCodeAt(0)),
};
const ITERATIONS = 600000;
const CHECK = 'clipvault-check-v1';
const te = new TextEncoder(), td = new TextDecoder();

// PBKDF2 -> 256 raw bits -> AES-GCM key. Same bytes deriveKey(AES-GCM 256) produced before, so existing
// vaults open unchanged; the raw bits are only kept long enough to hand them to the phone's secure storage.
async function deriveRaw(password, saltB64, iterations) {
  const base = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', salt: b64.dec(saltB64), iterations, hash: 'SHA-256' }, base, 256);
}
const keyFromRaw = raw => crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
async function deriveKey(password, saltB64, iterations) { return keyFromRaw(await deriveRaw(password, saltB64, iterations)); }
async function checkKey(key, meta) {
  try { return (await open_(key, meta.check_iv, meta.check_ct)) === CHECK; } catch { return false; }
}
async function seal(key, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(typeof value === 'string' ? value : JSON.stringify(value)));
  return { iv: b64.enc(iv), ct: b64.enc(ct) };
}
async function open_(key, iv, ct) {
  return td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64.dec(iv) }, key, b64.dec(ct)));
}
async function unlockWith(password, meta) {
  const key = await deriveKey(password, meta.salt, meta.iterations);
  return (await checkKey(key, meta)) ? key : null;
}

// ---------- fingerprint / screen-lock unlock (Android app) and Windows Hello (Windows app) ----------
// The Windows app keeps window.__cvDesk = { bio: 'ready'|'none', bioOn } current and answers through __cvBio.
const bioCalls = {};
window.__cvBio = (id, ok, data) => { const f = bioCalls[id]; delete bioCalls[id]; if (f) f(ok, data); };
function bioCall(method, ...args) {
  return new Promise((resolve, reject) => {
    const id = Math.random().toString(36).slice(2);
    bioCalls[id] = (ok, data) => ok ? resolve(data) : reject(new Error(data || 'failed'));
    if (inDesktop) window.chrome.webview.postMessage({ type: 'bio', method, args, id });
    else if (inIOS) window.__cvIOS.post({ type: 'bio', method, args, id });
    else window.ClipvaultApp[method](...args, id);
  });
}
const deskBio = () => inDesktop && window.__cvDesk ? window.__cvDesk : inIOS ? window.__cvIOS : null;
const bioName = inDesktop ? 'Windows Hello' : inIOS ? 'Face ID' : 'fingerprint';
function bioDisable() {
  if (inIOS) { window.__cvIOS.bioOn = false; window.__cvIOS.post({ type: 'bio', method: 'bioDisable', args: [], id: '' }); }
  else if (deskBio()) { window.__cvDesk.bioOn = false; window.chrome.webview.postMessage({ type: 'bio', method: 'bioDisable', args: [], id: '' }); }
  else if (inApp) window.ClipvaultApp.bioDisable();
}
// Android app 1.0.7+: status of automatic sending (ClipWatcher in the app)
function renderAutoSend() {
  const ok = inApp && typeof window.ClipvaultApp.autoSendStatus === 'function';
  $('#auto-app').hidden = !ok;
  if (!ok) return;
  let st = { code: 'setup', text: '' };
  try { st = JSON.parse(window.ClipvaultApp.autoSendStatus()); } catch {}
  const el = $('#auto-status');
  el.textContent = 'Status: ' + st.text;
  el.dataset.code = st.code;
  $('#auto-restart').hidden = st.code === 'setup';
  $('#auto-overlay').hidden = st.code !== 'overlay';
  const sens = typeof window.ClipvaultApp.sendSensitive === 'function';
  $('#auto-sens-row').hidden = !sens || st.code === 'setup';
  if (sens) $('#auto-sens').checked = window.ClipvaultApp.sendSensitive();
}
const bioReady = () => deskBio() ? deskBio().bio === 'ready' : inApp && typeof window.ClipvaultApp.bioStatus === 'function' && window.ClipvaultApp.bioStatus() === 'ready';
const bioOn = () => deskBio() ? !!deskBio().bioOn : inApp && typeof window.ClipvaultApp.bioEnabled === 'function' && window.ClipvaultApp.bioEnabled();
async function bioEnroll(raw) {
  await bioCall('bioEnroll', b64.enc(raw));
  if (deskBio()) deskBio().bioOn = true;
  toast(inDesktop ? 'Windows Hello unlock is on' : inIOS ? 'Face ID unlock is on' : 'Fingerprint / screen lock unlock is on');
}
let bioBusy = false, bioAutoTried = false;
async function bioUnlock() {
  if (bioBusy || !bioOn() || vault.key) return;
  bioBusy = true;
  try {
    vault.meta = (await api('/api/vault')).meta;
    const key = await keyFromRaw(b64.dec(await bioCall('bioUnlock')));
    if (!(await checkKey(key, vault.meta))) {
      bioDisable();
      showVaultGate();
      return toast(`The master password was changed. Unlock with the new one, then turn ${bioName} unlock on again.`, { ms: 5000 });
    }
    vault.key = key; vault.lastActive = Date.now();
    await refreshVault();
  } catch (e) {
    if (e.message === 'invalidated') { if (deskBio()) deskBio().bioOn = false; showVaultGate(); toast((inDesktop ? 'Windows Hello was reset on this PC.' : inIOS ? 'Face ID was reset on this iPad.' : 'Fingerprints changed on this phone.') + ' Unlock with the master password and turn it on again.', { ms: 5000 }); }
    else if (e.message !== 'cancelled') toast('Could not unlock: ' + e.message, { bad: true });
  } finally { bioBusy = false; }
}
// The app calls this when it goes to the background (Home, another app, screen off).
window.__cvAppHidden = () => {
  bioAutoTried = false;
  if (settings.lockOnLeave !== false && vault.key) lockVault();
};
// ---------- Face ID / Touch ID / Windows Hello unlock (a passkey with the PRF extension) ----------
// The passkey stays in the device's secure hardware (iCloud Keychain on iPad). After Face ID it gives a
// secret that only it can produce (PRF); that secret wraps the vault key, which is kept encrypted in this
// browser only. The server never sees any of it. Needs iPadOS 18 / a current Chrome, Edge or Safari.
const PK_KEY = 'pkUnlock';
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isTouch = matchMedia('(hover: none)').matches || navigator.maxTouchPoints > 1;
const pkName = isIOS || /Macintosh/.test(navigator.userAgent) ? 'Face ID / Touch ID' : /Windows/.test(navigator.userAgent) ? 'Windows Hello' : 'this device\'s lock';
const pkSaved = () => store.get(PK_KEY, null);
const pkOn = () => !inApp && !inDesktop && !inIOS && !!pkSaved();
let pkAvail = null, pkBusy = false;
async function pkAvailable() {
  if (pkAvail === null) {
    try { pkAvail = !inApp && !inDesktop && !inIOS && !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); }
    catch { pkAvail = false; }
  }
  return pkAvail;
}
async function pkWrapKey(prf) {
  const base = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: te.encode('clipvault-passkey-unlock'), info: te.encode('vault-key') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function pkGetPrf(credId, salt) {
  const a = await navigator.credentials.get({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: location.hostname, userVerification: 'required', timeout: 60000,
    allowCredentials: [{ type: 'public-key', id: b64.dec(credId) }], extensions: { prf: { eval: { first: b64.dec(salt) } } } } });
  const r = a.getClientExtensionResults().prf;
  if (!r || !r.results || !r.results.first) throw new Error('unsupported');
  return r.results.first;
}
async function pkEnroll(raw) {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const cred = await navigator.credentials.create({ publicKey: {
    rp: { id: location.hostname, name: 'Clipvault' },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Clipvault vault', displayName: `Clipvault vault (${device})` },
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'preferred', userVerification: 'required' },
    timeout: 60000, extensions: { prf: { eval: { first: salt } } } } });
  const ext = cred.getClientExtensionResults().prf;
  if (!ext || ext.enabled === false) throw new Error('unsupported');
  const credId = b64.enc(cred.rawId), saltB64 = b64.enc(salt);
  // some devices only give the secret on sign-in, not on creation: then ask once more
  const prf = (ext.results && ext.results.first) || await pkGetPrf(credId, saltB64);
  const sealed = await seal(await pkWrapKey(prf), b64.enc(raw));
  store.set(PK_KEY, { cred: credId, salt: saltB64, iv: sealed.iv, ct: sealed.ct });
  toast(`${pkName} unlock is on`);
}
const pkCancelled = e => e && (e.name === 'NotAllowedError' || e.name === 'AbortError');
const pkError = e => e.message === 'unsupported' ? `This device cannot do ${pkName} unlock (on iPad it needs iPadOS 18 or later).` : e.message;
async function pkUnlock() {
  const s = pkSaved();
  if (!s || pkBusy || vault.key) return;
  pkBusy = true;
  try {
    vault.meta = (await api('/api/vault')).meta;
    const prf = await pkGetPrf(s.cred, s.salt);
    const key = await keyFromRaw(b64.dec(await open_(await pkWrapKey(prf), s.iv, s.ct)));
    if (!(await checkKey(key, vault.meta))) {
      store.set(PK_KEY, null); showVaultGate();
      return toast(`The master password was changed. Unlock with it, then turn ${pkName} unlock on again in Settings.`, { ms: 5000 });
    }
    vault.key = key; vault.lastActive = Date.now();
    await refreshVault();
  } catch (e) { if (!pkCancelled(e)) toast('Could not unlock: ' + pkError(e), { bad: true }); }
  finally { pkBusy = false; }
}

// ---------- notifications while Clipvault is closed (Web Push) ----------
const pushSupported = () => !inApp && !inDesktop && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64uDec = s => b64.dec(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4));
async function pushSub() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function pushSave(sub) {
  await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), device, previews: settings.pushPreviews !== false } });
}
async function pushEnable() {
  if (isIOS && !isStandalone()) throw new Error('On iPad and iPhone, first add Clipvault to the Home Screen (Share button → Add to Home Screen), open it from there, then turn this on.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked for Clipvault. Allow them in the device settings (iPad: Settings → Notifications → Clipvault).' : 'Notifications were not allowed.');
  const reg = await navigator.serviceWorker.ready;
  const { key } = await api('/api/push/key');
  const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uDec(key) });
  await pushSave(sub);
}
async function pushDisable() {
  const sub = await pushSub();
  if (!sub) return;
  await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe();
}
async function renderPush() {
  const ok = pushSupported();
  let sub = null;
  if (ok) sub = await pushSub().catch(() => null);
  const on = !!sub && Notification.permission === 'granted';
  $('#push-status').textContent = inApp ? 'The Android app shows its own notifications.' :
    inIOS ? 'The iPad app cannot show notifications (free signing has no push). Keep the Clipvault Home Screen web app for notifications.' :
    inDesktop ? 'The Windows app shows its own notifications.' :
    !ok ? (isIOS ? 'Add Clipvault to the Home Screen (Share button → Add to Home Screen) and open it from there to get notifications.' : 'This browser cannot show notifications while Clipvault is closed.') :
    on ? 'On for this device: new clips from your other devices and AI access requests show up even when Clipvault is closed.' :
    isIOS && !isStandalone() ? 'Open Clipvault from the Home Screen icon to turn notifications on (Share button → Add to Home Screen first).' :
    Notification.permission === 'denied' ? 'Blocked for Clipvault in the device or browser settings.' : 'Off for this device.';
  $('#push-on').hidden = !ok || on;
  $('#push-off').hidden = $('#push-test').hidden = $('#push-prev-row').hidden = !on;
  $('#push-prev').checked = settings.pushPreviews !== false;
}
const setBadge = n => { try { if (n > 0) navigator.setAppBadge && navigator.setAppBadge(n).catch(() => {}); else navigator.clearAppBadge && navigator.clearAppBadge().catch(() => {}); } catch {} };

// A notification was tapped (or the app opened with #clip=ID): one big "Tap to copy" button, because
// browsers only allow copying right after a tap inside the page, never from the notification itself.
function highlightClip(id) {
  const el = $(`#clips [data-id="${id}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.add('fresh', 'target');
  setTimeout(() => el.classList.remove('target'), 4000);
}
function openTarget(hash) {
  if (!hash) return;
  if (hash === '#vault') return showView('vault');
  const m = /^#clip=([\w-]{6,20})$/.exec(hash);
  if (!m) return;
  showView('clip');
  let tries = 0;
  const go = async () => {
    const c = clips.find(x => x.id === m[1]);
    if (!c) { if (++tries < 15) setTimeout(go, 300); else toast('That clip is no longer there'); return; }
    highlightClip(c.id);
    await showTapCopy(c);
  };
  go();
}
async function showTapCopy(c) {
  const d = $('#tapcopy');
  const pv = c.kind === 'text' ? 'text' : c.kind === 'image' ? 'image' : 'file';
  $('#tc-from').textContent = `From ${c.device} · ${ago(c.created_at)}`;
  const body = $('#tc-body'), btn = $('#tc-copy'), dl = $('#tc-dl');
  dl.hidden = pv !== 'file';
  btn.hidden = pv === 'file';
  btn.disabled = false;
  let text = '';
  if (pv === 'text') {
    btn.disabled = true;
    try { text = await fullText(c); } catch { text = c.text || ''; }   // fetched first, so the tap can copy at once
    body.replaceChildren(h('pre', { class: 'tc-text', text: text.length > 1500 ? text.slice(0, 1500) + '…' : text }));
    btn.disabled = false;
  } else if (pv === 'image') {
    body.replaceChildren(h('img', { class: 'tc-img', src: imgUrl(c), alt: c.filename || 'Image' }));
  } else {
    body.replaceChildren(fileHead(c));
    dl.href = rawUrl(c) + '?download'; dl.setAttribute('download', c.filename || '');
  }
  btn.onclick = async () => {
    if (pv === 'image') { await copyImage(c); d.close(); toast('Image copied'); return; }
    if (await writeText(text)) { d.close(); toast('Copied. Paste it anywhere.'); }
    else toast('Could not copy. Use the Copy button on the clip.', { bad: true });
  };
  $('#tc-show').onclick = () => { d.close(); highlightClip(c.id); };
  if (!d.open) d.showModal();
  btn.focus();
}

// ---------- keyboard shortcuts (iPad keyboard, laptop) ----------
function showShortcuts() {
  const d = $('#shortcuts');
  if (!d.open) d.showModal();
}

async function newKeyMaterial(password) {
  const salt = b64.enc(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveKey(password, salt, ITERATIONS);
  const chk = await seal(key, CHECK);
  return { key, meta: { salt, iterations: ITERATIONS, check_iv: chk.iv, check_ct: chk.ct } };
}
const newEntryId = () => b64.enc(crypto.getRandomValues(new Uint8Array(12))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

const CATS = {
  login:  { name: 'Logins', one: 'Login', color: 230, ic: '<svg viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="m11 12 9-9m-3 3 3 3m-6 0 2 2"/></svg>',
            fields: [['Username / email', 'text'], ['Password', 'secret'], ['Website', 'url'], ['2FA secret (TOTP)', 'totp']] },
  card:   { name: 'Cards', one: 'Card', color: 25, ic: '<svg viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M2 10h20M6 15h4"/></svg>',
            fields: [['Cardholder', 'text'], ['Card number', 'secret'], ['Expiry (MM/YY)', 'text'], ['CVV', 'secret'], ['PIN', 'secret']] },
  wifi:   { name: 'Wi‑Fi', one: 'Wi‑Fi', color: 190, ic: '<svg viewBox="0 0 24 24"><path d="M2 8.8a15 15 0 0 1 20 0M5 12.6a10 10 0 0 1 14 0M8.5 16.4a5 5 0 0 1 7 0"/><circle cx="12" cy="20" r="1" fill="currentColor"/></svg>',
            fields: [['Network name', 'text'], ['Password', 'secret'], ['Security', 'text']] },
  server: { name: 'Servers', one: 'Server', color: 150, ic: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',
            fields: [['Host / IP', 'text'], ['Port', 'text'], ['Username', 'text'], ['Password', 'secret'], ['Private key', 'multisecret']] },
  api:    { name: 'API keys', one: 'API key', color: 280, ic: '<svg viewBox="0 0 24 24"><path d="m8 9-4 3 4 3M16 9l4 3-4 3M13.5 6l-3 12"/></svg>',
            fields: [['Service', 'text'], ['API key', 'secret'], ['Secret', 'secret'], ['Console URL', 'url']] },
  note:   { name: 'Secure notes', one: 'Note', color: 50, ic: '<svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6z"/><path d="M9 12h7M9 16h5"/></svg>', fields: [] },
};
const SECRET_TYPES = new Set(['secret', 'multisecret', 'totp']);
const TYPE_NAMES = { text: 'Text', secret: 'Hidden', url: 'Link', totp: '2FA', multi: 'Long text', multisecret: 'Hidden long text' };

// known: the server has answered whether a vault exists. Until then never offer to create one.
const vault = { meta: null, known: false, key: null, entries: new Map(), sel: null, cat: 'all', tag: null, lastActive: Date.now() };

async function refreshVault() {
  const d = await api('/api/vault');
  vault.meta = d.meta; vault.known = true;
  if (!d.meta) { vault.key = null; return showVaultGate(); }
  if (!vault.key) return showVaultGate();
  const next = new Map();
  for (const e of d.entries) {
    try { const obj = JSON.parse(await open_(vault.key, e.iv, e.ct)); obj.id = e.id; next.set(e.id, obj); }
    catch { /* entry written with another key: ignore */ }
  }
  vault.entries = next;
  renderVault();
  if (!vault.brokerChecked) { vault.brokerChecked = true; brokerOnUnlock(); }
}
async function loadVaultMeta() {
  try { vault.meta = (await api('/api/vault')).meta; vault.known = true; } catch {}
  showVaultGate();
}
function showVaultGate() {
  $('#vault-offline').hidden = vault.known || !!vault.key;
  $('#vault-setup').hidden = !vault.known || !!vault.meta;
  $('#vault-locked').hidden = !vault.meta || !!vault.key;
  $('#vault-open').hidden = !vault.key;
  const bio = !!vault.meta && !vault.key && bioOn();
  $('#bio-btn').hidden = !bio;
  $('#bio-btn-label').textContent = inDesktop ? 'Unlock with Windows Hello' : 'Unlock with fingerprint / screen lock';
  $('#pk-btn').hidden = !(vault.meta && !vault.key && pkOn());
  $('#pk-btn-label').textContent = `Unlock with ${pkName}`;
  if (bio && currentView === 'vault' && !bioAutoTried) { bioAutoTried = true; setTimeout(bioUnlock, 250); return; }
  if (!vault.key && vault.known && currentView === 'vault' && !bio) setTimeout(() => (vault.meta ? $('#unlock-pw') : $('#setup-pw')).focus(), 50);
}
function lockVault(reason) {
  if (!vault.key) return;
  vault.key = null; vault.entries = new Map(); vault.sel = null; vault.brokerChecked = false; broker.signer = null;
  if ($('#ai-approve').open) $('#ai-approve').close();
  if ($('#ai-dialog').open) $('#ai-dialog').close();
  $('#entries').replaceChildren(); $('#detail').replaceChildren();
  clearInterval(totpTimer);
  showVaultGate();
  if (reason) toast(reason);
}
function checkAutolock() {
  if (vault.key && Date.now() - vault.lastActive > settings.autolock * 60000) lockVault('Vault locked after inactivity');
}
setInterval(checkAutolock, 5000);
['pointerdown', 'keydown', 'scroll'].forEach(ev => document.addEventListener(ev, () => { vault.lastActive = Date.now(); }, { passive: true, capture: true }));

async function onVaultEvent(ev) {
  if (!vault.key) { if (ev.reason === 'setup') await loadVaultMeta(); return; }
  const prevCheck = vault.meta && vault.meta.check_ct;
  const d = await api('/api/vault');
  if (!d.meta || d.meta.check_ct !== prevCheck) return lockVault('The master password was changed. Unlock again.');
  refreshVault();
}

function strength(pw) {
  if (!pw) return { score: 0, label: '' };
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26; if (/[A-Z]/.test(pw)) pool += 26; if (/\d/.test(pw)) pool += 10; if (/[^\w]/.test(pw)) pool += 32;
  let bits = pw.length * Math.log2(Math.max(pool, 2));
  if (/^(.)\1+$/.test(pw) || /^(password|123456|qwerty)/i.test(pw)) bits = 10;
  const words = pw.trim().split(/[\s\-_.]+/).filter(w => w.length >= 3);
  if (words.length >= 4) bits = Math.max(bits, words.length * 11);
  if (bits < 45) return { score: 1, label: 'Weak', color: 'var(--bad)' };
  if (bits < 70) return { score: 2, label: 'OK', color: '#ca8a04' };
  if (bits < 100) return { score: 3, label: 'Strong', color: 'var(--good)' };
  return { score: 4, label: 'Very strong', color: 'var(--good)' };
}

// ---------- TOTP (RFC 6238) ----------
function parseTotp(v) {
  v = (v || '').trim();
  let secret = v, digits = 6, period = 30, algo = 'SHA-1';
  if (/^otpauth:/i.test(v)) {
    try {
      const u = new URL(v);
      secret = u.searchParams.get('secret') || '';
      digits = Number(u.searchParams.get('digits')) || 6;
      period = Number(u.searchParams.get('period')) || 30;
      algo = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' }[(u.searchParams.get('algorithm') || 'SHA1').toUpperCase()] || 'SHA-1';
    } catch { return null; }
  }
  secret = secret.replace(/[\s-]/g, '').toUpperCase().replace(/=+$/, '');
  if (!/^[A-Z2-7]+$/.test(secret)) return null;
  return { secret, digits, period, algo };
}
function base32(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0, val = 0; const out = [];
  for (const c of s) { val = (val << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return new Uint8Array(out);
}
const totpKeys = new Map();
async function totpCode(cfg) {
  const id = cfg.secret + cfg.algo;
  if (!totpKeys.has(id)) totpKeys.set(id, await crypto.subtle.importKey('raw', base32(cfg.secret), { name: 'HMAC', hash: cfg.algo }, false, ['sign']));
  const counter = Math.floor(Date.now() / 1000 / cfg.period);
  const msg = new ArrayBuffer(8); const dv = new DataView(msg);
  dv.setUint32(0, Math.floor(counter / 2 ** 32)); dv.setUint32(4, counter >>> 0);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', totpKeys.get(id), msg));
  const o = mac[mac.length - 1] & 15;
  const n = ((mac[o] & 127) << 24 | mac[o + 1] << 16 | mac[o + 2] << 8 | mac[o + 3]) % 10 ** cfg.digits;
  return String(n).padStart(cfg.digits, '0');
}
let totpTimer;

// ---------- password generator ----------
const WORDS = ('able acid aged also area army away baby back ball band bank base bath bear beat bell belt bend best bird blow blue boat body bone book boot born boss both bowl bulk burn bush busy cake calm came camp card care cart case cash cast cave chef chip city clay club coal coat code coin cold cook cool cope copy core corn cost crew crop cube cure dark dash data date dawn deal dear deck deep deer desk dial diet dirt dish dock dome door dose down drag draw drum duck dune dust duty each earn ease east echo edge else epic even ever exam exit face fact fair fall fame farm fast fern file film find fine fire firm fish five flag flat flow foam fold folk food foot fork form fort four free frog fuel full fund gain game gate gear gift girl glad glow glue goal gold golf good gown grab gray grid grin grip grow gulf hair half hall hand hang harp hawk head heat herb hero high hike hill hint hive hold hole home hood hook hope horn host hour huge hunt idea inch iron isle item jade jazz joke jump jury keen keep kelp kept kick kind king kite knee knot lake lamp land lane last lava lawn lead leaf lean left lens life lift lily lime line link lion list load loan lock loft long loop lord loud love luck lung made mail main make malt many maple mark mask meal mean meat mild milk mill mind mine mint mist mode mood moon more moss most moth move much mule myth nail name navy near neat neck nest news next nice nine node noon norm nose note oak oath oboe odd okay olive omen once only open oval oven over pace pack page pail pair palm park part pass path peak pear pick pier pine pink pipe plan play plot plum poem poet pond pony pool port pose post pour pull pump pure quiz race raft rail rain ramp rank rare reed reef rest rice rich ride ring rise road robe rock roof room root rope rose ruby rule rush rust safe sage sail salt same sand sash seal seed self ship shoe shop silk sing site size skip slab slow snow soap sock sofa soil solo song soup spin spot star stem step stir suit sun surf swan tail tale tank tape task team tent term test text tide tile time tiny tone tool town toy tram tree trim trip tube tuna tune twin type unit vase vast verb vest view vine vote wave wax weed well west whip wide wild wind wine wing wire wise wolf wood wool word work yard yarn year yoga zero zinc zone').split(' ');
const rnd = n => { const a = new Uint32Array(1); const lim = Math.floor(2 ** 32 / n) * n; do crypto.getRandomValues(a); while (a[0] >= lim); return a[0] % n; };
function generate(o) {
  if (o.mode === 'words') {
    const n = Math.max(3, Math.min(12, Math.round(o.len / 4)));
    const w = Array.from({ length: n }, () => WORDS[rnd(WORDS.length)]);
    w[rnd(n)] = w[rnd(n)].replace(/^./, c => c.toUpperCase());
    return w.join('-') + '-' + rnd(100);
  }
  let lower = 'abcdefghijkmnopqrstuvwxyz' + (o.ambig ? '' : 'l');
  let upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ' + (o.ambig ? '' : 'IO');
  let digits = o.ambig ? '23456789' : '0123456789';
  const symbols = '!@#$%^&*-_=+?.:~';
  const sets = [lower]; if (o.upper) sets.push(upper); if (o.digits) sets.push(digits); if (o.symbols) sets.push(symbols);
  const all = sets.join('');
  for (;;) {
    const pw = Array.from({ length: o.len }, () => all[rnd(all.length)]).join('');
    if (sets.every(s => [...pw].some(c => s.includes(c)))) return pw;
  }
}
const genOpts = Object.assign({ mode: 'chars', len: 20, upper: true, digits: true, symbols: true, ambig: false }, store.get('gen', {}));
let genTarget = null;
function openGenerator(target) {
  genTarget = target;
  const d = $('#gen');
  const sync = () => {
    $$('#gen-mode button').forEach(b => b.classList.toggle('on', b.dataset.m === genOpts.mode));
    $('#gen-char-opts').hidden = genOpts.mode === 'words';
    $('#gen-len').value = genOpts.len;
    $('#gen-len-v').textContent = genOpts.mode === 'words' ? Math.max(3, Math.min(12, Math.round(genOpts.len / 4))) + ' words' : genOpts.len;
    ['upper', 'digits', 'symbols', 'ambig'].forEach(k => { $('#gen-' + k).checked = genOpts[k]; });
    $('#gen-out').textContent = generate(genOpts);
    store.set('gen', genOpts);
  };
  d._sync = sync;
  $('#gen-use').hidden = !target;
  sync();
  d.showModal();
}
function initGenerator() {
  const d = $('#gen');
  $('#gen-mode').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { genOpts.mode = b.dataset.m; d._sync(); } });
  $('#gen-len').addEventListener('input', e => { genOpts.len = +e.target.value; d._sync(); });
  ['upper', 'digits', 'symbols', 'ambig'].forEach(k => $('#gen-' + k).addEventListener('change', e => { genOpts[k] = e.target.checked; d._sync(); }));
  $('#gen-again').addEventListener('click', () => d._sync());
  $('#gen-copy').addEventListener('click', () => copySecret($('#gen-out').textContent, 'Password copied'));
  d.addEventListener('close', () => {
    if (d.returnValue === 'use' && genTarget) { genTarget.value = $('#gen-out').textContent; genTarget.dispatchEvent(new Event('input')); genTarget.type = 'text'; }
    d.returnValue = ''; genTarget = null;
  });
}

// ---------- vault rendering ----------
function entrySubtitle(e) {
  const f = (e.fields || []).find(f => f.type === 'text' && f.value) || (e.fields || []).find(f => f.type === 'url' && f.value);
  if (f) return f.value.split('\n')[0];
  if (e.notes) return e.notes.split('\n')[0];
  return CATS[e.cat]?.one || '';
}
function avatar(e, cls = 'av') {
  const letter = ([...(e.title || '?').trim()][0] || '?').toUpperCase();
  return h('div', { class: cls, style: `background:hsl(${hue(e.title || '')} 55% 48%)`, text: letter });
}
function filteredEntries() {
  const q = $('#vault-search').value.trim().toLowerCase();
  return userEntries()
    .filter(e => vault.cat === 'all' || (vault.cat === 'fav' ? e.fav : e.cat === vault.cat))
    .filter(e => !vault.tag || (e.tags || []).includes(vault.tag))
    .filter(e => !q || [e.title, e.notes, ...(e.tags || []), ...(e.fields || []).filter(f => !SECRET_TYPES.has(f.type)).map(f => f.value)]
      .some(s => (s || '').toLowerCase().includes(q)))
    .sort((a, b) => (b.fav - a.fav) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
}
function renderVault() {
  showVaultGate();
  const all = userEntries();
  const cats = $('#cats');
  const catBtn = (id, label, n, ic) => h('button', { class: vault.cat === id && !vault.tag ? 'on' : '', onclick: () => { vault.cat = id; vault.tag = null; renderVault(); } },
    ic ? h('span', { html: ic, style: 'display:contents' }) : null, label, h('span', { class: 'n', text: n }));
  cats.replaceChildren(
    catBtn('all', 'All items', all.length, '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>'),
    catBtn('fav', 'Favourites', all.filter(e => e.fav).length, I.star),
    ...Object.entries(CATS).map(([id, c]) => catBtn(id, c.name, all.filter(e => e.cat === id).length, c.ic)));
  const tags = [...new Set(all.flatMap(e => e.tags || []))].sort();
  $('#tags-head').hidden = !tags.length;
  $('#tagnav').replaceChildren(...tags.map(t => h('button', { class: vault.tag === t ? 'on' : '', onclick: () => { vault.tag = vault.tag === t ? null : t; vault.cat = 'all'; renderVault(); } },
    '# ' + t, h('span', { class: 'n', text: all.filter(e => (e.tags || []).includes(t)).length }))));
  $('#autolock-note').textContent = `Locks after ${settings.autolock} min idle`;

  const list = filteredEntries();
  $('#entries').replaceChildren(...list.map(e => {
    const pw = (e.fields || []).find(f => f.type === 'secret' && f.value);
    return h('li', { class: 'entry' + (vault.sel === e.id ? ' on' : ''), onclick: () => selectEntry(e.id) },
      avatar(e),
      h('div', { class: 'tx' }, h('div', { class: 'tt' }, e.title, e.fav ? h('span', { class: 'star', html: ' ★' }) : null), h('div', { class: 'st', text: entrySubtitle(e) })),
      pw ? h('button', { class: 'icon-btn sm quick', html: I.copy, title: 'Copy ' + pw.label, 'aria-label': 'Copy ' + pw.label,
        onclick: ev => { ev.stopPropagation(); copySecret(pw.value, pw.label + ' copied'); } }) : null);
  }));
  $('#entries-empty').hidden = list.length > 0;
  $('#entries-empty').innerHTML = all.length ? 'No matches.' : 'No items yet. Press <b>New item</b> to add a login, card, Wi‑Fi network, server or note.';
  renderDetail();
}
function selectEntry(id) {
  vault.sel = id;
  $$('#entries .entry').forEach((el, i) => el.classList.toggle('on', filteredEntries()[i]?.id === id));
  renderDetail();
  $('#vault-open').classList.add('show-detail');
}

function fieldRow(f) {
  const isSecret = f.type === 'secret' || f.type === 'multisecret';
  const val = h('div', { class: 'val' + (isSecret ? ' masked' : '') });
  let shown = !isSecret;
  const paint = () => {
    val.classList.toggle('masked', !shown);
    if (!shown) val.textContent = '•'.repeat(Math.min(Math.max(f.value.length, 8), 24));
    else if (f.type === 'url') {
      const href = /^[a-z][\w+.-]*:/i.test(f.value) ? f.value : 'https://' + f.value;
      val.replaceChildren(/^(https?|ssh|ftp):/i.test(href) ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: f.value }) : f.value);
    } else val.textContent = f.value;
  };
  paint();
  const fl = h('div', { class: 'fl' }, f.label);
  if (f.type === 'secret') {
    const s = strength(f.value);
    if (s.label && /pass|pin/i.test(f.label) && !/pin/i.test(f.label)) fl.append(h('span', { class: 'strength', style: `color:${s.color}`, text: s.label }));
  }
  const tools = [];
  if (isSecret) {
    const eye = h('button', { class: 'icon-btn sm', html: I.eye, title: 'Show', 'aria-label': 'Show ' + f.label, onclick: () => { shown = !shown; eye.innerHTML = shown ? I.eyeOff : I.eye; paint(); } });
    tools.push(eye);
  }
  if (f.type === 'url') {
    const href = /^[a-z][\w+.-]*:/i.test(f.value) ? f.value : 'https://' + f.value;
    if (/^https?:/i.test(href)) tools.push(h('a', { class: 'icon-btn sm', html: I.open, href, target: '_blank', rel: 'noopener noreferrer', title: 'Open', 'aria-label': 'Open link' }));
  }
  tools.push(h('button', { class: 'icon-btn sm', html: I.copy, title: 'Copy', 'aria-label': 'Copy ' + f.label,
    onclick: ev => { const b = ev.currentTarget; (isSecret ? copySecret(f.value, f.label + ' copied') : writeText(f.value).then(() => toast(f.label + ' copied'))); flash(b); } }));
  return h('div', { class: 'field' }, h('div', { class: 'fv' }, fl, val), ...tools);
}
function totpRow(f) {
  const cfg = parseTotp(f.value);
  if (!cfg) return h('div', { class: 'field' }, h('div', { class: 'fv' }, h('div', { class: 'fl', text: f.label }), h('div', { class: 'val', text: 'Not a valid 2FA secret' })));
  const code = h('span', { class: 'code', text: '······' });
  const C = 2 * Math.PI * 9;
  const ring = h('span', { html: `<svg class="ring" viewBox="0 0 22 22"><circle class="bg" cx="11" cy="11" r="9"/><circle class="fg" cx="11" cy="11" r="9" stroke-dasharray="${C}" stroke-dashoffset="0"/></svg>`, style: 'display:contents' });
  const row = h('div', { class: 'field' },
    h('div', { class: 'fv' }, h('div', { class: 'fl', text: f.label + ' · one-time code' }), h('div', { class: 'totp' }, code, ring)),
    h('button', { class: 'icon-btn sm', html: I.copy, title: 'Copy code', 'aria-label': 'Copy one-time code', onclick: ev => { writeText(code.textContent).then(() => toast('Code copied')); flash(ev.currentTarget); } }));
  row._tick = async () => {
    const left = cfg.period - (Math.floor(Date.now() / 1000) % cfg.period);
    const c = await totpCode(cfg);
    code.textContent = c.length === 6 ? c.slice(0, 3) + ' ' + c.slice(3) : c;
    const svg = row.querySelector('.ring'); const fg = row.querySelector('.fg');
    fg.setAttribute('stroke-dashoffset', String(C * (1 - left / cfg.period)));
    svg.classList.toggle('low', left <= 5);
  };
  return row;
}
// copying the code must not include the space we add for readability
document.addEventListener('copy', e => { const sel = String(getSelection()); if (/^\d{3} \d{3}$/.test(sel)) { e.clipboardData.setData('text/plain', sel.replace(' ', '')); e.preventDefault(); } });

function renderDetail() {
  const box = $('#detail');
  clearInterval(totpTimer);
  const e = vault.entries.get(vault.sel);
  if (!e) { box.replaceChildren(h('div', { class: 'detail-empty', text: vault.entries.size ? 'Select an item' : 'Your vault is empty' })); $('#vault-open').classList.remove('show-detail'); return; }
  const cat = CATS[e.cat] || CATS.note;
  const rows = [];
  for (const f of e.fields || []) {
    if (!f.value) continue;
    rows.push(f.type === 'totp' ? totpRow({ ...f, label: f.label.replace(/\s*\(TOTP\)/, '') }) : fieldRow(f));
  }
  const card = h('div', { class: 'dcard card' },
    h('div', { class: 'dhead' },
      h('button', { class: 'icon-btn back-btn', html: I.back, 'aria-label': 'Back', onclick: () => $('#vault-open').classList.remove('show-detail') }),
      avatar(e),
      h('div', {}, h('h2', { text: e.title }), h('div', { class: 'sub' }, cat.one)),
      h('div', { class: 'acts' },
        h('button', { class: 'icon-btn', html: e.fav ? I.starOn : I.star, title: e.fav ? 'Unfavourite' : 'Favourite', style: e.fav ? 'color:#eab308' : '', onclick: () => saveEntry({ ...e, fav: !e.fav }) }),
        h('button', { class: 'icon-btn', html: I.dup, title: 'Duplicate', onclick: () => openEditor({ ...e, id: null, title: e.title + ' (copy)' }) }),
        h('button', { class: 'icon-btn', html: I.edit, title: 'Edit', onclick: () => openEditor(e) }))),
    rows.length ? h('div', { class: 'fields' }, rows) : null,
    e.notes ? h('div', { class: 'dnotes' }, h('h4', { text: 'Notes' }), h('pre', {}, e.notes),
      h('button', { class: 'btn ghost', style: 'margin-top:6px', html: I.copy + ' Copy notes', onclick: () => writeText(e.notes).then(() => toast('Notes copied')) })) : null,
    (e.tags || []).length ? h('div', { class: 'dtags' }, h('h4', { text: 'Tags' }), e.tags.map(t => h('span', { class: 'tag', text: '#' + t }))) : null,
    aiLine(e),
    h('div', { class: 'dmeta', text: `Edited ${new Date(e.updated).toLocaleString()} · created ${new Date(e.created).toLocaleDateString()}` }));
  box.replaceChildren(card);
  const ticking = rows.filter(r => r._tick);
  if (ticking.length) { const t = () => ticking.forEach(r => r._tick()); t(); totpTimer = setInterval(t, 1000); }
}

function aiLine(e) {
  const a = aiOf(e);
  const names = brokerNameMap().get(e.id) || [];
  const label = { usable: 'AI can use (in sessions you approve)', name: 'AI sees names only', hidden: 'Hidden from AI' }[a];
  return h('div', { class: 'dai' }, h('span', { class: 'b ' + (a === 'usable' ? 'info' : 'mute'), text: label }),
    e.aiSites && a === 'usable' ? h('span', { text: 'sites: ' + e.aiSites }) : null,
    ...names.map(k => h('code', { text: k.name, title: 'Copy key name', onclick: () => writeText(k.name).then(() => toast('Key name copied')) })));
}

// ---------- editor ----------
let editing = null;
function edFieldRow(f) {
  const multi = f.type === 'multi' || f.type === 'multisecret';
  const lab = h('input', { class: 'lab', value: f.label, placeholder: 'Field name', 'aria-label': 'Field name' });
  const val = multi ? h('textarea', { rows: 3, placeholder: 'Value' }) : h('input', { type: f.type === 'secret' ? 'password' : 'text', placeholder: f.type === 'totp' ? 'Base32 secret or otpauth:// link' : 'Value', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
  val.value = f.value || '';
  const box = h('div', { class: 'ed-input' + (multi ? ' multi' : '') }, val);
  if (f.type === 'secret') {
    box.append(
      h('button', { type: 'button', class: 'icon-btn sm', html: I.eye, title: 'Show', 'aria-label': 'Show value', onclick: ev => { val.type = val.type === 'password' ? 'text' : 'password'; ev.currentTarget.innerHTML = val.type === 'password' ? I.eye : I.eyeOff; } }),
      h('button', { type: 'button', class: 'icon-btn sm', html: I.dice, title: 'Generate password', 'aria-label': 'Generate password', onclick: () => openGenerator(val) }));
  }
  const typeSel = h('select', { 'aria-label': 'Field type' }, Object.entries(TYPE_NAMES).map(([k, n]) => h('option', { value: k, selected: k === f.type, text: n })));
  const row = h('div', { class: 'ed-field' });
  typeSel.addEventListener('change', () => { const r = edFieldRow({ label: lab.value, value: val.value, type: typeSel.value }); r.classList.add('open'); row.replaceWith(r); edAiPreview(); });
  const opts = h('div', { class: 'ed-opts' },
    h('label', {}, 'Kind of field', typeSel),
    h('button', { type: 'button', class: 'btn ghost danger-text', html: I.trash + ' Remove field', onclick: () => { row.remove(); edAiPreview(); } }));
  row.append(h('div', { class: 'ed-fhead' }, lab,
    h('span', { class: 'ed-kind', text: TYPE_NAMES[f.type] }),
    h('button', { type: 'button', class: 'icon-btn sm', html: I.more, title: 'Field options', 'aria-label': 'Field options', onclick: () => row.classList.toggle('open') })),
    box, opts);
  row._get = () => ({ label: lab.value.trim() || TYPE_NAMES[f.type], value: val.value, type: f.type });
  return row;
}
function setEditorCat(cat, keepValues) {
  editing.cat = cat;
  $$('#cat-picker button').forEach(b => b.classList.toggle('on', b.dataset.cat === cat));
  if (!keepValues) {
    const filled = $$('#ed-fields .ed-field').map(r => r._get()).filter(f => f.value);
    const tmpl = CATS[cat].fields.map(([label, type]) => {
      const i = filled.findIndex(f => f.type === type && (f.label === label || type === 'secret' || type === 'totp'));
      return i >= 0 ? { ...filled.splice(i, 1)[0], label } : { label, type, value: '' };
    });
    $('#ed-fields').replaceChildren(...[...tmpl, ...filled].map(edFieldRow));
  }
}
function openEditor(entry, cat) {
  const isNew = !entry || !entry.id;
  editing = entry ? structuredClone(entry) : { cat: cat || (CATS[vault.cat] ? vault.cat : 'login'), fields: [], tags: [], notes: '', fav: false, title: '' };
  $('#editor-title').textContent = isNew ? (entry ? 'Duplicate item' : 'New item') : 'Edit item';
  $('#cat-picker').replaceChildren(...Object.entries(CATS).map(([id, c]) => h('button', { type: 'button', 'data-cat': id, html: c.ic + ' ' + c.one, onclick: () => setEditorCat(id) })));
  $('#ed-title').value = editing.title || '';
  $('#ed-notes').value = editing.notes || '';
  $('#ed-tags').value = (editing.tags || []).join(', ');
  $('#ed-fav').checked = !!editing.fav;
  $('#ed-ai').value = editing.ai || 'usable';
  $('#editor .ed-more').open = !!(editing.notes || (editing.tags || []).length || editing.fav);
  $('#ed-ai-sites').value = editing.aiSites || '';
  $('#ed-delete').hidden = isNew;
  if (entry) { $('#ed-fields').replaceChildren(...(editing.fields || []).map(edFieldRow)); setEditorCat(editing.cat, true); }
  else { $('#ed-fields').replaceChildren(); setEditorCat(editing.cat); }
  $('#editor').showModal();
  edAiPreview();
  // put the cursor in Name, unless the user already started typing somewhere else
  setTimeout(() => { const a = document.activeElement; if (!a || !a.matches('input, textarea, select') || a.id === 'ed-title') $('#ed-title').focus(); }, 30);
}
async function saveEntry(e) {
  const t = Date.now();
  const entry = { ...e, id: e.id || newEntryId(), created: e.created || t, updated: t };
  const { id, ...payload } = entry;
  const sealed = await seal(vault.key, payload);
  await api('/api/vault/entries/' + id, { method: 'PUT', body: sealed });
  vault.entries.set(id, entry);
  vault.sel = id;
  renderVault();
  brokerSyncEntry(entry).catch(err => toast('AI access: ' + err.message, { bad: true }));
  return entry;
}
const AI_EXPLAIN = {
  usable: 'Claude can use these values by name, only in a session you approve, and never sees them.',
  name: 'Claude can see that these keys exist, but cannot use them.',
  hidden: 'Claude will not know this item exists.',
};
function edAiPreview() {
  const a = $('#ed-ai').value;
  $$('#ed-ai-seg button').forEach(b => { b.classList.toggle('on', b.dataset.v === a); b.setAttribute('aria-checked', String(b.dataset.v === a)); });
  $('#ed-ai-explain').textContent = AI_EXPLAIN[a];
  $('#ed-ai-sites-wrap').hidden = a !== 'usable';
  const box = $('#ed-ai-names');
  if (a === 'hidden') { box.replaceChildren(); return; }
  const base = brokerSlug($('#ed-title').value);
  const names = $$('#ed-fields .ed-field').map(r => r._get()).filter(f => f.value && f.type !== 'totp').map(f => base + '_' + brokerSlug(f.label));
  box.replaceChildren(...(names.length ? [h('span', { class: 'small', text: 'Key names:' }), ...names.map(n => h('code', { text: n }))] : [h('span', { class: 'small', text: 'Key names appear once fields have values.' })]));
}
function initEditor() {
  $('#ed-ai-seg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { $('#ed-ai').value = b.dataset.v; edAiPreview(); } });
  ['input', 'change'].forEach(ev => $('#editor-form').addEventListener(ev, e => { if (!e.target.closest('.ai-box') || e.target.id === 'ed-ai') edAiPreview(); }));
  $('#add-field').addEventListener('click', () => {
    const r = edFieldRow({ label: '', type: 'text', value: '' });
    $('#ed-fields').append(r); $('input', r).focus();
  });
  $('#editor-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    const title = $('#ed-title').value.trim();
    if (!title) return $('#ed-title').focus();
    const fields = $$('#ed-fields .ed-field').map(r => r._get()).filter(f => f.value.trim() || CATS[editing.cat].fields.some(([l]) => l === f.label));
    const bad = fields.find(f => f.type === 'totp' && f.value.trim() && !parseTotp(f.value));
    if (bad) return toast('The 2FA secret is not valid (expected letters A–Z and 2–7, or an otpauth:// link)', { bad: true, ms: 4500 });
    try {
      await saveEntry({ ...editing, title, fields: fields.filter(f => f.value !== ''), notes: $('#ed-notes').value,
        tags: [...new Set($('#ed-tags').value.split(',').map(s => s.trim().toLowerCase().replace(/^#/, '')).filter(Boolean))], fav: $('#ed-fav').checked,
        ai: $('#ed-ai').value, aiSites: $('#ed-ai-sites').value.trim().toLowerCase().replace(/https?:\/\//g, '').replace(/[^a-z0-9.,-]/g, '').replace(/,+/g, ', ').replace(/^, |, $/g, '') });
      $('#editor').close();
      toast('Saved');
    } catch (e) { toast(e.message, { bad: true }); }
  });
  $('#ed-delete').addEventListener('click', async () => {
    if (!editing?.id) return;
    if (!(await ask('Delete this item?', `"${editing.title}" will be removed from the vault on all devices.`, { ok: 'Delete', danger: true }))) return;
    try {
      await api('/api/vault/entries/' + editing.id, { method: 'DELETE' });
      vault.entries.delete(editing.id); vault.sel = null;
      brokerDeleteEntry(editing.id).catch(() => {});
      $('#editor').close(); renderVault(); toast('Deleted');
    } catch (e) { toast(e.message, { bad: true }); }
  });
}

function initVault() {
  const pw = $('#setup-pw');
  pw.addEventListener('input', () => {
    const s = strength(pw.value);
    $('#setup-meter').style.width = s.score * 25 + '%';
    $('#setup-meter').style.background = s.color || 'var(--bad)';
    $('#setup-meter-text').textContent = pw.value ? `${s.label}${pw.value.length < 10 ? ' · at least 10 characters' : ''}` : 'At least 10 characters. A few random words work well.';
  });
  $('#setup-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (pw.value.length < 10) return toast('Use at least 10 characters', { bad: true });
    if (pw.value !== $('#setup-pw2').value) return toast('The two passwords differ', { bad: true });
    if (strength(pw.value).score < 2 && !(await ask('Weak master password', 'This password is easy to guess. Use it anyway?', { ok: 'Use it' }))) return;
    const btn = e.submitter; btn.disabled = true; btn.textContent = 'Creating…';
    try {
      const { key, meta } = await newKeyMaterial(pw.value);
      await api('/api/vault/setup', { method: 'POST', body: meta });
      vault.meta = meta; vault.key = key; vault.lastActive = Date.now();
      pw.value = ''; $('#setup-pw2').value = '';
      await refreshVault();
      toast('Vault created');
    } catch (err) { toast(err.message, { bad: true }); }
    btn.disabled = false; btn.textContent = 'Create vault';
  });
  $('#unlock-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#unlock-btn'); btn.disabled = true; btn.textContent = 'Unlocking…';
    $('#unlock-err').hidden = true;
    try {
      vault.meta = (await api('/api/vault')).meta;
      const raw = await deriveRaw($('#unlock-pw').value, vault.meta.salt, vault.meta.iterations);
      const key = await keyFromRaw(raw);
      if (!(await checkKey(key, vault.meta))) { $('#unlock-err').textContent = 'Wrong master password'; $('#unlock-err').hidden = false; $('#unlock-pw').select(); }
      else {
        vault.key = key; vault.lastActive = Date.now(); $('#unlock-pw').value = ''; await refreshVault();
        if (bioReady() && !bioOn() && !store.get('bioOffered', false)) {
          store.set('bioOffered', true);
          if (await ask(`Unlock with ${bioName}?`, inDesktop ? 'Next time, open the vault with Windows Hello (face, fingerprint or PIN) instead of typing the master password. The key is kept by this PC\'s security chip. You can turn this off in Settings.' : 'Next time, open the vault with your fingerprint or this phone\'s screen lock instead of typing the master password. You can turn this off in Settings.', { ok: 'Turn on' }))
            bioEnroll(raw).catch(err => { if (err.message !== 'cancelled') toast('Could not turn it on: ' + err.message, { bad: true }); });
        } else if (!inApp && !pkOn() && !store.get('pkOffered', false) && await pkAvailable()) {
          store.set('pkOffered', true);
          if (await ask(`Unlock with ${pkName}?`, `Next time, open the vault with ${pkName} instead of typing the master password. It works on this device only, and you can turn it off in Settings.`, { ok: 'Turn on' }))
            pkEnroll(raw).catch(err => { if (!pkCancelled(err)) toast('Could not turn it on: ' + pkError(err), { bad: true }); });
        }
      }
    } catch (err) { toast(err.message, { bad: true }); }
    btn.disabled = false; btn.textContent = 'Unlock';
  });
  $('#lock-btn').addEventListener('click', () => lockVault());
  $('#bio-btn').addEventListener('click', () => bioUnlock());
  $('#pk-btn').addEventListener('click', () => pkUnlock());
  $('#new-entry').addEventListener('click', () => openEditor(null));
  $('#vault-search').addEventListener('input', renderVault);
  if (matchMedia('(hover: none)').matches) { $('#vault-search').placeholder = 'Search vault'; $('#clip-search').placeholder = 'Search history'; }
  initEditor();
  initGenerator();
}

// ================================================================= AI ACCESS (secret broker)
// Vault items can be shared with the server's broker: "name" (AI sees the key name only) or "usable"
// (the value is also uploaded, encrypted to the broker's key). Changes and approvals are signed with an
// ECDSA key kept inside this vault, so only an unlocked vault on your device can grant anything.
const SIGNER_ID = 'brokersigner1';
const broker = { info: null, signer: null, problem: '', sessions: [], bannerTimer: 0, pendingShown: new Set() };
const userEntries = () => [...vault.entries.values()].filter(e => e.cat !== 'system');
const aiOf = e => e.ai || 'usable';   // new and existing items are usable unless you choose otherwise
function brokerSlug(s) {
  const t = (s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return t || 'ITEM';
}
// Key names for every shared field, unique across the vault (oldest item keeps the plain name).
function brokerNameMap() {
  const used = new Set(), map = new Map();
  for (const e of userEntries().sort((a, b) => (a.created || 0) - (b.created || 0))) {
    if (aiOf(e) === 'hidden') continue;
    const base = brokerSlug(e.title);
    const list = [];
    for (const f of e.fields || []) {
      if (!f.value || f.type === 'totp') continue;
      let name = (base + '_' + brokerSlug(f.label)).replace(/^([0-9])/, 'K_$1').slice(0, 60);
      let n = name, i = 2;
      while (used.has(n)) n = name + '_' + i++;
      used.add(n);
      list.push({ name: n, label: f.label, value: f.value });
    }
    map.set(e.id, list);
  }
  return map;
}
const jwkFp = async jwk => [...new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
async function brokerLoadInfo() { broker.info = await api('/api/broker/info'); return broker.info; }
async function brokerSigner() {
  const e = vault.entries.get(SIGNER_ID);
  if (!e || !e.jwk) return null;
  if (!broker.signer || broker.signer.fp !== e.fp) {
    broker.signer = { fp: e.fp, key: await crypto.subtle.importKey('jwk', e.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']) };
  }
  return broker.signer;
}
async function brokerReady() {
  if (!vault.key) return false;
  if (!broker.info) await brokerLoadInfo().catch(() => null);
  if (!broker.info || !broker.info.enabled) return false;
  const s = await brokerSigner();
  broker.problem = !s ? 'AI access was turned on from another vault key. Turn it off and on again here.'
    : s.fp !== broker.info.owner_fingerprint ? 'The broker is registered to a different signing key than this vault holds.' : '';
  return !broker.problem;
}
async function brokerSigned(path, payload) {
  const s = await brokerSigner();
  const msg = JSON.stringify({ path, ts: Date.now(), nonce: crypto.randomUUID(), payload });
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, s.key, te.encode(msg));
  return api(path, { method: 'POST', body: { msg, sig: b64.enc(sig) } });
}
async function brokerSeal(value) {
  const pub = await crypto.subtle.importKey('jwk', broker.info.pubkey, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  return { wrapped: b64.enc(await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pub, raw)), iv: b64.enc(iv), ct: b64.enc(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, te.encode(value))) };
}
async function brokerItemsFor(e, map) {
  const access = aiOf(e);
  if (access === 'hidden') return [];
  const out = [];
  for (const k of map.get(e.id) || []) {
    const it = { name: k.name, entry_title: e.title, field_label: k.label, access, domains: e.aiSites || '' };
    if (access === 'usable') Object.assign(it, await brokerSeal(k.value));
    out.push(it);
  }
  return out;
}
async function brokerSyncEntry(e) {
  if (!(await brokerReady())) return;
  await brokerSigned('/api/broker/items', { entry_id: e.id, items: await brokerItemsFor(e, brokerNameMap()) });
}
async function brokerDeleteEntry(id) {
  if (!(await brokerReady())) return;
  await brokerSigned('/api/broker/items/delete', { entry_id: id });
}
async function brokerFullSync() {
  await brokerSigned('/api/broker/items/reset', {});
  const map = brokerNameMap();
  for (const e of userEntries()) {
    const items = await brokerItemsFor(e, map);
    if (items.length) await brokerSigned('/api/broker/items', { entry_id: e.id, items });
  }
}
// After unlocking: make the broker's list match the vault, then show any waiting request.
async function brokerOnUnlock() {
  try {
    await brokerLoadInfo();
    if (await brokerReady()) {
      const map = brokerNameMap();
      const want = [...map.entries()].flatMap(([id, ks]) => ks.map(k => `${k.name}|${id}|${aiOf(vault.entries.get(id))}|${vault.entries.get(id).aiSites || ''}`)).sort().join('\n');
      const have = (await api('/api/broker/keys')).keys.map(k => `${k.name}|${k.entry_id}|${k.access}|${k.domains}`).sort().join('\n');
      if (want !== have) await brokerFullSync();
    }
    await brokerRefreshSessions(true);
  } catch (e) { console.warn('broker', e); }
}
async function brokerEnable() {
  if (!vault.key) return toast('Unlock the vault first', { bad: true });
  await brokerLoadInfo();
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const pub = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
  const fp = await jwkFp(pub);
  if (broker.info.enabled) {
    // replacing an existing owner key needs the current key's signature
    if (!(await brokerSigner())) throw new Error('AI access is already on with a key this vault does not hold. Ask Claude to reset it on the server.');
    await brokerSigned('/api/broker/owner', { jwk: pub });
  } else {
    await api('/api/broker/owner', { method: 'POST', body: { jwk: pub } });
  }
  const t = Date.now();
  const entry = { title: 'AI access signing key', cat: 'system', jwk, fp, created: t, updated: t, fields: [] };
  await api('/api/vault/entries/' + SIGNER_ID, { method: 'PUT', body: await seal(vault.key, entry) });
  vault.entries.set(SIGNER_ID, { ...entry, id: SIGNER_ID });
  broker.signer = null;
  await brokerLoadInfo();
  await brokerFullSync();
  toast('AI access is on');
}
async function brokerRefreshSessions(showPending) {
  try { broker.sessions = (await api('/api/broker/sessions')).sessions; } catch { return; }
  const active = broker.sessions.filter(s => s.status === 'approved' && s.expires_at > Date.now());
  const ban = $('#ai-banner');
  if (active.length) {
    const keys = [...new Set(active.flatMap(s => s.approved))];
    const until = new Date(Math.max(...active.map(s => s.expires_at))).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    ban.replaceChildren(h('span', { class: 'ai-ic-wrap', html: '<svg class="ai-ic" viewBox="0 0 24 24"><rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3v4M9 12h.01M15 12h.01M9 16h6"/></svg>' }),
      h('div', { class: 'ai-ban-tx' }, h('b', { text: `${active[0].requester || 'AI'} can use ${keys.length} key${keys.length === 1 ? '' : 's'}` }), h('span', { text: ` until ${until}` })),
      h('button', { class: 'btn ghost', text: 'End now', onclick: () => brokerEnd() }),
      h('div', { class: 'ai-chips' }, keys.map(k => h('code', { text: k }))));
    ban.hidden = false;
  } else ban.hidden = true;
  const pending = broker.sessions.filter(s => s.status === 'pending');
  $('#ai-waiting').hidden = !(pending.length && !vault.key && currentView === 'vault');
  if (showPending && vault.key) { const p = pending.find(s => !broker.pendingShown.has(s.id)); if (p) brokerReview(p); }
  if ($('#ai-dialog').open) brokerRenderPanel();
}
async function brokerEnd(id) {
  if (!vault.key) { toast('Unlock the vault to end the session'); return showView('vault'); }
  try {
    if (!(await brokerReady())) throw new Error(broker.problem || 'AI access is off');
    const r = await brokerSigned('/api/broker/end', id ? { id } : {});
    toast(r.ended ? (r.ended === 1 ? 'Session ended. The AI can no longer use any key from it.' : `${r.ended} sessions ended`) : 'There was no active session to end');
  } catch (e) { toast(e.message, { bad: true }); }
  await brokerRefreshSessions();
}
async function brokerReview(s) {
  const d = $('#ai-approve');
  if (d.open) return;
  if (!broker.keysCache) { try { broker.keysCache = (await api('/api/broker/keys')).keys; } catch {} }
  // never stack on another pop-up (e.g. the fingerprint offer right after unlocking): wait for it to close
  const busy = ['ask', 'editor', 'gen', 'changepw'].some(id => $('#' + id).open);
  if (busy) { setTimeout(() => brokerReview(s), 700); return; }
  ['ai-dialog', 'settings', 'viewer'].forEach(id => { if ($('#' + id).open) $('#' + id).close(); });
  const cur = broker.sessions.find(x => x.id === s.id);
  if (!vault.key || (cur && cur.status !== 'pending')) return;
  broker.pendingShown.add(s.id);
  const keys = new Map(broker.keysCache?.map(k => [k.name, k]) || []);
  $('#aa-title').textContent = `${s.requester || 'AI'} wants to use ${s.requested.length} vault key${s.requested.length === 1 ? '' : 's'}`;
  $('#aa-reason').textContent = s.reason ? `Reason: ${s.reason}` : 'No reason given.';
  $('#aa-keys').replaceChildren(...s.requested.map(name => {
    const k = keys.get(name);
    const usable = !k || k.access === 'usable';   // name-only keys can't be used anyway: leave them unticked
    return h('label', {}, h('input', { type: 'checkbox', checked: usable, value: name }),
      h('span', {}, h('code', { text: name }), h('small', { text: k ? `${k.entry_title} / ${k.field_label} · ${k.access === 'usable' ? 'usable' : 'name only'}${k.domains ? ' · ' + k.domains : ''}` : '' })));
  }));
  const m = $('#aa-minutes'); m.value = String([30, 60, 120, 180, 240].reduce((a, b) => Math.abs(b - s.minutes) < Math.abs(a - s.minutes) ? b : a));
  d._id = s.id;
  d.showModal();
}
function initBroker() {
  const d = $('#ai-approve');
  const decide = async approve => {
    const keys = $$('#aa-keys input:checked').map(i => i.value);
    if (approve && !keys.length) return toast('Tick at least one key, or press Deny');
    try {
      if (!(await brokerReady())) throw new Error(broker.problem || 'Turn on AI access first (vault > AI access)');
      await brokerSigned('/api/broker/decide', { id: d._id, approve, keys, minutes: Number($('#aa-minutes').value) });
      d.close(); toast(approve ? 'Approved' : 'Denied');
    } catch (e) { toast(e.message, { bad: true }); }
    brokerRefreshSessions();
  };
  $('#ai-approve-form').addEventListener('submit', e => { e.preventDefault(); decide(true); });
  $('#aa-deny').addEventListener('click', () => decide(false));
  $('#ai-btn').addEventListener('click', async () => { await brokerLoadInfo().catch(() => {}); await brokerReady(); await brokerRefreshSessions(); brokerRenderPanel(); $('#ai-dialog').showModal(); });
  setInterval(() => { if (!$('#ai-banner').hidden) brokerRefreshSessions(); }, 30000);
  brokerRefreshSessions();
}
async function brokerRenderPanel() {
  const body = $('#ai-body');
  let keys = [], log = [];
  try { keys = (await api('/api/broker/keys')).keys; broker.keysCache = keys; log = (await api('/api/broker/log')).log; } catch {}
  const on = broker.info && broker.info.enabled;
  const now = Date.now();
  const fmt = t => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const hm = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const left = t => { const m = Math.max(0, Math.round((t - now) / 60000)); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
  const live = broker.sessions.filter(x => x.status === 'approved' && x.expires_at > now);
  const pending = broker.sessions.filter(x => x.status === 'pending');
  const liveKeys = [...new Set(live.flatMap(x => x.approved))];
  const run = fn => async () => { try { await fn(); } catch (e) { toast(e.message, { bad: true }); } };

  // status card
  const hero = h('div', { class: 'ai-hero' + (on && !broker.problem ? ' on' : '') },
    h('span', { class: 'ai-hero-ic', html: I.robot }),
    h('div', { class: 'ai-hero-tx' },
      h('b', { text: !on ? 'AI access is off' : broker.problem ? 'AI access needs attention' : liveKeys.length ? `The AI can use ${liveKeys.length} key${liveKeys.length === 1 ? '' : 's'} right now` : 'AI access is on' }),
      h('small', { text: !on ? 'Let Claude use vault items by name, only in sessions you approve.'
        : broker.problem ? broker.problem
        : liveKeys.length ? `Until ${hm(Math.max(...live.map(x => x.expires_at)))}. You can end it any time.`
        : 'No active session: the AI cannot use any key until you approve a request.' })),
    !on || broker.problem ? h('button', { type: 'button', class: 'btn primary', text: on ? 'Repair' : 'Turn on', onclick: run(async () => { await brokerEnable(); await brokerReady(); brokerRenderPanel(); }) })
      : live.length ? h('button', { type: 'button', class: 'btn ghost danger-text', text: live.length > 1 ? 'End all' : 'End now', onclick: () => brokerEnd() }) : null);
  const blocks = [hero];
  if (!on) {
    blocks.push(h('div', { class: 'ai-steps' },
      ...[['1', 'Every vault item has an AI access setting', 'Usable (default), Name only or Hidden. Usable keys get names like STRIPE_API_KEY.'],
          ['2', 'Claude asks for keys when a task needs them', 'You get a pop-up and a phone notification with the reason.'],
          ['3', 'You approve for 30 minutes to 4 hours', 'Claude uses the values through the server without ever seeing them. Everything is logged.']]
        .map(([n, t, d]) => h('div', { class: 'ai-step' }, h('span', { class: 'n', text: n }), h('div', {}, h('b', { text: t }), h('small', { text: d }))))));
    body.replaceChildren(...blocks); return;
  }
  // waiting requests
  for (const x of pending) {
    blocks.push(h('div', { class: 'ai-pending' },
      h('div', { class: 'grow' }, h('b', { text: `${x.requester || 'AI'} is asking for ${x.requested.length} key${x.requested.length === 1 ? '' : 's'}` }),
        h('small', { text: x.reason ? `Reason: ${x.reason}` : 'No reason given' }), h('div', { class: 'ai-chips' }, x.requested.map(k => h('code', { text: k })))),
      vault.key ? h('button', { type: 'button', class: 'btn primary', text: 'Review', onclick: () => brokerReview(x) }) : h('small', { text: 'Unlock the vault to review' })));
  }
  // tabs
  const tab = broker.tab || 'sessions';
  const tabs = h('div', { class: 'seg seg-wide ai-tabs', role: 'tablist' },
    [['sessions', `Sessions${broker.sessions.length ? ' (' + broker.sessions.length + ')' : ''}`], ['keys', `Keys (${keys.length})`], ['activity', 'Activity']]
      .map(([id, label]) => h('button', { type: 'button', role: 'tab', class: tab === id ? 'on' : '', text: label, onclick: () => { broker.tab = id; brokerRenderPanel(); } })));
  blocks.push(tabs);
  if (tab === 'sessions') {
    const rows = broker.sessions.filter(x => x.status !== 'pending').slice(0, 15).map(x => {
      const isLive = x.status === 'approved' && x.expires_at > now;
      const label = isLive ? 'active' : x.status;
      const ks = x.status === 'denied' ? x.requested : x.approved;
      return h('div', { class: 'ai-card' + (isLive ? ' live' : '') },
        h('div', { class: 'ai-card-top' }, h('span', { class: 'b ' + (isLive ? 'good' : x.status === 'denied' ? 'warn' : 'mute'), text: label }),
          h('small', { text: isLive ? `ends in ${left(x.expires_at)} (${hm(x.expires_at)})` : fmt(x.decided_at || x.created_at) }),
          isLive ? h('button', { type: 'button', class: 'btn ghost sm-btn', text: 'End', onclick: () => brokerEnd(x.id) }) : null),
        h('div', { class: 'ai-chips' }, ks.map(k => h('code', { text: k }))),
        x.reason ? h('small', { class: 'ai-reason', text: x.reason }) : null);
    });
    blocks.push(rows.length ? h('div', { class: 'ai-list' }, rows) : h('p', { class: 'ai-empty', text: 'No sessions yet. When Claude needs a key, the request appears here and on your phone.' }));
  } else if (tab === 'keys') {
    const rows = keys.map(k => h('div', { class: 'ai-key' },
      h('div', { class: 'grow' }, h('code', { text: k.name, title: 'Copy key name', onclick: () => writeText(k.name).then(() => toast('Key name copied')) }),
        h('small', { text: `${k.entry_title} / ${k.field_label}${k.domains ? ' · only ' + k.domains : ''}` })),
      h('span', { class: 'b ' + (k.access === 'usable' ? 'info' : 'mute'), text: k.access === 'usable' ? 'usable' : 'name only' })));
    blocks.push(rows.length ? h('div', { class: 'ai-list' }, rows) : h('p', { class: 'ai-empty', text: 'No keys shared yet. Items set to Hidden are not listed.' }),
      h('div', { class: 'set-actions' }, h('button', { type: 'button', class: 'btn ghost', text: 'Re-send keys to the broker', onclick: run(async () => { await brokerFullSync(); toast('Keys re-sent'); brokerRenderPanel(); }) })));
  } else {
    const labels = { 'used-for-http': 'Used for a request', 'used-for-run': 'Used for a command', 'value-denied': 'Refused', 'session-requested': 'Requested', 'session-approved': 'Approved', 'session-denied': 'Denied', 'session-ended-by-owner': 'Ended by you', 'session-ended-by-ai': 'Ended by the AI', 'session-expired': 'Expired', 'owner-key-set': 'AI access turned on' };
    const rows = log.slice(0, 60).map(l => h('div', { class: 'ai-ev' + (l.ok ? '' : ' no') },
      h('span', { class: 'dot' }),
      h('div', { class: 'grow' }, h('b', { text: labels[l.action] || l.action }), l.key ? h('code', { text: l.key }) : null,
        l.target ? h('small', { text: l.target.replace(/,/g, ', ') }) : null, l.detail ? h('small', { text: l.detail }) : null),
      h('small', { class: 'when', text: fmt(l.ts) })));
    blocks.push(rows.length ? h('div', { class: 'ai-timeline' }, rows) : h('p', { class: 'ai-empty', text: 'Nothing yet.' }));
  }
  blocks.push(h('p', { class: 'ai-foot', text: `Owner key ${broker.info.owner_fingerprint} · values are only used through the server and masked in all output.` }));
  body.replaceChildren(...blocks);
}
function onBrokerEvent(ev) {
  if (ev.type === 'request') {
    toast(`${ev.requester || 'AI'} asks to use ${ev.keys.length} vault key${ev.keys.length === 1 ? '' : 's'}`, { ms: 5000 });
    if (document.hidden) { unread++; document.title = `(${unread}) Clipvault`; }
  }
  brokerRefreshSessions(ev.type === 'request');
}

// ---------------------------------------------------------------- settings
function initSettings() {
  const d = $('#settings');
  $('#settings-btn').addEventListener('click', () => {
    $('#set-app').hidden = !inApp;
    $('#set-device').value = device;
    $('#set-autocopy').checked = settings.autocopy;
    $('#set-app-vault').hidden = !inApp && !inDesktop && !inIOS && !(isStandalone() && isTouch);
    $('#set-bio').closest('label').hidden = !inApp && !inDesktop && !inIOS;
    $('#set-leave').closest('label').hidden = inDesktop;
    $('#set-bio-name').textContent = `Unlock with ${bioName}`;
    $('#set-relay').checked = settings.relaySecrets !== false;
    $('#set-pk').checked = pkOn();
    $('#set-pk-name').textContent = `Unlock with ${pkName}`;
    $('#set-pk-row').hidden = true;
    pkAvailable().then(ok => { $('#set-pk-row').hidden = !ok; });
    renderPush();
    renderAutoSend();
    loadPublic();
    $('#set-leave').checked = settings.lockOnLeave !== false;
    $('#set-bio').checked = bioOn();
    $('#set-bio').disabled = !bioReady() && !bioOn();
    $('#set-bio-note').textContent = inDesktop ? (bioReady() || bioOn() ? 'Face, fingerprint or PIN' : 'Set up Windows Hello in Windows Settings > Accounts first')
      : inIOS ? (bioReady() || bioOn() ? 'Kept in this iPad\'s Keychain' : 'Set up Face ID in the iPad\'s settings first')
      : bioReady() || bioOn() ? 'Or your phone\'s screen lock' : 'Set up a fingerprint or screen lock in the phone\'s settings first';
    $('#set-autodetect').checked = settings.autodetect;
    $('#set-autolock').value = String(settings.autolock);
    $('#set-clear').value = String(settings.clear);
    $('#set-changepw').disabled = $('#set-export').disabled = !vault.key;
    $('#set-import').closest('label').style.opacity = vault.key ? 1 : .5;
    $('#set-import').disabled = !vault.key;
    const o = location.origin;
    $$('code.copyable').forEach(c => { c.textContent = o + c.dataset.url; });
    $('#cli-mac').textContent =
`# send this Mac's clipboard (Linux: replace pbpaste with  wl-paste  or  xclip -o -sel clip)
pbpaste | curl -s -X POST -H 'X-Clipvault: 1' -H 'X-Device: Mac' -H 'Content-Type: text/plain; charset=utf-8' --data-binary @- ${o}/api/clips

# put the latest clip on this Mac's clipboard (Linux: wl-copy / xclip -sel clip)
curl -s ${o}/api/clips/latest.txt | pbcopy

# send a file or screenshot
curl -s -X POST -H 'X-Clipvault: 1' -H 'Content-Type: image/png' -H 'X-Filename: shot.png' --data-binary @shot.png ${o}/api/clips`;
    $('#cli-win').textContent =
`# send this PC's clipboard
Invoke-RestMethod -Method Post -Uri ${o}/api/clips -Headers @{'X-Clipvault'='1';'X-Device'='Laptop'} -ContentType 'text/plain; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes((Get-Clipboard -Raw)))

# put the latest clip on this PC's clipboard
(Invoke-WebRequest ${o}/api/clips/latest.txt -UseBasicParsing).Content | Set-Clipboard`;
    $('#helper-howto').textContent =
`WINDOWS
1. Download the Windows installer (clipvault-setup.cmd).
2. Double-click it. If Windows shows "Windows protected your PC", click More info > Run anyway
   (it is your own file, just not from the Microsoft Store).
3. A window shows "Done. Clipvault sync is running in the background". Close it. That's all:
   it runs hidden and starts every time you log in.
   Problems? The window stays open and shows the reason; a log is in %LOCALAPPDATA%\\Clipvault\\sync.log
   Remove it later: in a command prompt run  clipvault-setup.cmd uninstall

MAC / LINUX
1. Download the Mac / Linux script.
2. In Terminal:  bash ~/Downloads/clipvault-sync.sh
   Done: it installs itself, runs in the background and starts at every login.
   Remove it later:  bash ~/.clipvault/clipvault-sync.sh --uninstall

Tailscale must be on. The laptop shows up under its computer name.`;
    d.showModal();
  });
  d.addEventListener('click', e => { const c = e.target.closest('code.copyable'); if (c) writeText(c.textContent).then(() => toast('Copied')); });
  d.addEventListener('close', () => {
    const name = $('#set-device').value.trim().slice(0, 40);
    if (name && name !== device && !appDevice) { device = name; store.set('device', device); $('#device-btn').textContent = device; connect(); pushSub().then(s => s && pushSave(s)).catch(() => {}); }
    settings.autocopy = $('#set-autocopy').checked;
    settings.lockOnLeave = $('#set-leave').checked;
    settings.autodetect = $('#set-autodetect').checked;
    renderAutoBanner();
    settings.autolock = +$('#set-autolock').value;
    settings.clear = +$('#set-clear').value;
    settings.relaySecrets = $('#set-relay').checked;
    saveSettings();
    if (vault.key) $('#autolock-note').textContent = `Locks after ${settings.autolock} min idle`;
  });
  $('#device-btn').addEventListener('click', async () => {
    if (appDevice) {   // the app owns the name
      if (inApp) return window.ClipvaultApp.openSettings();
      return toast('Rename this PC from the Clipvault tray icon: right-click → Device name…', { ms: 4000 });
    }
    const name = await ask('Name this device', 'Shown on clips you send and in the online list.', { input: device, ok: 'Save' });
    if (name && name.trim()) { device = name.trim().slice(0, 40); store.set('device', device); $('#device-btn').textContent = device; connect(); }
  });

  $('#auto-restart').addEventListener('click', () => {
    window.ClipvaultApp.autoSendRestart();
    toast('Restarting. If Android asks about device logs, choose Allow. Then press Home once and come back.', { ms: 8000 });
    setTimeout(renderAutoSend, 1500);
  });
  $('#auto-overlay').addEventListener('click', () => window.ClipvaultApp.openOverlaySettings());
  $('#auto-refresh').addEventListener('click', renderAutoSend);
  $('#auto-sens').addEventListener('change', e => {
    window.ClipvaultApp.setSendSensitive(e.target.checked);
    toast(e.target.checked ? 'Copied passwords are now sent too' : 'Copied passwords stay on this phone');
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#settings').open) renderAutoSend(); });

  $('#set-pk').addEventListener('change', async e => {
    const box = e.target;
    if (!box.checked) { store.set(PK_KEY, null); return toast(`${pkName} unlock is off on this device`); }
    box.checked = false;
    const pw = await ask('Master password', `Enter the master password once to turn on ${pkName} unlock on this device.`, { input: '', ok: 'Continue' });
    if (!pw) return;
    try {
      const meta = (await api('/api/vault')).meta;
      const raw = await deriveRaw(pw, meta.salt, meta.iterations);
      if (!(await checkKey(await keyFromRaw(raw), meta))) return toast('Wrong master password', { bad: true });
      await pkEnroll(raw);
      box.checked = true;
    } catch (err) { if (!pkCancelled(err)) toast('Could not turn it on: ' + pkError(err), { bad: true }); }
  });
  $('#push-on').addEventListener('click', async () => {
    try { await pushEnable(); toast('Notifications are on'); } catch (err) { toast(err.message, { bad: true, ms: 6000 }); }
    renderPush();
  });
  $('#push-off').addEventListener('click', async () => { await pushDisable().catch(() => {}); toast('Notifications are off for this device'); renderPush(); });
  $('#push-test').addEventListener('click', async () => {
    const sub = await pushSub().catch(() => null);
    if (!sub) return renderPush();
    try { await api('/api/push/test', { method: 'POST', body: { endpoint: sub.endpoint } }); toast('Test sent: it should appear in a few seconds'); }
    catch (err) { toast('The test did not go through: ' + err.message, { bad: true }); }
  });
  $('#push-prev').addEventListener('change', async e => {
    settings.pushPreviews = e.target.checked; saveSettings();
    const sub = await pushSub().catch(() => null);
    if (sub) pushSave(sub).catch(() => {});
  });
  $('#set-keys').addEventListener('click', () => { d.close(); showShortcuts(); });

  // change master password
  $('#set-app').addEventListener('click', () => { d.close(); window.ClipvaultApp.openSettings(); });
  $('#set-ai-open').addEventListener('click', () => { d.close(); showView('vault'); $('#ai-btn').click(); });
  $('#set-bio').addEventListener('change', async e => {
    const box = e.target;
    if (!box.checked) { bioDisable(); return toast(inDesktop ? 'Windows Hello unlock is off' : 'Fingerprint unlock is off'); }
    box.checked = false;
    const pw = await ask('Master password', `Enter the master password once to turn on ${inDesktop ? 'Windows Hello' : 'fingerprint / screen lock'} unlock.`, { input: '', ok: 'Continue' });
    if (!pw) return;
    try {
      const meta = (await api('/api/vault')).meta;
      const raw = await deriveRaw(pw, meta.salt, meta.iterations);
      if (!(await checkKey(await keyFromRaw(raw), meta))) return toast('Wrong master password', { bad: true });
      await bioEnroll(raw);
      box.checked = true;
    } catch (err) { if (err.message !== 'cancelled') toast('Could not turn it on: ' + err.message, { bad: true }); }
  });
  $('#set-changepw').addEventListener('click', () => { d.close(); $('#cp-err').hidden = true; $('#changepw-form').reset(); $('#changepw').showModal(); });
  $('#changepw-form').addEventListener('submit', async e => {
    e.preventDefault();
    const err = m => { $('#cp-err').textContent = m; $('#cp-err').hidden = false; };
    const np = $('#cp-new').value;
    if (np.length < 10) return err('Use at least 10 characters');
    if (np !== $('#cp-new2').value) return err('The new passwords differ');
    const btn = e.submitter; btn.disabled = true; btn.textContent = 'Re-encrypting…';
    try {
      const fresh = await api('/api/vault');
      if (!(await unlockWith($('#cp-old').value, fresh.meta))) { err('Current password is wrong'); return; }
      const { key, meta } = await newKeyMaterial(np);
      const entries = [];
      for (const [id, ent] of vault.entries) { const { id: _, ...payload } = ent; entries.push({ id, ...(await seal(key, payload)) }); }
      vault.meta = { ...meta };
      await api('/api/vault/rekey', { method: 'POST', body: { ...meta, entries, old_check_ct: fresh.meta.check_ct } });
      vault.key = key;
      $('#changepw').close();
      if (bioOn()) bioDisable();
      store.set(PK_KEY, null);
      toast('Master password changed. Other devices will ask for it again.' + (inApp || inDesktop ? ` Turn ${bioName} unlock on again in Settings.` : ''), { ms: 4500 });
    } catch (ex) { err(ex.message); vault.meta = (await api('/api/vault')).meta; }
    finally { btn.disabled = false; btn.textContent = 'Change'; }
  });

  // export / import
  $('#set-export').addEventListener('click', async () => {
    const d = await api('/api/vault');
    const blob = new Blob([JSON.stringify({ format: 'clipvault-backup-v1', exported: new Date().toISOString(), meta: d.meta, entries: d.entries }, null, 1)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `clipvault-backup-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a); a.click(); a.remove();
    toast('Backup saved. It stays encrypted with the master password used today.', { ms: 4000 });
  });
  $('#set-import').addEventListener('change', async e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file || !vault.key) return;
    d.close();
    try {
      const data = JSON.parse(await file.text());
      if (data.format !== 'clipvault-backup-v1' || !data.meta) throw new Error('Not a Clipvault backup');
      const pw = await ask('Backup password', 'Enter the master password that was in use when this backup was made.', { input: '', ok: 'Import' });
      if (pw === null) return;
      const key = await unlockWith(pw, data.meta);
      if (!key) throw new Error('Wrong password for this backup');
      let n = 0;
      for (const en of data.entries) {
        const obj = JSON.parse(await open_(key, en.iv, en.ct));
        const sealed = await seal(vault.key, obj);
        await api('/api/vault/entries/' + en.id, { method: 'PUT', body: sealed });
        n++;
      }
      await refreshVault();
      toast(`Imported ${n} items`);
    } catch (ex) { toast(ex.message, { bad: true, ms: 4000 }); }
  });
  $('#ask-input').addEventListener('focus', () => { if (['Backup password', 'Master password'].includes($('#ask-title').textContent)) $('#ask-input').type = 'password'; });
}

// ================================================================= RECEIVED (Android and Windows apps)
// Photos and files the app downloaded from your other devices' clips. The app keeps them (and the folder they
// can be moved to); this page only shows them. Calls go through native.call(), answers come back via __cvRpc,
// and the app pushes its state through __cvNative('received', state) whenever something changes.
const native = (() => {
  let seq = 0;
  const waits = new Map();
  window.__cvRpc = (id, ok, data) => {
    const w = waits.get(id);
    if (!w) return;
    waits.delete(id);
    let v = data;
    if (typeof data === 'string') try { v = JSON.parse(data); } catch {}
    ok ? w.res(v) : w.rej(new Error(typeof v === 'string' ? v : 'Failed'));
  };
  return {
    // only app versions with the received-files store (Windows 1.0.8+, Android with the rpc bridge)
    ok: () => (inDesktop && !!(window.__cvDesk && (window.__cvDesk.received || window.__cvDesk.nearby))) || (inApp && typeof window.ClipvaultApp.rpc === 'function'),
    call(method, ...args) {
      return new Promise((res, rej) => {
        const id = 'r' + (++seq);
        waits.set(id, { res, rej });
        const a = JSON.stringify(args);
        try {
          if (inDesktop) window.chrome.webview.postMessage({ type: 'rpc', id, method, args: a });
          else window.ClipvaultApp.rpc(id, method, a);
        } catch (e) { waits.delete(id); rej(e); }
      });
    },
  };
})();
let rc = null;
window.__cvNative = (event, data) => {
  if (event !== 'received' && event !== 'nearby') return;   // 'nearby': app versions from before 1.14
  try { rc = typeof data === 'string' ? JSON.parse(data) : data; } catch { return; }
  renderReceived();
};
const RC_FILE = '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';
const rcCall = (method, ...args) => native.call(method, ...args).catch(e => { toast(e.message, { bad: true, ms: 4000 }); return null; });
function untilText(ms) {
  if (!ms) return 'kept';
  const s = Math.round((ms - Date.now()) / 1000);
  if (s <= 0) return 'deleting';
  return 'deleted in ' + (s < 3600 ? Math.max(1, Math.round(s / 60)) + ' min' : s < 172800 ? Math.round(s / 3600) + ' h' : Math.round(s / 86400) + ' days');
}
function initReceived() {
  if (!native.ok()) return;
  // The Received tab (from the Nearby days) is no longer shown; received files still go where the app puts them.
  $('#rc-automove').addEventListener('change', e => rcCall('set', 'autoMove', e.target.checked));
  $('#rc-folder-pick').addEventListener('click', () => rcCall('pickFolder'));
  native.call('state').then(st => { rc = st; renderReceived(); }).catch(() => {});
  setInterval(() => { if (currentView === 'received' && !document.hidden) renderReceived(); }, 30000);
}
function receivedShown() { if (native.ok()) native.call('state').then(st => { rc = st; renderReceived(); }).catch(() => {}); }
function renderReceived() {
  if (!rc) return;
  const rec = rc.received || [];
  const st = rc.settings || {};
  $('#rc-note').textContent = rec.length
    ? `Photos and files from your other devices. They are deleted together with their clip (after 1 day unless pinned) unless you move them to ${st.folder || 'your folder'}.`
    : 'Nothing received yet. Photos and files from your other devices show up here.';
  const win = rc.platform === 'windows';
  $('#rc-list').replaceChildren(...rec.map(r => h('li', { class: 'rc-item' }, h('span', { class: 'rc-ic', html: RC_FILE }),
    h('div', { class: 'rc-tx' }, h('b', { text: r.name }), h('small', { text: [r.files > 1 ? `${r.files} files` : null, fmtSize(r.size), 'from ' + r.from, ago(r.at), untilText(r.expires)].filter(Boolean).join(' · ') })),
    h('div', { class: 'rc-acts' },
      h('button', { class: 'btn ghost sm', text: 'Open', onclick: () => rcCall('open', r.id) }),
      win ? h('button', { class: 'btn ghost sm', text: 'Show', onclick: () => rcCall('reveal', r.id) }) : h('button', { class: 'btn ghost sm', text: 'Share', onclick: () => rcCall('share', r.id) }),
      h('button', { class: 'btn sm', text: 'Move', title: 'Move to ' + (st.folder || 'your folder') + ' (kept for good)', onclick: async () => { if (await rcCall('move', r.id)) toast('Moved to ' + (st.folder || 'your folder')); } }),
      h('button', { class: 'icon-btn sm', html: I.trash, title: 'Delete', 'aria-label': 'Delete', onclick: () => rcCall('delete', r.id) })))));
  $('#rc-folder').textContent = st.folder || '';
  $('#rc-automove').checked = !!st.autoMove;
}

// ---------------------------------------------------------------- views + keys
let currentView = 'clip';
function showView(v) {
  currentView = v;
  $$('.tabs [role=tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.view === v)));
  $$('.view').forEach(s => s.classList.toggle('on', s.id === 'view-' + v));
  store.set('view', v);
  if (v === 'vault') { if (vault.key) renderVault(); else showVaultGate(); }
  if (v === 'received') receivedShown();
  if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v);
}
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return;
  const typing = e.target.closest && e.target.closest('input, textarea, select');
  if (e.key === '/' && !typing) { e.preventDefault(); (currentView === 'vault' && vault.key ? $('#vault-search') : $('#clip-search')).focus(); }
  if (e.key === 'Escape') { $('#vault-open').classList.remove('show-detail'); if (typing) e.target.blur(); }
  if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'k') { e.preventDefault(); (currentView === 'vault' && vault.key ? $('#vault-search') : $('#clip-search')).focus(); }
    else if (k === '1') { e.preventDefault(); showView('clip'); }
    else if (k === '2') { e.preventDefault(); showView('vault'); }
    else if (k === '3' && !$('#tab-received').hidden) { e.preventDefault(); showView('received'); }
    else if (k === 'l' && vault.key) { e.preventDefault(); lockVault('Vault locked'); }
    else if (k === 'n' && currentView === 'vault' && vault.key) { e.preventDefault(); openEditor(null); }
    else if (k === '/') { e.preventDefault(); showShortcuts(); }
  }
  if (e.key === '?' && !typing) { e.preventDefault(); showShortcuts(); }
  if (!typing && e.altKey && e.key === '1') showView('clip');
  if (!typing && e.altKey && e.key === '2') showView('vault');
});

async function init() {
  const startHash = location.hash;
  $('#device-btn').textContent = device;
  if (!store.get('device', null)) store.set('device', device);
  $$('.tabs [role=tab]').forEach(b => b.addEventListener('click', () => showView(b.dataset.view)));
  initClipboard();
  initVault();
  initSettings();
  initBroker();
  initReceived();
  let wanted = location.hash === '#vault' ? 'vault' : location.hash === '#clip' ? 'clip' : location.hash === '#received' ? 'received' : store.get('view', 'clip');
  if (!['clip', 'vault', 'received'].includes(wanted) || (wanted === 'received' && $('#tab-received').hidden)) wanted = 'clip';
  showView(wanted);
  await loadVaultMeta();
  connect();
  if (startHash.startsWith('#clip=')) openTarget(startHash);
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
    if (e.data && e.data.type === 'open') { try { openTarget(new URL(e.data.url).hash); } catch {} }
  });
  // keep this device's notification settings (name, previews) current on the server
  if (pushSupported() && Notification.permission === 'granted') pushSub().then(s => s && pushSave(s)).catch(() => {});
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}
init();

$('#set-public').addEventListener('change', async e => {
  const want = e.target.checked;
  e.target.disabled = true;
  try { await api('/api/public', { method: 'PUT', body: { on: want } }); toast(want ? 'Public page is ON' : 'Public page is OFF and emptied'); }
  catch (err) { toast(err.message, { bad: true }); }
  await loadPublic();
});
loadPublic();
