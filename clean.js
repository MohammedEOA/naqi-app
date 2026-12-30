// Worker: takes a video or sound file, keeps the picture as it is and replaces the sound with what is to be kept.
import * as mb from './vendor/mediabunny.min.mjs';
import { registerAacEncoder } from './vendor/aac.mjs';
import { RATE, Resampler } from './dsp.js';
import { fetchAll, loadVoices, setWasm } from './load.js';
import { Voice, SpeechOnly } from './recording.js';
import { FILES } from './files.js';

const say = (kind, more) => postMessage({ kind, ...more });
const WASM = 'ort/ort-wasm-simd-threaded.asyncify.wasm';
const phone = /Android|iPhone|iPad/.test(navigator.userAgent);

// The speech network lives in a worker of its own.
class SpeechClient {
  constructor() {
    this.waiting = new Map(); this.count = 0; this.has = new Set();
    this.worker = new Worker('speech-worker.js', { type: 'module' });
    this.worker.onmessage = ({ data }) => {
      const p = this.waiting.get(data.id); this.waiting.delete(data.id);
      data.error ? p.no(new Error(data.error)) : p.ok(data.w);
    };
    this.worker.onerror = e => { for (const p of this.waiting.values()) p.no(new Error(e.message || 'تعذر تشغيل المحرك.')); this.waiting.clear(); };
  }
  ask(message, transfer = []) {
    const id = ++this.count;
    return new Promise((ok, no) => { this.waiting.set(id, { ok, no }); this.worker.postMessage({ ...message, id }, transfer); });
  }
  push(l, r) { return this.ask({ kind: 'push', l, r }, [l.buffer, r.buffer]); }
}

let wasm, voices, speech;
const nets = {};

// Fetches only what this way of cleaning needs and has not fetched yet.
async function prepare(mode) {
  const model = mode === 'speech' ? 'full' : 'light', needVoices = mode !== 'speech';
  const want = [];
  if (!wasm) want.push(WASM);
  if (needVoices && !voices) want.push('models/voices.onnx');
  if (!nets[model]) want.push(`models/${model}.onnx`);
  let shown = -1;
  const got = want.length ? await fetchAll(want.map(n => ['./' + n, FILES[n]]), done => {
    if (Math.floor(done * 100) === shown) return;
    shown = Math.floor(done * 100);
    say('load', { done });
  }) : [];
  const data = Object.fromEntries(want.map((n, i) => [n, got[i]]));
  if (data[WASM]) wasm = data[WASM];
  if (data[`models/${model}.onnx`]) nets[model] = data[`models/${model}.onnx`];
  const forSpeech = wasm.slice(); // its own copy, before this worker's engine takes the other
  if (needVoices && !voices) {
    setWasm(wasm);
    voices = await loadVoices(phone || navigator.deviceMemory < 8 ? 256 : 512, data['models/voices.onnx']);
  }
  speech ||= new SpeechClient();
  const first = !speech.has.size;
  await speech.ask({ kind: 'start', model, net: speech.has.has(model) ? null : nets[model], wasm: first ? forSpeech : null });
  speech.has.add(model);
}

// Where the result is written: memory, the file the person chose, or for a large one the browser's own storage.
async function place(handle, name, size) {
  if (handle) return { target: new mb.StreamTarget(await handle.createWritable(), { chunked: true }), streamed: true, result: () => null };
  if (size > 200e6 && navigator.storage?.getDirectory) {
    try {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('naqi-out', { create: true });
      const file = await dir.getFileHandle(name, { create: true });
      return { target: new mb.StreamTarget(await file.createWritable(), { chunked: true }), streamed: true, result: () => file.getFile() };
    } catch (e) { console.warn(e); }
  }
  const target = new mb.BufferTarget();
  return { target, streamed: false, result: () => new Blob([target.buffer]) };
}

