// The phone app's live engine (Fft, Resampler, Voices, Enhancer, join, DeepFilter), one thread.
export const RATE = 44100, BLOCK = 441;

// Radix-2, unscaled both ways. sign -1 = forward.
function fft2n(n) {
  const rev = new Uint32Array(n), c = new Float64Array(n / 2), s = new Float64Array(n / 2);
  for (let i = 0, j = 0; i < n; i++) { rev[i] = j; let b = n >> 1; while (j & b) { j ^= b; b >>= 1; } j |= b; }
  for (let i = 0; i < n / 2; i++) { c[i] = Math.cos(2 * Math.PI * i / n); s[i] = Math.sin(2 * Math.PI * i / n); }
  return (re, im, sign) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) {
      const h = len >> 1, step = n / len;
      for (let i = 0; i < n; i += len) for (let k = 0; k < h; k++) {
        const wr = c[k * step], wi = sign * s[k * step], a = i + k, b = a + h;
        const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  };
}

// Any length, unscaled (Bluestein), for the speech network's 960.
export function fftAny(n) {
  if ((n & (n - 1)) === 0) return fft2n(n);
  let m = 1; while (m < 2 * n - 1) m <<= 1;
  const f = fft2n(m), cr = new Float64Array(n), ci = new Float64Array(n), br = new Float64Array(m), bi = new Float64Array(m);
  for (let i = 0; i < n; i++) { const a = Math.PI * ((i * i) % (2 * n)) / n; cr[i] = Math.cos(a); ci[i] = Math.sin(a); br[i] = cr[i]; bi[i] = ci[i]; if (i) { br[m - i] = cr[i]; bi[m - i] = ci[i]; } }
  f(br, bi, -1);
  const ar = new Float64Array(m), ai = new Float64Array(m);
  return (re, im, sign) => {
    ar.fill(0); ai.fill(0);
    const s = sign < 0 ? 1 : -1; // inverse = conjugate, forward, conjugate
    for (let i = 0; i < n; i++) { const x = re[i], y = s * im[i]; ar[i] = x * cr[i] + y * ci[i]; ai[i] = y * cr[i] - x * ci[i]; }
    f(ar, ai, -1);
    for (let i = 0; i < m; i++) { const x = ar[i] * br[i] - ai[i] * bi[i], y = ar[i] * bi[i] + ai[i] * br[i]; ar[i] = x; ai[i] = y; }
    f(ar, ai, 1);
    for (let i = 0; i < n; i++) { const x = ar[i] / m, y = ai[i] / m; re[i] = x * cr[i] + y * ci[i]; im[i] = s * (y * cr[i] - x * ci[i]); }
  };
}

export class Resampler {
  constructor(from, to) {
    this.step = from / to;
    const cut = Math.min(1, to / from) * 0.95;
    this.half = Math.ceil(24 / cut);
    this.table = new Float32Array(this.half * 256 + 2);
    for (let i = 0; i < this.table.length; i++) {
      const t = i / 256, w = t >= this.half ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * t / this.half), z = Math.PI * cut * t;
      this.table[i] = cut * (i === 0 ? 1 : Math.sin(z) / z) * w;
    }
    this.buf = new Float32Array(8192); this.len = this.half; this.base = -this.half; this.next = 0;
  }
  push(x) {
    const n = x.length, half = this.half;
    if (this.len + n > this.buf.length) { const b = new Float32Array((this.len + n) * 2); b.set(this.buf.subarray(0, this.len)); this.buf = b; }
    this.buf.set(x, this.len);
    const end = this.base + this.len + n; this.len += n;
    const count = Math.max(0, Math.floor((end - half - 1) / this.step) - this.next + 1), y = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const at = (this.next + k) * this.step - this.base, i0 = Math.floor(at), f = at - i0;
      let sum = 0;
      for (let j = -half + 1; j <= half; j++) {
        const q = i0 + j; if (q < 0 || q >= this.len) continue;
        const t = Math.abs(j - f) * 256, ti = t | 0;
        sum += this.buf[q] * (this.table[ti] + (this.table[ti + 1] - this.table[ti]) * (t - ti));
      }
      y[k] = sum;
    }
    this.next += count;
    const drop = Math.max(0, Math.min(this.len, Math.floor(this.next * this.step) - half - this.base));
    this.buf.copyWithin(0, drop, this.len); this.len -= drop; this.base += drop;
    return y;
  }
}

