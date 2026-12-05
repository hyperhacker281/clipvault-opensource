'use strict';
(() => {
  const $ = s => document.querySelector(s);
  let csrf = '';
  const MAX_FILE = 25 * 1024 * 1024;

  const h = (tag, props = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    el.append(...kids.filter(Boolean));
    return el;
  };
  const size = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  const ago = t => { const s = Math.max(0, (Date.now() - t) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : s < 86400 ? Math.floor(s / 3600) + ' h ago' : Math.floor(s / 86400) + ' d ago'; };
  const left = t => { const s = (t - Date.now()) / 1000; return s < 3600 ? Math.max(1, Math.ceil(s / 60)) + ' min left' : s < 86400 ? Math.ceil(s / 3600) + ' h left' : Math.ceil(s / 86400) + ' d left'; };

  async function api(path, opts = {}) {
    const headers = { 'X-Share': '1', ...(opts.headers || {}) };
    if (csrf) headers['X-CSRF'] = csrf;
    const r = await fetch(path, { credentials: 'same-origin', ...opts, headers });
    let data = null;
    try { data = await r.json(); } catch { /* none */ }
    if (r.status === 401 && path !== '/api/login') { show(false); throw new Error('Signed out'); }
    if (!r.ok) throw new Error((data && data.error) || 'Something went wrong');
    return data;
  }
  function show(authed) { $('#login').hidden = authed; $('#app').hidden = !authed; if (!authed) $('#pw').focus(); }

  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); const old = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = old; }, 1200); }
    catch { /* clipboard blocked */ }
  }

  async function load() {
    const { items } = await api('/api/items');
    $('#empty').hidden = items.length > 0;
    $('#items').replaceChildren(...items.map(it => {
      const top = h('div', { class: 'top' }, h('span', { text: it.source === 'in' ? 'You sent' : 'From Clipvault' }), h('span', { text: '· ' + ago(it.created_at) }), h('span', { text: '· ' + left(it.expires_at) }));
      const acts = h('div', { class: 'acts' });
      let body;
      if (it.kind === 'text') {
        body = h('pre', { text: it.text });
        acts.append(h('button', { type: 'button', text: 'Copy', onclick: e => copy(it.text, e.currentTarget) }));
      } else {
        body = h('div', {}, it.kind === 'image' ? h('img', { src: `/api/items/${it.id}/raw`, alt: it.name || 'Image', loading: 'lazy' }) : null,
          h('div', { class: 'name', text: it.name || 'file' }), h('div', { class: 'hint', text: size(it.size) }));
        acts.append(h('a', { class: 'btn primary', href: `/api/items/${it.id}/raw?download`, text: 'Download' }));
      }
      acts.append(h('button', { type: 'button', class: 'ghost', text: 'Delete', onclick: async () => { try { await api(`/api/items/${it.id}`, { method: 'DELETE' }); load(); } catch (e) { say(e.message, 'bad'); } } }));
      return h('li', { class: 'item' }, top, body, acts);
    }));
  }
  function say(msg, cls = '') { const el = $('#drop-msg'); el.textContent = msg; el.className = cls; }

  async function sendFiles(files) {
    let ok = 0;
    for (const f of files) {
      if (f.size > MAX_FILE) { say(`“${f.name}” is over 25 MB.`, 'bad'); continue; }
      if (!f.size) { say(`“${f.name}” is empty.`, 'bad'); continue; }
      say(`Sending “${f.name}”…`);
      try { await api('/api/drop', { method: 'POST', headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) }, body: f }); ok += 1; }
      catch (e) { say(e.message, 'bad'); return; }
    }
    if (ok) { say(ok === 1 ? 'Sent.' : `Sent ${ok} files.`, 'ok'); load(); }
  }

  $('#login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('#login-msg'); msg.textContent = ''; msg.className = '';
    try {
      const r = await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('#pw').value }) });
      csrf = r.csrf; $('#pw').value = ''; show(true); load(); startRefresh();
    } catch (err) { msg.textContent = err.message; msg.className = 'bad'; $('#pw').value = ''; }
  });
  $('#logout').addEventListener('click', async () => { try { await api('/api/logout', { method: 'POST' }); } catch { /* already out */ } csrf = ''; show(false); });
  $('#drop-send').addEventListener('click', async () => {
    const t = $('#drop-text').value;
    if (!t.trim()) return say('Type something first.', 'bad');
    try { await api('/api/drop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t }) }); $('#drop-text').value = ''; say('Sent.', 'ok'); load(); }
    catch (e) { say(e.message, 'bad'); }
  });
  $('#drop-file').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; sendFiles(f); });
  const zone = $('#zone');
  for (const ev of ['dragenter', 'dragover']) zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.add('over'); });
  for (const ev of ['dragleave', 'drop']) zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.remove('over'); });
  zone.addEventListener('drop', e => sendFiles([...e.dataTransfer.files]));
  document.addEventListener('paste', e => { if (e.target.tagName === 'TEXTAREA' || $('#app').hidden) return; const f = [...(e.clipboardData ? e.clipboardData.files : [])]; if (f.length) sendFiles(f); });

  let timer = null;
  function startRefresh() { if (!timer) timer = setInterval(() => { if (!document.hidden && !$('#app').hidden) load().catch(() => {}); }, 15000); }

  (async () => {
    try { const s = await (await fetch('/api/session', { credentials: 'same-origin', headers: { 'X-Share': '1' } })).json(); if (s.authed) { csrf = s.csrf; show(true); load(); startRefresh(); return; } } catch { /* show login */ }
    show(false);
  })();
})();
