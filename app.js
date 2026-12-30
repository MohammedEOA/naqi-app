import { FILES, MEGABYTES } from './files.js';

const $ = id => document.getElementById(id);
const make = (tag, props) => Object.assign(document.createElement(tag), props);
// a file name keeps its own direction inside an Arabic line
const named = (tag, before, name, after = '') => { const e = make(tag); e.append(before, make('bdi', { textContent: name }), after); return e; };
const website = location.hostname !== '127.0.0.1'; // otherwise it is the Windows program
const TITLE = document.title;
let chosen = [], worker = null, busy = false, stop = null, lock = null, urls = [];

// ---- the person keeps the page for use without a connection (the website only)
// A service worker serves what was kept, and gives the page the headers that let the engine use several processor cores.
const CACHE = 'naqi-web-2'; // the same name as in coi.js; a new one only when a large file changes

async function missing() {
  const cache = await caches.open(CACHE), out = [];
  for (const f of Object.keys(FILES)) if (!await cache.match(new URL(f, location.href))) out.push(f);
  return out;
}

async function keep(updating) {
  const bar = $('keepbar'), note = $('keepnote'), button = $('keep');
  button.hidden = true; bar.hidden = false;
  let held;
  try { held = await navigator.wakeLock?.request('screen'); } catch {}
  try {
    navigator.storage?.persist?.();
    // the small files first: a copy that stops half way still opens, with all of its own code
    const cache = await caches.open(CACHE), left = (await missing()).sort((a, b) => FILES[a] - FILES[b]);
    const total = Object.values(FILES).reduce((a, b) => a + b, 0);
    let got = total - left.reduce((a, f) => a + FILES[f], 0);
    const show = () => {
      const done = Math.min(0.99, got / total);
      bar.value = done; note.textContent = `${updating ? 'يحفظ التحديث' : 'يحفظ'}… ${Math.floor(done * 100)}% — أبقِ الصفحة مفتوحة.`;
    };
    show();
    for (const f of left) {
      const url = new URL(f, location.href), r = await fetch(url, { cache: 'no-cache' });
      if (!r.ok) throw new Error(r.status);
      const reader = r.body.getReader(), parts = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value); got += value.length; show();
      }
      await cache.put(url, new Response(new Blob(parts), { headers: { 'content-type': r.headers.get('content-type') || '' } }));
    }
    kept();
  } catch {
    button.hidden = false; button.textContent = 'أكمل الحفظ'; bar.hidden = true;
    note.textContent = 'توقف الحفظ. تأكد من الإنترنت ومساحة الجهاز ثم اضغط مرة أخرى؛ ما حُفظ لا يُعاد تنزيله.';
  }
  held?.release();
}

function kept() {
  $('keep').hidden = $('keepbar').hidden = true;
  $('keepnote').textContent = '✓ الصفحة محفوظة وتعمل دون إنترنت. أضفها إلى المفضلة.';
}

// A saved page opened again with a connection takes all of its own small files anew (an unchanged one costs next to
// nothing), so that no old one stays beside a new one: without a connection such a mixture does not work.
async function refresh() {
  const cache = await caches.open(CACHE);
  await Promise.all(Object.keys(FILES).filter(f => !/\.(wasm|onnx)$/.test(f)).map(async f => {
    const url = new URL(f, location.href), r = await fetch(url, { cache: 'no-cache' });
    if (r.ok) await cache.put(url, r);
  }));
}

// ---- choosing
const mode = () => document.querySelector('input[name=mode]:checked').value;
const note = () => { $('modenote').hidden = mode() !== 'speech'; };
for (const r of document.querySelectorAll('input[name=mode]')) r.onchange = () => { note(); try { localStorage.naqiMode = mode(); } catch {} };
try { if (localStorage.naqiMode === 'speech') document.querySelector('input[value=speech]').checked = true; } catch {}
note();

const count = n => n === 1 ? 'ملف واحد' : n === 2 ? 'ملفان' : n <= 10 ? `${n} ملفات` : `${n} ملفًا`;