const hann = n => Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n));

// Spleeter: any human voice out of stereo 44.1 kHz.
const N = 4096, BINS = N / 2 + 1, KNOWN = 1024, TOP = 96, HOP = 1024;
export class Voices {
  constructor(ort, session, frames = 128) {
    this.ort = ort; this.session = session; this.frames = frames; this.size = (frames - 1) * HOP;
    this.mag = new Float32Array(2 * frames * KNOWN);
    this.fft = fft2n(N); this.window = hann(N);
    this.specL = Array.from({ length: frames }, () => new Float32Array(2 * BINS));
    this.specR = Array.from({ length: frames }, () => new Float32Array(2 * BINS));
  }
  async split(l, r, from, to) {
    const { frames, size, window, mag, fft } = this, half = frames * KNOWN;
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let t = 0; t < frames; t++) {
      const at = t * HOP - N / 2;
      for (let i = 0; i < N; i++) { const q = at + i, ok = q >= 0 && q < size; re[i] = ok ? l[q] * window[i] : 0; im[i] = ok ? r[q] * window[i] : 0; }
      fft(re, im, -1);
      const a = this.specL[t], b = this.specR[t];
      for (let k = 0; k < BINS; k++) {
        const j = (N - k) & (N - 1);
        a[k] = (re[k] + re[j]) * 0.5; a[BINS + k] = (im[k] - im[j]) * 0.5;
        b[k] = (im[k] + im[j]) * 0.5; b[BINS + k] = (re[j] - re[k]) * 0.5;
      }
      for (let k = 0, p = t * KNOWN; k < KNOWN; k++, p++) { mag[p] = Math.hypot(a[k], a[BINS + k]); mag[half + p] = Math.hypot(b[k], b[BINS + k]); }
    }
    const out = await this.session.run({ mag: new this.ort.Tensor('float32', mag.slice(), [2, 1, frames, KNOWN]) });
    const gain = out.mask.data;
    const y = [new Float32Array(size), new Float32Array(size)], sum = new Float32Array(size);
    const first = Math.max(0, ((from - N / 2) / HOP) | 0), last = Math.min(frames - 1, (((to + N / 2) / HOP) | 0) + 1);
    for (let t = first; t <= last; t++) {
      const a = this.specL[t], b = this.specR[t], p = t * KNOWN;
      let topA = 0, topB = 0;
      for (let k = KNOWN - TOP; k < KNOWN; k++) { topA += gain[p + k]; topB += gain[half + p + k]; }
      topA /= TOP; topB /= TOP;
      for (let k = 0; k < BINS; k++) {
        const ga = k < KNOWN ? gain[p + k] : topA, gb = k < KNOWN ? gain[half + p + k] : topB;
        let ar = a[k] * ga, ai = a[BINS + k] * ga, br = b[k] * gb, bi = b[BINS + k] * gb;
        const j = (N - k) & (N - 1);
        if (k === 0 || k === N / 2) ai = bi = 0;
        re[k] = ar - bi; im[k] = ai + br; re[j] = ar + bi; im[j] = br - ai;
      }
      fft(re, im, 1);
      const at = t * HOP - N / 2;
      for (let i = Math.max(0, -at), e = Math.min(N, size - at); i < e; i++) { const w = window[i]; y[0][at + i] += re[i] * w; y[1][at + i] += im[i] * w; sum[at + i] += w * w; }
    }
    for (let i = Math.max(0, from), e = Math.min(size, to); i < e; i++) { const k = 1 / ((sum[i] + 1e-3) * N); y[0][i] *= k; y[1][i] *= k; }
    return y;
  }
}

