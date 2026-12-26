import * as ort from './ort/ort.webgpu.min.mjs';
import { Voices, Enhancer, Speech } from './dsp.js';

// One thread for each network in the extension.
ort.env.wasm.wasmPaths = new URL('./ort/', import.meta.url).href;
// threads inside a network need cross-origin isolation (the web page and the program have it, the extension cannot)
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(/Android|iPhone|iPad/.test(navigator.userAgent) ? 4 : 8, (navigator.hardwareConcurrency || 2) - 1)) : 1;
ort.env.logLevel = 'error';
const file = async n => new Uint8Array(await (await fetch(new URL('./models/' + n, import.meta.url))).arrayBuffer());

const WASM = 28747738, MODEL = 19748598;

// The two large files, fetched here so that the page can show how far it is.
async function engineFiles(progress) {
  const list = [['./ort/ort-wasm-simd-threaded.asyncify.wasm', WASM], ['./models/voices.onnx', MODEL]], out = [];
  const total = WASM + MODEL;
  let got = 0;
  for (const [name, size] of list) {
    const r = await fetch(new URL(name, import.meta.url));
    if (!r.ok) throw new Error('تعذر جلب المحرك. تأكد من الإنترنت.');
    const reader = r.body.getReader(), data = new Uint8Array(size);
    let at = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      data.set(value, at); at += value.length; got += value.length;
      progress(Math.min(1, got / total));
    }
    out.push(data.subarray(0, at));
  }
  return out;
}

export async function loadVoices(frames = 128, progress) {
  let net;
  if (progress) [ort.env.wasm.wasmBinary, net] = await engineFiles(progress);
  else net = await file('voices.onnx');
  let session, gpu = false;
  if (navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null)) {
    try { session = await ort.InferenceSession.create(net, { executionProviders: ['webgpu'] }); gpu = true; } catch (e) { console.warn(e); }
  }
  if (!session) session = await ort.InferenceSession.create(net, { executionProviders: ['wasm'] });
  return { voices: new Voices(ort, session, frames), gpu };
}

export async function loadSpeech() {
  const meta = await (await fetch(new URL('./models/full.json', import.meta.url))).json();
  const session = await ort.InferenceSession.create(await file('full.onnx'), { executionProviders: ['wasm'] });
  return new Speech(new Enhancer(ort, session, meta), meta);
}
