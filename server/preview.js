// File type detection and text extraction for previews. Node built-ins only.
'use strict';
const zlib = require('node:zlib');

const EXT_MIME = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml',
  ico: 'image/x-icon', tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation',
  zip: 'application/zip', json: 'application/json', xml: 'application/xml', csv: 'text/csv', tsv: 'text/tab-separated-values',
  txt: 'text/plain', md: 'text/markdown', log: 'text/plain', html: 'text/html', htm: 'text/html', rtf: 'application/rtf',
};
const TEXT_EXT = new Set(('txt md markdown csv tsv log json jsonl xml yaml yml ini conf cfg env toml properties sh bash zsh ps1 bat cmd py js mjs cjs ts tsx jsx ' +
  'html htm css scss sql c h cpp hpp cc java kt go rs rb php swift cs vb lua r pl dart gradle dockerfile makefile gitignore srt vtt tex rst').split(' '));

const ext = name => { const m = String(name || '').toLowerCase().match(/\.([a-z0-9]{1,12})$/); return m ? m[1] : ''; };

function sniff(buf) {
  const s = (a, b) => buf.subarray(a, b).toString('latin1');
  if (buf.length < 4) return null;
  if (s(0, 5) === '%PDF-') return 'application/pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (s(1, 4) === 'PNG') return 'image/png';
  if (s(0, 4) === 'GIF8') return 'image/gif';
  if (s(0, 2) === 'BM' && buf.length > 26) return 'image/bmp';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'image/webp';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WAVE') return 'audio/wav';
  if (s(0, 4) === 'OggS') return 'audio/ogg';
  if (s(0, 4) === 'fLaC') return 'audio/flac';
  if (s(0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm';
  if (s(4, 8) === 'ftyp') {
    const brand = s(8, 12);
    if (/^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(brand)) return 'image/heic';
    if (/^avi[fs]$/.test(brand)) return 'image/avif';
    if (brand === 'qt  ') return 'video/quicktime';
    if (/^M4A /.test(brand)) return 'audio/mp4';
    return 'video/mp4';
  }
  if (s(0, 4) === 'PK\x03\x04') return 'application/zip';
  return null;
}

function looksText(buf) {
  const head = buf.subarray(0, 8192);
  if (head.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(head.length < buf.length ? head.subarray(0, head.length - 4) : head); return true; }
  catch { return false; }
}

// ---------- minimal ZIP reader (central directory), with output size caps ----------
function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    out.set(buf.subarray(p + 46, p + 46 + nlen).toString('utf8'), { method, csize, usize, off });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}
function zipRead(buf, entries, name, cap = 8 * 1024 * 1024) {
  const e = entries.get(name);
  if (!e || e.off + 30 > buf.length || buf.readUInt32LE(e.off) !== 0x04034b50) return null;
  const start = e.off + 30 + buf.readUInt16LE(e.off + 26) + buf.readUInt16LE(e.off + 28);
  const data = buf.subarray(start, start + e.csize);
  try {
    if (e.method === 0) return data.subarray(0, cap).toString('utf8');
    if (e.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: cap }).toString('utf8');
  } catch { return null; }
  return null;
}
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');
const tidy = s => s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

function docxText(xml) {
  return tidy(unxml(xml.replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')));
}
function odfText(xml) {
  return tidy(unxml(xml.replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n').replace(/<\/text:(p|h)>/g, '\n').replace(/<[^>]+>/g, '')));
}
function colIndex(ref) { let n = 0; for (const c of ref.replace(/\d+/g, '')) n = n * 26 + c.charCodeAt(0) - 64; return n - 1; }
function xlsxTable(buf, entries) {
  const shared = [];
  const ss = zipRead(buf, entries, 'xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(unxml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
  const sheetName = [...entries.keys()].filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)))[0];
  const xml = sheetName && zipRead(buf, entries, sheetName);
  if (!xml) return '';
  const rows = [];
  for (const r of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= 200) break;
    const row = [];
    for (const c of r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], body = c[2] || '';
      const ref = (attrs.match(/r="([A-Z]+)\d+"/) || [])[1];
      const t = (attrs.match(/t="(\w+)"/) || [])[1];
      let v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
      if (t === 's' && v != null) v = shared[+v];
      else if (t === 'inlineStr') v = unxml([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join(''));
      else if (v != null) v = unxml(v);
      const i = ref ? colIndex(ref) : row.length;
      if (i < 30) row[i] = (v ?? '').replace(/[\t\n]/g, ' ');
    }
    rows.push(Array.from(row, x => x ?? '').join('\t'));
  }
  return rows.join('\n').trim();
}
function pptxText(buf, entries) {
  const slides = [...entries.keys()].filter(k => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)));
  const parts = [];
  slides.slice(0, 100).forEach((name, i) => {
    const xml = zipRead(buf, entries, name) || '';
    const paras = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)].map(p => unxml([...p[1].matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(t => t[1]).join(''))).filter(Boolean);
    parts.push(`── Slide ${i + 1} ──\n${paras.join('\n')}`);
  });
  return tidy(parts.join('\n\n'));
}