// At every moment and pitch keep the stronger of the two guesses; result in a.
const J = 2048, JH = 512, HANN = hann(J), small = fft2n(J);
export function join(a, b, from, to) {
  const n = to - from, ya = new Float32Array(n), sum = new Float32Array(n), re = new Float64Array(J), im = new Float64Array(J);
  for (let at = -J + JH; at < n; at += JH) {
    for (let i = 0; i < J; i++) { const q = at + i, ok = q >= 0 && q < n; re[i] = ok ? a[from + q] * HANN[i] : 0; im[i] = ok ? b[from + q] * HANN[i] : 0; }
    small(re, im, -1);
    for (let k = 0; k <= J / 2; k++) {
      const j = (J - k) & (J - 1);
      let ar = (re[k] + re[j]) * 0.5, ai = (im[k] - im[j]) * 0.5;
      const br = (im[k] + im[j]) * 0.5, bi = (re[j] - re[k]) * 0.5;
      if (br * br + bi * bi > ar * ar + ai * ai) { ar = br; ai = bi; }
      re[k] = ar; im[k] = ai; re[j] = ar; im[j] = -ai;
    }
    small(re, im, 1);
    for (let i = Math.max(0, -at), e = Math.min(J, n - at); i < e; i++) { ya[at + i] += re[i] * HANN[i]; sum[at + i] += HANN[i] * HANN[i]; }
  }
  for (let i = 0; i < n; i++) a[from + i] = ya[i] / (sum[i] * J + 1e-9);
}

// DPDFNet: 10 ms in, 10 ms of speech out, LAG frames late.
const LAG = 4;
export class Enhancer {
  constructor(ort, session, meta) {
    Object.assign(this, { ort, session, rate: meta.rate, win: meta.win, hop: meta.hop, bins: meta.win / 2 + 1 });
    this.band = Math.floor(this.win * 5000 / this.rate);
    this.state = new Float32Array(meta.size); this.state.set(meta.init);
    this.window = Float32Array.from({ length: this.win }, (_, i) => { const s = Math.sin(Math.PI * (i + 0.5) / this.win); return Math.sin(0.5 * Math.PI * s * s); });
    this.in = new Float32Array(this.win); this.out = new Float32Array(this.win);
    this.re = new Float64Array(this.win); this.im = new Float64Array(this.win);
    this.fft = fftAny(this.win);
  }
  async process(x) {
    const { win, hop, bins, re, im, window } = this;
    this.in.copyWithin(0, hop); this.in.set(x, win - hop);
    for (let i = 0; i < win; i++) { re[i] = this.in[i] * window[i]; im[i] = 0; }
    this.fft(re, im, -1);
    const spec = new Float32Array(bins * 2);
    for (let i = 0; i < bins; i++) { spec[2 * i] = re[i]; spec[2 * i + 1] = im[i]; }
    const o = await this.session.run({ spec: new this.ort.Tensor('float32', spec, [1, 1, bins, 2]), state_in: new this.ort.Tensor('float32', this.state, [this.state.length]) });
    this.state = o.state_out.data.slice();
    const e = o.spec_e.data;
    for (let i = 0; i < bins; i++) { re[i] = e[2 * i]; im[i] = e[2 * i + 1]; }
    im[0] = 0; im[bins - 1] = 0;
    for (let i = 1; i < bins - 1; i++) { re[win - i] = re[i]; im[win - i] = -im[i]; }
    this.fft(re, im, 1);
    for (let i = 0; i < win; i++) this.out[i] += re[i] / win * window[i];
    x.set(this.out.subarray(0, hop));
    this.out.copyWithin(0, hop); this.out.fill(0, win - hop);
  }
}