function pick(list) {
  if (busy) return;
  const items = [...list].filter(f => f && f.size).map(f => f instanceof Blob ? { name: f.name, size: f.size, blob: f } : f);
  if (!items.length) return;
  chosen = items;
  $('name').textContent = items.length === 1 ? items[0].name : count(items.length);
  $('chosen').replaceChildren(...items.map(i => named('li', '', i.name)));
  $('chosen').hidden = items.length < 2;
  $('go').hidden = false;
  $('error').textContent = '';
}
$('file').onchange = () => pick($('file').files);
for (const e of ['dragover', 'dragenter']) addEventListener(e, v => { v.preventDefault(); $('drop').classList.add('over'); });
for (const e of ['dragleave', 'drop']) addEventListener(e, v => { v.preventDefault(); $('drop').classList.remove('over'); });
addEventListener('drop', e => pick(e.dataTransfer.files));
addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });

// ---- working
const clock = s => s > 90 ? `${Math.round(s / 60)} دقيقة` : `${Math.max(5, Math.round(s / 5) * 5)} ثانية`;
const plainName = n => n.replace(/\.[^.]*$/, '') + ' - نقي';
const hold = async () => { try { lock = await navigator.wakeLock?.request('screen'); } catch {} };
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { document.title = TITLE; if (busy) hold(); } });
const clearStored = async () => { try { await (await navigator.storage.getDirectory()).removeEntry('naqi-out', { recursive: true }); } catch {} };

function run(item, how, handle) {
  worker ||= new Worker('clean.js', { type: 'module' });
  return new Promise((ok, no) => {
    stop = no;
    worker.onerror = e => { console.warn(e.message); no(new Error('تعذر تشغيل المحرك.')); };
    worker.onmessage = ({ data: m }) => {
      if (m.kind === 'load') {
        $('step').textContent = m.done < 1 ? 'يجلب محرك العزل…' : 'يشغّل المحرك… قد يستغرق لحظات.';
        if (m.done < 1) { $('bar').value = m.done; $('left').textContent = `${Math.floor(m.done * 100)}%`; }
        else { $('bar').removeAttribute('value'); $('left').textContent = ''; }
      }
      if (m.kind === 'step') { $('step').textContent = m.text; $('bar').removeAttribute('value'); $('left').textContent = ''; }
      if (m.kind === 'progress') {
        $('bar').value = m.done;
        $('left').textContent = `${Math.floor(m.done * 100)}%` + (m.left ? `، بقي نحو ${clock(m.left)}` : '');
      }
      if (m.kind === 'error') no(new Error(m.text));
      if (m.kind === 'done') ok(m);
    };
    worker.postMessage({ item, handle, mode: how, outName: plainName(item.name) });
  });
}

function end() {
  worker?.terminate(); worker = null; busy = false; stop = null;
  lock?.release(); lock = null;
  $('work').hidden = true; $('drop').hidden = $('modes').hidden = false;
}

async function start() {
  if (busy || !chosen.length) return;
  const items = chosen, how = mode();
  // A very large file is written straight to the disk, where the browser can ask the person for a place.
  let handle = null;
  if (items.length === 1 && items[0].size > 1.2e9 && window.showSaveFilePicker && navigator.userActivation?.isActive) {
    try { handle = await showSaveFilePicker({ suggestedName: plainName(items[0].name) + (/\.webm$/i.test(items[0].name) ? '.webm' : '.mp4') }); } catch { return; }
  }
  busy = true;
  $('go').hidden = $('drop').hidden = $('chosen').hidden = $('modes').hidden = true;
  $('work').hidden = false; $('error').textContent = '';
  for (const u of urls) URL.revokeObjectURL(u);
  urls = []; $('results').replaceChildren();
  await clearStored();
  hold();
  for (let i = 0; i < items.length && busy; i++) {
    $('which').replaceChildren(items.length > 1 ? `الملف ${i + 1} من ${items.length}: ` : '', make('bdi', { textContent: items[i].name }));
    $('step').textContent = ''; $('left').textContent = ''; $('bar').removeAttribute('value');
    try { show(items[i], await run(items[i], how, handle)); }
    catch (e) {
      if (!busy) break; // cancelled
      failed(items[i], e.message);
      worker?.terminate(); worker = null; // a fresh engine for the next one
    }
  }
  const finished = busy;
  end();
  if (finished) {
    chosen = []; $('file').value = ''; $('name').textContent = 'اختر ملفًا آخر';
    if (document.hidden) document.title = '✓ تم — نقي';
    navigator.vibrate?.(200);
  } else { $('go').hidden = false; $('chosen').hidden = items.length < 2; }
}