async function clean({ item, handle, mode, outName }) {
  say('step', { text: 'يقرأ الملف…' });
  const source = item.url ? new mb.UrlSource(new URL(item.url, location.href)) : new mb.BlobSource(item.blob);
  const input = new mb.Input({ formats: mb.ALL_FORMATS, source });
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
  if (!audio) throw new Error('لا يوجد صوت في هذا الملف.');
  if (!await audio.canDecode()) throw new Error('المتصفح لا يقرأ نوع الصوت في هذا الملف. جرّب كروم أو إيدج.');
  const vcodec = video && await video.getCodec();
  if (video && !vcodec) throw new Error('نوع الصورة في هذا الملف غير معروف.');
  const probe = new mb.Mp4OutputFormat({});
  const webm = !!vcodec && (vcodec === 'vp8' || !probe.getSupportedVideoCodecs().includes(vcodec));
  const acodec = webm ? 'opus' : 'aac';
  if (acodec === 'aac' && !await mb.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: RATE })) registerAacEncoder();

  say('step', { text: 'يجهّز المحرك…' });
  await prepare(mode);

  const ext = webm ? 'webm' : video ? 'mp4' : 'm4a';
  const out = await place(handle, outName + '.' + ext, item.size);
  const format = webm ? new mb.WebMOutputFormat() : new mb.Mp4OutputFormat(out.streamed ? { fastStart: false } : {});
  const output = new mb.Output({ format, target: out.target });
  const firstA = await audio.getFirstTimestamp(), firstV = video ? await video.getFirstTimestamp() : 0;
  const shift = Math.min(0, firstA, firstV);
  let vsource;
  if (video) {
    vsource = new mb.EncodedVideoPacketSource(vcodec);
    output.addVideoTrack(vsource, { rotation: await video.getRotation() });
  }
  const asource = new mb.AudioSampleSource({ codec: acodec, bitrate: mode === 'speech' ? 128000 : 192000 });
  output.addAudioTrack(asource);
  await output.start();

  // The picture is copied as it is, packet by packet.
  const copy = async () => {
    if (!video) return;
    const meta = { decoderConfig: await video.getDecoderConfig() };
    let first = true;
    for await (const p of new mb.EncodedPacketSink(video).packets()) {
      await vsource.add(shift ? p.clone({ timestamp: p.timestamp - shift }) : p, first ? meta : undefined);
      first = false;
    }
    vsource.close();
  };

  const sound = async () => {
    const rate = await audio.getSampleRate(), total = await audio.computeDuration() - firstA;
    let written = 0, read = 0;
    const began = performance.now();
    const write = async (l, r) => {
      const n = Math.min(l.length, Math.round(read * RATE / rate) - written); // not longer than what came in
      for (let at = 0; at < n; at += RATE) {
        const k = Math.min(RATE, n - at), data = new Float32Array(k * 2);
        data.set(l.subarray(at, at + k)); data.set(r.subarray(at, at + k), k);
        const s = new mb.AudioSample({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: RATE, timestamp: firstA - shift + written / RATE });
        await asource.add(s); s.close();
        written += k;
      }
      if (n <= 0) return;
      const done = Math.min(1, written / RATE / total), spent = (performance.now() - began) / 1000;
      say('progress', { done, left: done > 0.02 ? spent / done * (1 - done) : null });
    };
    const engine = mode === 'speech' ? new SpeechOnly(speech, write) : new Voice(voices.voices, speech, write);
    const same = rate === RATE, up = same ? null : [new Resampler(rate, RATE), new Resampler(rate, RATE)];

    // the engine takes the sound a second at a time
    const hold = [new Float32Array(rate), new Float32Array(rate)];
    let held = 0;
    const flush = async () => {
      if (!held) return;
      const l = hold[0].slice(0, held), r = hold[1].slice(0, held);
      held = 0;
      await engine.put(same ? l : up[0].push(l), same ? r : up[1].push(r));
    };
    const take = async (l, r) => {
      read += l.length;
      for (let at = 0; at < l.length; ) {
        const k = Math.min(l.length - at, rate - held);
        hold[0].set(l.subarray(at, at + k), held); hold[1].set(r.subarray(at, at + k), held);
        held += k; at += k;
        if (held === rate) await flush();
      }
    };

    say('step', { text: mode === 'speech' ? 'يعزل الكلام…' : 'يحذف الموسيقى…' });
    for await (const s of new mb.AudioSampleSink(audio).samples()) {
      // a hole in the sound stays a hole, so that what follows does not move away from the picture
      const gap = Math.round((s.timestamp - firstA) * rate) - read;
      if (gap > rate / 20 && gap < rate * 600) await take(new Float32Array(gap), new Float32Array(gap));
      const n = s.numberOfFrames, ch = [];
      for (let c = 0; c < Math.min(3, s.numberOfChannels); c++) { const x = new Float32Array(n); s.copyTo(x, { planeIndex: c, format: 'f32-planar' }); ch.push(x); }
      s.close();
      const l = ch[0], r = ch[1] || ch[0];
      if (ch[2]) for (let i = 0; i < n; i++) { l[i] = (l[i] + ch[2][i]) * 0.7; r[i] = (r[i] + ch[2][i]) * 0.7; } // the middle speaker of film sound
      await take(l, r);
    }
    await flush();
    if (!same) await engine.put(up[0].push(new Float32Array(200)), up[1].push(new Float32Array(200)));
    await engine.finish();
    asource.close();
  };

  await Promise.all([copy(), sound()]);
  await output.finalize();
  const type = (video ? 'video/' : 'audio/') + (webm ? 'webm' : 'mp4');
  const result = await out.result();
  say('done', { ext, blob: result && new Blob([result], { type }) });
}

// Errors from the libraries come in English: say what they mean in the person's language.
function meaning(err) {
  const text = String(err?.message || err);
  if (/[\u0600-\u06FF]/.test(text)) return text; // already one of ours
  console.warn(err);
  if (err?.name === 'QuotaExceededError' || /quota|no space/i.test(text)) return 'لا توجد في الجهاز مساحة كافية.';
  if (err instanceof RangeError || /memory|allocation/i.test(text)) return 'ذاكرة الجهاز لا تكفي لهذا الملف.';
  if (/unsupported or unrecognizable/i.test(text)) return 'هذا ليس ملف فيديو أو صوت يمكن قراءته.';
  if (/failed to fetch|network/i.test(text)) return 'تعذر جلب المحرك. تأكد من الإنترنت.';
  return 'خطأ غير متوقع: ' + text.slice(0, 120);
}
onmessage = ({ data }) => clean(data).catch(err => say('error', { text: meaning(err) }));