const AHEAD = RATE / 20, FADE = RATE / 50, SIZE_RING = 1 << 20, MASK = SIZE_RING - 1;
// The live speech network: captured blocks in, speech at 44.1 kHz out. Runs in its own worker.
export class Speech {
  constructor(live, meta) {
    this.live = live; this.meta = meta;
    this.up = new Resampler(RATE, live.rate); this.down = new Resampler(live.rate, RATE);
    this.piece = new Float32Array(live.hop); this.fill = 0; this.drop = live.hop * (1 + LAG); this.still = 0;
  }
  async push(l, r) {
    const mid = new Float32Array(l.length);
    for (let i = 0; i < l.length; i++) mid[i] = (l[i] + r[i]) * 0.5;
    const said = [];
    for (const a of this.up.push(mid)) {
      this.piece[this.fill++] = a;
      if (this.fill < this.live.hop) continue;
      this.fill = 0;
      let p = 0; for (const q of this.piece) p = Math.max(p, Math.abs(q));
      this.still = p < 1e-6 ? this.still + 1 : 0;
      if (this.still > 100) this.piece.fill(0); else await this.live.process(this.piece);
      const d = Math.min(this.drop, this.live.hop); this.drop -= d;
      for (let i = d; i < this.live.hop; i++) said.push(this.piece[i]);
    }
    return this.down.push(Float32Array.from(said));
  }
}

export class Deep {
  constructor(voices, hop) {
    this.voices = voices; this.size = voices.size;
    this.most = this.size - AHEAD - FADE - RATE / 2;
    this.hop = Math.min(hop, this.most);
    this.ringL = new Float32Array(SIZE_RING); this.ringR = new Float32Array(SIZE_RING); this.ringV = new Float32Array(SIZE_RING);
    this.have = 0; this.voice = 0; this.end = 0; this.lost = 0;
    this.tail = [new Float32Array(FADE), new Float32Array(FADE)];
    this.l = new Float32Array(this.size); this.r = new Float32Array(this.size); this.v = new Float32Array(this.size);
  }
  hear(x, y) { for (let i = 0; i < x.length; i++) { const k = this.have++ & MASK; this.ringL[k] = x[i]; this.ringR[k] = y[i]; } }
  said(w) { for (const a of w) this.ringV[this.voice++ & MASK] = a; }
  known() { return Math.min(this.have - AHEAD, this.alone ? Infinity : this.voice) - this.end; }
  ready() { return this.known() >= this.hop; }
  behind() { return Math.max(0, this.have - this.end - AHEAD - this.hop) / RATE; }
  skip(seconds) {
    const to = Math.min(this.have - AHEAD - this.hop - Math.round(seconds * RATE), this.alone ? Infinity : this.voice - this.hop);
    if (to > this.end) { this.lost += to - this.end; this.end = to; }
  }
  async step(keep = 0) {
    const { size, l, r, v } = this;
    const count = this.known() > this.hop * 1.5 ? Math.min(this.most, this.known()) : this.hop;
    this.end += count;
    const to = this.end + AHEAD;
    let peak = 0;
    for (let i = 0; i < size; i++) {
      const k = to - size + i, q = k & MASK;
      l[i] = k < 0 ? 0 : this.ringL[q]; r[i] = k < 0 ? 0 : this.ringR[q];
      v[i] = k < 0 || k >= this.voice ? 0 : this.ringV[q];
      peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    }
    const y = [new Float32Array(count), new Float32Array(count)];
    const n = count + FADE, from = size - AHEAD - n, lo = Math.max(0, from - 2048);
    const quiet = peak < 1e-4;
    const s = quiet ? [new Float32Array(size), new Float32Array(size)] : await this.voices.split(l, r, lo, size);
    for (let c = 0; c < 2; c++) {
      if (!quiet) join(s[c], v, lo, size);
      const x = c === 0 ? l : r;
      for (let i = 0; i < n; i++) {
        const q = from + i, a = s[c][q], z = quiet ? 0 : a + keep * (x[q] - a), w = i < FADE ? (i + 0.5) / FADE : 1;
        if (i < count) y[c][i] = i < FADE ? z * w + this.tail[c][i] * (1 - w) : z;
        else this.tail[c][i - count] = z;
      }
    }
    return y;
  }
}
