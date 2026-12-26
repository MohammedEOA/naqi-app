const $ = id => document.getElementById(id);
let file, worker, url, busy = false;

// On the website: a service worker keeps the files for use without a connection, and gives the page the headers that
// let the engine use several processor cores. The Windows program needs neither.
if (location.hostname !== '127.0.0.1' && 'serviceWorker' in navigator) {
  const sw = navigator.serviceWorker;
  sw.onmessage = e => {
    $('offline').textContent = e.data.kept ? 'الصفحة محفوظة، وتعمل دون إنترنت. أضفها إلى المفضلة.' : 'لم تُحفظ للعمل دون إنترنت. أعد فتحها وأنت متصل.';
  };
  sw.register('coi.js').then(() => sw.ready).then(async r => {
    if (!window.crossOriginIsolated && !sessionStorage.coi) { sessionStorage.coi = 1; location.reload(); return; }
    $('offline').textContent = 'تُحفظ الصفحة للعمل دون إنترنت… أبقها مفتوحة.';
    r.active.postMessage('keep');
  }).catch(() => {});
}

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
