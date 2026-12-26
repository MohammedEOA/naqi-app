// Worker: takes a video or sound file, keeps the picture as it is and replaces the sound with the voice alone.
import * as mb from './vendor/mediabunny.min.mjs';
import { registerAacEncoder } from './vendor/aac.mjs';
import { RATE, Resampler } from './dsp.js';
import { loadVoices } from './load.js';

// The phone app's way for recordings: long pieces that overlap by two seconds.
class Quick {
  constructor(voices, sink) {
    this.voices = voices; this.sink = sink; this.size = voices.size; this.fade = RATE * 2; this.skip = this.size - this.fade;
    this.l = new Float32Array(this.size); this.r = new Float32Array(this.size); this.have = 0; this.first = true;
    this.tail = [new Float32Array(this.fade), new Float32Array(this.fade)];
  }
  async put(a, b) {
    for (let at = 0; at < a.length; ) {
      const k = Math.min(a.length - at, this.size - this.have);
      this.l.set(a.subarray(at, at + k), this.have); this.r.set(b.subarray(at, at + k), this.have);
      this.have += k; at += k;
      if (this.have === this.size) await this.next(this.size, false);
    }
  }
  async finish() { if (this.have > 0) await this.next(this.have, true); }
  async next(real, end) {
    const a = this.l, b = this.r, { size, fade, skip } = this;
    this.l = new Float32Array(size); this.r = new Float32Array(size);
    if (!end) { this.l.set(a.subarray(skip)); this.r.set(b.subarray(skip)); }
    this.have = end ? 0 : fade;
    const v = await this.voices.split(a, b, 0, size);
    if (!this.first) for (let c = 0; c < 2; c++) for (let i = 0; i < fade; i++) {
      const w = Math.max(0, Math.min(1, (i - fade / 8) / (fade * 0.75)));
      v[c][i] = v[c][i] * w + this.tail[c][i] * (1 - w);
    }
    this.first = false;
    const n = end ? real : skip;
    if (!end) for (let c = 0; c < 2; c++) this.tail[c].set(v[c].subarray(skip, skip + fade));
    await this.sink(v[0].subarray(0, n), v[1].subarray(0, n));
  }
}

const say = (kind, more) => postMessage({ kind, ...more });
let engine;

async function clean(file, handle) {
  say('step', { text: 'يقرأ الملف…' });
  const input = new mb.Input({ formats: mb.ALL_FORMATS, source: new mb.BlobSource(file) });
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
  if (!audio) throw new Error('لا يوجد صوت في هذا الملف.');
  if (!await audio.canDecode()) throw new Error('المتصفح لا يقرأ نوع الصوت في هذا الملف. جرّب كروم أو إيدج.');
  const vcodec = video && await video.getCodec();
  if (video && !vcodec) throw new Error('نوع الصورة في هذا الملف غير معروف.');
  let format = new mb.Mp4OutputFormat(handle ? { fastStart: false } : {});
  if (vcodec && (vcodec === 'vp8' || !format.getSupportedVideoCodecs().includes(vcodec))) format = new mb.WebMOutputFormat();
  const webm = format instanceof mb.WebMOutputFormat, acodec = webm ? 'opus' : 'aac';
  if (acodec === 'aac' && !await mb.canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: RATE })) registerAacEncoder();

  say('step', { text: 'يجهّز المحرك…' });
  let shown = -1;
  engine ||= await loadVoices(/Android|iPhone|iPad/.test(navigator.userAgent) || navigator.deviceMemory < 8 ? 256 : 512, done => {
    if (Math.floor(done * 100) === shown) return;
    shown = Math.floor(done * 100);
    say('load', { done });
  });

  const target = handle ? new mb.StreamTarget(await handle.createWritable(), { chunked: true }) : new mb.BufferTarget();
  const output = new mb.Output({ format, target });
  const firstA = await audio.getFirstTimestamp(), firstV = video ? await video.getFirstTimestamp() : 0;
  const shift = Math.min(0, firstA, firstV);
  let vsource;
  if (video) {
    vsource = new mb.EncodedVideoPacketSource(vcodec);
    output.addVideoTrack(vsource, { rotation: await video.getRotation() });
  }
  const asource = new mb.AudioSampleSource({ codec: acodec, bitrate: 192000 });
  output.addAudioTrack(asource);
  await output.start();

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
      const done = Math.min(1, written / RATE / total), spent = (performance.now() - began) / 1000;
      say('progress', { done, left: done > 0.02 ? spent / done * (1 - done) : null });
    };
    const quick = new Quick(engine.voices, write);
    const same = rate === RATE, up = same ? null : [new Resampler(rate, RATE), new Resampler(rate, RATE)];
    const feed = async (l, r) => quick.put(same ? l : up[0].push(l), same ? r : up[1].push(r));
    say('step', { text: 'يحذف الموسيقى…' });
    for await (const s of new mb.AudioSampleSink(audio).samples()) {
      const n = s.numberOfFrames, ch = [];
      for (let c = 0; c < Math.min(3, s.numberOfChannels); c++) { const x = new Float32Array(n); s.copyTo(x, { planeIndex: c, format: 'f32-planar' }); ch.push(x); }
      s.close();
      const l = ch[0], r = ch[1] || ch[0];
      if (ch[2]) for (let i = 0; i < n; i++) { l[i] = (l[i] + ch[2][i]) * 0.7; r[i] = (r[i] + ch[2][i]) * 0.7; } // the middle speaker of film sound
      read += n;
      await feed(l, r);
    }
    if (!same) await quick.put(up[0].push(new Float32Array(200)), up[1].push(new Float32Array(200)));
    await quick.finish();
    asource.close();
  };

  await Promise.all([copy(), sound()]);
  await output.finalize();
  const ext = webm ? 'webm' : video ? 'mp4' : 'm4a';
  say('done', { ext, blob: handle ? null : new Blob([target.buffer], { type: (video ? 'video/' : 'audio/') + (webm ? 'webm' : 'mp4') }), gpu: engine.gpu });
}

onmessage = e => clean(e.data.file, e.data.handle).catch(err => say('error', { text: String(err && err.message || err) }));