// Returns { mime, kind, preview, text } for an uploaded file.
//   preview: image | pdf | video | audio | text | table | doc | slides | none
function analyse(buf, declaredMime, filename) {
  const e = ext(filename);
  let mime = sniff(buf);
  const declared = (declaredMime || '').toLowerCase();
  if (!mime || mime === 'application/zip') mime = EXT_MIME[e] || (mime === 'application/zip' ? (declared && declared !== 'application/octet-stream' ? declared : mime) : null);
  if (!mime) mime = declared && declared !== 'application/octet-stream' ? declared : null;
  if (!mime && looksText(buf)) mime = 'text/plain';
  mime = mime || 'application/octet-stream';
  if (mime === 'image/jpg') mime = 'image/jpeg';

  let preview = 'none', text = null;
  if (mime.startsWith('image/') && mime !== 'image/tiff') preview = 'image';
  else if (mime === 'application/pdf') preview = 'pdf';
  else if (mime.startsWith('video/')) preview = 'video';
  else if (mime.startsWith('audio/')) preview = 'audio';
  else if (/officedocument|opendocument/.test(mime) || mime === 'application/zip') {
    const entries = zipEntries(buf);
    if (entries) {
      if (entries.has('word/document.xml')) { text = docxText(zipRead(buf, entries, 'word/document.xml') || ''); preview = 'doc'; }
      else if (entries.has('xl/workbook.xml')) { text = xlsxTable(buf, entries); preview = 'table'; }
      else if (entries.has('ppt/presentation.xml')) { text = pptxText(buf, entries); preview = 'slides'; }
      else if (entries.has('content.xml') && /opendocument/.test(mime)) { text = odfText(zipRead(buf, entries, 'content.xml') || ''); preview = 'doc'; }
    }
  } else if (mime.startsWith('text/') || /json|xml|yaml|javascript|x-sh|rtf/.test(mime) || TEXT_EXT.has(e) || looksText(buf)) {
    if (looksText(buf)) {
      text = buf.subarray(0, 200000).toString('utf8');
      preview = mime === 'text/csv' || mime === 'text/tab-separated-values' || e === 'csv' || e === 'tsv' ? 'table' : 'text';
      if (preview === 'table' && (mime === 'text/csv' || e === 'csv')) text = csvToTsv(text);
    }
  }
  if (text != null) text = text.slice(0, 200000);
  const kind = preview === 'image' ? 'image' : 'file';
  return { mime, kind, preview, text: text || null };
}

function csvToTsv(src) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < src.length && rows.length < 200; i++) {
    const c = src[i];
    if (q) { if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',' || c === ';' && !src.slice(0, 2000).includes(',')) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.slice(0, 30).map(x => x.replace(/[\t\n]/g, ' ')).join('\t')).join('\n');
}

// mime + preview type from a file name alone (for files inside a zip, without reading them)
function fromName(name) {
  const e = ext(name);
  const mime = EXT_MIME[e] || (TEXT_EXT.has(e) ? 'text/plain' : 'application/octet-stream');
  let preview = 'none';
  if (mime.startsWith('image/') && mime !== 'image/tiff') preview = 'image';
  else if (mime === 'application/pdf') preview = 'pdf';
  else if (mime.startsWith('video/')) preview = 'video';
  else if (mime.startsWith('audio/')) preview = 'audio';
  else if (e === 'docx' || e === 'odt') preview = 'doc';
  else if (e === 'xlsx' || e === 'csv' || e === 'tsv') preview = 'table';
  else if (e === 'pptx') preview = 'slides';
  else if (TEXT_EXT.has(e) || mime.startsWith('text/')) preview = 'text';
  return { mime, preview };
}

module.exports = { analyse, ext, fromName };
