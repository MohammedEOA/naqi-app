const $ = id => document.getElementById(id);
let file, worker, url, busy = false;

// On the website: the person may keep the page for use without a connection. A service worker serves what was kept, and
// gives the page the headers that let the engine use several processor cores. The Windows program needs neither.
const CACHE = 'naqi-web-2'; // the same name as in coi.js; a new one whenever a large file changes
const FILES = {
  './': 3634,
  'app.js': 7141,
  'clean.js': 6755,
  'dsp.js': 13391,
  'load.js': 2426,
  'manifest.webmanifest': 644,
  'icon-192.png': 4185,
  'icon-512.png': 7463,
  'icon-maskable.png': 10372,
  'icon.png': 2782,
  'licences.txt': 18514,
  'vendor/mediabunny.min.mjs': 767157,
  'vendor/aac.mjs': 1132922,
  'ort/ort.webgpu.min.mjs': 70742,
  'ort/ort-wasm-simd-threaded.asyncify.mjs': 53457,
  'ort/ort-wasm-simd-threaded.asyncify.wasm': 28747738,
  'models/voices.onnx': 19748598,
};

async function missing() {
  const cache = await caches.open(CACHE), out = [];
  for (const f of Object.keys(FILES)) if (!await cache.match(new URL(f, location.href))) out.push(f);
  return out;
}

async function keep() {
  const bar = $('keepbar'), note = $('keepnote'), button = $('keep');
  button.hidden = true; bar.hidden = false;
  let lock;
  try { lock = await navigator.wakeLock?.request('screen'); } catch {}
  try {
    navigator.storage?.persist?.();
    const cache = await caches.open(CACHE), left = await missing();
    const total = Object.values(FILES).reduce((a, b) => a + b, 0);
    let got = total - left.reduce((a, f) => a + FILES[f], 0);
    const show = () => {
      const done = Math.min(0.99, got / total);
      bar.value = done; note.textContent = `يحفظ… ${Math.floor(done * 100)}% — أبقِ الصفحة مفتوحة.`;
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
  lock?.release();
}

function kept() {
  $('keep').hidden = $('keepbar').hidden = true;
  $('keepnote').textContent = '✓ الصفحة محفوظة وتعمل دون إنترنت. أضفها إلى المفضلة.';
}

if (location.hostname !== '127.0.0.1' && 'serviceWorker' in navigator && window.caches) {
  navigator.serviceWorker.register('coi.js').then(() => navigator.serviceWorker.ready).then(async () => {
    if (!window.crossOriginIsolated && !sessionStorage.coi) { sessionStorage.coi = 1; location.reload(); return; }
    $('keeping').hidden = false;
    $('keep').onclick = keep;
    if (!(await missing()).length) kept();
  }).catch(() => {});
}

// The browser offers installing when it is ready for it; the button passes that on.
let offer;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); offer = e; $('install').hidden = false; });
addEventListener('appinstalled', () => { $('install').hidden = true; });
$('install').onclick = async () => { $('install').hidden = true; await offer.prompt(); };

function pick(f) {
  if (!f || busy) return;
  file = f;
  $('name').textContent = f.name;
  $('go').hidden = false;
  $('error').textContent = '';
  $('result').hidden = true;
}
$('file').onchange = () => pick($('file').files[0]);
for (const e of ['dragover', 'dragenter']) addEventListener(e, v => { v.preventDefault(); $('drop').classList.add('over'); });
for (const e of ['dragleave', 'drop']) addEventListener(e, v => { v.preventDefault(); $('drop').classList.remove('over'); });
addEventListener('drop', e => pick(e.dataTransfer.files[0]));
addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });

const clock = s => s > 90 ? `${Math.round(s / 60)} دقيقة` : `${Math.max(5, Math.round(s / 5) * 5)} ثانية`;
const cleanName = ext => file.name.replace(/\.[^.]*$/, '') + ' - نقي.' + ext;

function reset() {
  worker?.terminate(); worker = null; busy = false;
  $('work').hidden = true; $('drop').hidden = false;
}

$('go').onclick = async () => {
  // A very large file is written straight to the disk, since it does not fit in memory.
  let handle = null;
  if (file.size > 1.2e9 && window.showSaveFilePicker) {
    try { handle = await showSaveFilePicker({ suggestedName: cleanName(/\.webm$/i.test(file.name) ? 'webm' : 'mp4') }); } catch { return; }
  }
  busy = true;
  $('go').hidden = $('result').hidden = $('drop').hidden = true;
  $('work').hidden = false; $('error').textContent = ''; $('left').textContent = '';
  $('bar').removeAttribute('value');
  worker = new Worker('clean.js', { type: 'module' });
  worker.onerror = e => fail(e.message || 'تعذر تشغيل المحرك.');
  worker.onmessage = ({ data: m }) => {
    if (m.kind === 'step') $('step').textContent = m.text;
    if (m.kind === 'load') {
      $('step').textContent = m.done < 1 ? 'يجلب محرك العزل…' : 'يشغّل المحرك… قد يستغرق لحظات.';
      if (m.done < 1) { $('bar').value = m.done; $('left').textContent = `${Math.floor(m.done * 100)}%`; }
      else { $('bar').removeAttribute('value'); $('left').textContent = ''; }
    }
    if (m.kind === 'step') { $('bar').removeAttribute('value'); $('left').textContent = ''; }
    if (m.kind === 'progress') {
      $('bar').value = m.done;
      $('left').textContent = `${Math.floor(m.done * 100)}%` + (m.left ? `، بقي نحو ${clock(m.left)}` : '');
    }
    if (m.kind === 'error') fail(m.text);
    if (m.kind === 'done') done(m);
  };
  worker.postMessage({ file, handle });
};

function fail(text) {
  reset();
  $('go').hidden = false;
  $('error').textContent = 'لم تكتمل المعالجة. ' + text;
}

function done({ blob, ext }) {
  reset();
  $('result').hidden = false;
  $('preview').textContent = '';
  if (url) URL.revokeObjectURL(url);
  $('save').hidden = !blob;
  $('ready').textContent = blob ? 'تم. شاهد النتيجة ثم احفظها.' : 'تم، وحُفظ الملف في المكان الذي اخترته.';
  if (!blob) return;
  url = URL.createObjectURL(blob);
  const player = document.createElement(blob.type.startsWith('audio') ? 'audio' : 'video');
  player.controls = true; player.src = url;
  $('preview').append(player);
  $('save').href = url; $('save').download = cleanName(ext);
}

$('cancel').onclick = () => { reset(); $('go').hidden = false; };
$('again').onclick = () => { $('result').hidden = true; $('file').value = ''; $('name').textContent = 'اختر ملفًا أو اسحبه إلى هنا'; file = null; };

// the Windows program closes itself when its page is gone
if (location.hostname === '127.0.0.1') { new Worker('ping.js'); }
