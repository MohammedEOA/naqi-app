import * as ort from './ort/ort.webgpu.min.mjs';
import { Voices, Enhancer, Speech } from './dsp.js';

// One thread for each network in the extension.
ort.env.wasm.wasmPaths = new URL('./ort/', import.meta.url).href;
// threads inside a network need cross-origin isolation (the web page and the program have it, the extension cannot)
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(/Android|iPhone|iPad/.test(navigator.userAgent) ? 4 : 8, (navigator.hardwareConcurrency || 2) - 1)) : 1;
ort.env.logLevel = 'error';
const file = async n => new Uint8Array(await (await fetch(new URL('./models/' + n, import.meta.url))).arrayBuffer());

export async function loadVoices(frames = 128) {
  const net = await file('voices.onnx');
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
