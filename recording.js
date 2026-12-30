// Cleans a whole recording: stereo pieces at 44.1 kHz go in, the sound to keep comes out through sink(left, right).
import { RATE, join } from './dsp.js';

const zeros = n => new Float32Array(n);

// «كلام وإنشاد»: long pieces that overlap by two seconds, as the phone cleans files. Each piece joins the guess of the
// network for any voice with that of the speech network, which keeps words the first one loses.
export class Voice {
  // speech: { push(left, right) -> Promise of speech in the middle, in step with what went in }, or null
  constructor(voices, speech, sink) {
    this.voices = voices; this.speech = speech; this.sink = sink;
    this.size = voices.size; this.fade = RATE * 2; this.skip = this.size - this.fade;
    this.l = zeros(this.size); this.r = zeros(this.size); this.have = 0; this.first = true;
    this.tail = [zeros(this.fade), zeros(this.fade)];
    this.said = zeros(this.size * 2); this.saidLength = 0; this.heard = Promise.resolve(); // speech from the piece's start on
  }
  hear(a, b) {
    if (!this.speech) return;
    const w = this.speech.push(a.slice(), b.slice());
    w.catch(() => {}); // reported where the chain is awaited
    this.heard = this.heard.then(() => w).then(x => {
      if (this.saidLength + x.length > this.said.length) { const more = zeros((this.saidLength + x.length) * 2); more.set(this.said.subarray(0, this.saidLength)); this.said = more; }
      this.said.set(x, this.saidLength); this.saidLength += x.length;
    });
    this.heard.catch(() => {});
  }
  async put(a, b) {
    this.hear(a, b); // the speech network works on this while the other one is busy with the piece
    for (let at = 0; at < a.length; ) {
      const k = Math.min(a.length - at, this.size - this.have);
      this.l.set(a.subarray(at, at + k), this.have); this.r.set(b.subarray(at, at + k), this.have);
      this.have += k; at += k;
      if (this.have === this.size) await this.next(this.size, false);
    }
  }
  async finish() {
    this.hear(zeros(RATE / 2), zeros(RATE / 2)); // lets out what the speech network still holds
    if (this.have > 0) await this.next(this.have, true);
  }
  async next(real, end) {
    const a = this.l, b = this.r, { size, fade, skip } = this;
    this.l = zeros(size); this.r = zeros(size);
    if (!end) { this.l.set(a.subarray(skip)); this.r.set(b.subarray(skip)); }
    this.have = end ? 0 : fade;
    const v = await this.voices.split(a, b, 0, size);
    if (this.speech) {
      await this.heard;
      const s = zeros(size);
      s.set(this.said.subarray(0, Math.min(size, this.saidLength)));
      join(v[0], s, 0, size); join(v[1], s, 0, size);
      if (!end) { this.said.copyWithin(0, skip, Math.max(skip, this.saidLength)); this.saidLength = Math.max(0, this.saidLength - skip); }
    }
    // the first and last quarter second of a piece know only one side of the sound: leave them to the other piece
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

// «كلام فقط»: the speech network alone. Chant and song count as music for it.
export class SpeechOnly {
  constructor(speech, sink) { this.speech = speech; this.sink = sink; }
  async put(a, b) {
    const w = await this.speech.push(a.slice(), b.slice());
    if (w.length) await this.sink(w, w);
  }
  finish() { return this.put(zeros(RATE / 2), zeros(RATE / 2)); }
}
