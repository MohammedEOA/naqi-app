// Loads the engine and the networks; used by the web page, the Windows program and the Chrome extension.
import * as ort from './ort/ort.webgpu.min.mjs';
import { Voices, Enhancer, Speech } from './dsp.js';

ort.env.wasm.wasmPaths = new URL('./ort/', import.meta.url).href;
// Threads inside a network need cross-origin isolation: the web page and the Windows program have it, the extension cannot.
const phone = /Android|iPhone|iPad/.test(navigator.userAgent);
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(phone ? 4 : 8, (navigator.hardwareConcurrency || 2) - 1)) : 1;
ort.env.logLevel = 'error';

export const oneThread = () => { ort.env.wasm.numThreads = 1; };
export const setWasm = data => { ort.env.wasm.wasmBinary = data; };

// Large files with the share that has arrived, so that the page can show how far it is. list: [[path, size]].
export async function fetchAll(list, progress) {
  const total = list.reduce((a, [, size]) => a + size, 0), out = [];
  let got = 0;
  for (const [name, size] of list) {
    const r = await fetch(new URL(name, import.meta.url));
    if (!r.ok) throw new Error('تعذر جلب المحرك. تأكد من الإنترنت.');
    const reader = r.body.getReader();
    let data = new Uint8Array(size), at = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > data.length) { const more = new Uint8Array((at + value.length) * 2); more.set(data.subarray(0, at)); data = more; }
      data.set(value, at); at += value.length; got += value.length;
      progress?.(Math.min(1, got / total));
    }
    out.push(data.subarray(0, at));
  }
  return out;
}

const model = async name => new Uint8Array(await (await fetch(new URL(`./models/${name}.onnx`, import.meta.url))).arrayBuffer());

// The network for any human voice. On the graphics card where the browser allows it.
export async function loadVoices(frames = 128, net) {
  net ||= await model('voices');
  let session, gpu = false;
  if (navigator.gpu && await navigator.gpu.requestAdapter().catch(() => null)) {
    try { session = await ort.InferenceSession.create(net, { executionProviders: ['webgpu'] }); gpu = true; } catch (e) { console.warn(e); }
  }
  if (!session) session = await ort.InferenceSession.create(net, { executionProviders: ['wasm'] });
  return { voices: new Voices(ort, session, frames), gpu };
}

// The speech network: 'full' (48 kHz) alone, or 'light' (16 kHz) beside the other one.
export async function speechSession(name = 'full', net) {
  const meta = await (await fetch(new URL(`./models/${name}.json`, import.meta.url))).json();
  const session = await ort.InferenceSession.create(net || await model(name), { executionProviders: ['wasm'] });
  return { session, meta };
}
export const newSpeech = ({ session, meta }) => new Speech(new Enhancer(ort, session, meta), meta);