function failed(item, text) {
  const a = make('article');
  a.append(named('p', '', item.name), make('p', { className: 'bad', textContent: 'لم تكتمل معالجته. ' + text }));
  $('results').append(a);
}

const address = blob => { const u = URL.createObjectURL(blob); urls.push(u); return u; };

function show(item, { blob, ext }) {
  const name = plainName(item.name) + '.' + ext, a = make('article');
  a.append(blob ? named('p', '✓ ', name) : named('p', '✓ حُفظ «', name, '» في المكان الذي اخترته.'));
  $('results').append(a);
  if (!blob) return;
  const result = address(blob);
  const player = make(blob.type.startsWith('audio') ? 'audio' : 'video', { controls: true, preload: 'metadata', src: result });
  const row = make('div', { className: 'row' });
  row.append(make('a', { className: 'btn', textContent: 'احفظ', href: result, download: name }));
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) row.append(make('button', {
    className: 'second', textContent: 'شارك',
    onclick: () => navigator.share({ files: [file] }).catch(e => { if (e.name !== 'AbortError') $('error').textContent = 'تعذرت المشاركة. احفظ الملف ثم شاركه.'; })
  }));
  // hear the difference: the same moment, before and after
  let original = null, before = false;
  const compare = make('button', { className: 'plain', textContent: 'استمع للأصل' });
  compare.onclick = () => {
    before = !before;
    original ||= item.url || address(item.blob);
    const at = player.currentTime, playing = !player.paused;
    player.src = before ? original : result;
    player.addEventListener('loadedmetadata', () => { player.currentTime = at; if (playing) player.play(); }, { once: true });
    compare.textContent = before ? 'عُد إلى النتيجة' : 'استمع للأصل';
  };
  a.append(player, row, compare);
}

$('go').onclick = start;
$('cancel').onclick = () => { if (!busy) return; busy = false; stop?.(new Error('cancel')); };

// ---- files that arrive by themselves: shared to the installed page, or opened with the Windows program
async function receive() {
  const q = new URLSearchParams(location.search);
  if (!q.has('shared') && !q.has('opened')) return;
  history.replaceState(null, '', location.pathname);
  let items = [];
  if (q.has('opened')) items = await (await fetch(`opened/${encodeURIComponent(q.get('opened'))}/list`)).json();
  else if (window.caches) {
    const cache = await caches.open('naqi-shared');
    for (const key of await cache.keys()) {
      const r = await cache.match(key), blob = await r.blob();
      items.push(new File([blob], decodeURIComponent(r.headers.get('x-name') || 'ملف'), { type: blob.type }));
    }
    await caches.delete('naqi-shared');
  }
  pick(items);
  start();
}

async function load() {
  await clearStored();
  if (website && 'serviceWorker' in navigator && window.caches) {
    try {
      await navigator.serviceWorker.register('coi.js');
      await navigator.serviceWorker.ready;
      if (!window.crossOriginIsolated && !sessionStorage.coi) { sessionStorage.coi = 1; location.reload(); return; }
      $('keeping').hidden = false;
      $('keep').textContent = `احفظها للعمل دون إنترنت (نحو ${MEGABYTES} ميجابايت)`;
      $('keep').onclick = () => keep(false);
      const left = await missing();
      if (!left.length) kept();
      // it was kept before and the page has changed since: complete the copy, or it would not open without a connection
      else if (!left.includes('models/voices.onnx')) keep(true);
      if (!left.includes('models/voices.onnx')) refresh().catch(() => {});
    } catch (e) { console.warn(e); }
  }
  receive().catch(e => { $('error').textContent = 'تعذر استلام الملف. اختره من هنا.'; console.warn(e); });
}
load();

// The browser offers installing when it is ready for it; the button passes that on.
let offer;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer = e; $('install').hidden = false; });
addEventListener('appinstalled', () => { $('install').hidden = true; });
$('install').onclick = async () => { $('install').hidden = true; await offer.prompt(); };

// the Windows program closes itself when its page is gone
if (!website) new Worker('ping.js');
