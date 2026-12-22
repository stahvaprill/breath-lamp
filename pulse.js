/* Pulse detection from camera brightness, and a measure of how strongly the
   heart rate rises and falls with the breathing pace. No DOM in this file. */
(function (root) {
  'use strict';

  // Second-order Butterworth section (RBJ cookbook), transposed direct form II.
  function biquad(type, fc, fs) {
    const w = 2 * Math.PI * fc / fs, cs = Math.cos(w), alpha = Math.sin(w) / Math.SQRT2;
    const a0 = 1 + alpha;
    let b0, b1, b2;
    if (type === 'low') { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; }
    else { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; }
    const c = { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: -2 * cs / a0, a2: (1 - alpha) / a0 };
    let z1 = 0, z2 = 0;
    return x => {
      const y = c.b0 * x + z1;
      z1 = c.b1 * x - c.a1 * y + z2;
      z2 = c.b2 * x - c.a2 * y;
      return y;
    };
  }

  const median = a => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

  /* Feed one brightness value per camera frame. Returns a beat
     {time, interval} when a heartbeat with a believable interval is found. */
  class PulseProcessor {
    constructor(sampleRate) {
      this.setFilters(sampleRate);
      this.shape = [];          // last second or so of filtered signal
      this.prevShape = null;    // outline of the previous beat
      this.match = [];          // how alike recent neighbouring beats are, -1..1
      this.pending = null; this.trusted = false; this.lastIbi = 0;
      this.beats = [];          // accepted beats, last two minutes
      this.recent = [];         // last accepted intervals
      this.y = 0;               // latest filtered value, for drawing
      this.base = null; this.start = 0;
      this.y1 = null; this.y2 = null; this.t1 = 0; this.t2 = 0;
      this.env = 0; this.lastPeak = null; this.rejects = 0; this.lastBeatAt = -1e9;
    }
    setFilters(sampleRate) {
      this.fs = sampleRate;
      this.hp = biquad('high', 0.6, sampleRate);
      this.lp = biquad('low', Math.min(3.5, sampleRate * 0.4), sampleRate);
    }
    // The camera changed speed: rebuild the filters, keep the beats found so far.
    retune(sampleRate) { this.setFilters(sampleRate); this.gap(); }
    // The signal was interrupted: do not measure an interval across the hole.
    gap() { this.base = null; this.y1 = this.y2 = null; this.lastPeak = null; this.lastIbi = 0; this.pending = null; this.shape = []; this.prevShape = null; }
    // Real heartbeats look alike from one to the next; noise does not.
    compareShape(peak) {
      const pts = [], sh = this.shape;
      let k = 0;
      for (let i = 0; i < 20; i++) {
        const t = peak - 0.3 + i * 0.04;
        while (k < sh.length - 2 && sh[k + 1][0] < t) k++;
        if (!sh.length || sh[0][0] > t || sh[sh.length - 1][0] < t) return;
        const [ta, ya] = sh[k], [tb, yb] = sh[k + 1];
        pts.push(ya + (yb - ya) * (t - ta) / Math.max(1e-6, tb - ta));
      }
      const m = pts.reduce((a, b) => a + b, 0) / pts.length, z = pts.map(v => v - m);
      const n = Math.hypot(...z);
      if (n < 1e-9) return;
      const cur = z.map(v => v / n);
      if (this.prevShape) {
        this.match.push(cur.reduce((a, v, i) => a + v * this.prevShape[i], 0));
        if (this.match.length > 8) this.match.shift();
      }
      this.prevShape = cur;
    }
    quality() { return this.match.length < 3 ? 0 : this.match.reduce((a, b) => a + b, 0) / this.match.length; }
    add(value, time) {
      if (this.base === null) { this.base = value; this.start = time; this.t1 = time; }
      // More blood means less light, so flip the signal: peaks are heartbeats.
      const y = this.lp(this.hp(this.base - value));
      const dt = Math.max(0.001, time - this.t1);
      this.env = Math.max(y, this.env * Math.exp(-dt / 1.5));
      this.y = y;
      this.shape.push([time, y]);
      while (this.shape[0][0] < time - 1.2) this.shape.shift();
      if (this.pending !== null && time > this.pending + 0.5) { this.compareShape(this.pending); this.pending = null; }
      let beat = null;
      const y1 = this.y1, y2 = this.y2;
      if (y2 !== null && time - this.start > 1.5 && y1 > y2 && y1 >= y && y1 > 0.6 * this.env) {
        const den = y2 - 2 * y1 + y;
        const off = den !== 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y2 - y) / den)) : 0;
        const peak = this.t1 + off * (time - this.t2) / 2;      // sub-frame timing
        if (this.lastPeak === null) { this.lastPeak = peak; this.pending = peak; }
        else {
          const ibi = peak - this.lastPeak, med = median(this.recent);
          if (ibi >= Math.max(0.3, 0.55 * med)) {
            this.lastPeak = peak;
            if (this.pending !== null) this.compareShape(this.pending);
            this.pending = peak;
            const ok = ibi >= 0.33 && ibi <= 1.6 && (this.recent.length < 3 || Math.abs(ibi - med) < 0.3 * med
              || (this.lastIbi && Math.abs(ibi - this.lastIbi) < 0.18 * this.lastIbi));   // a big breathing swing outruns the median
            this.lastIbi = ibi;
            if (ok) {
              this.rejects = 0;
              this.recent.push(ibi); if (this.recent.length > 7) this.recent.shift();
              beat = { time: peak, interval: ibi };
              this.beats.push(beat); this.lastBeatAt = time;
              while (this.beats.length && this.beats[0].time < peak - 120) this.beats.shift();
            } else if (++this.rejects >= 3) { this.recent = []; this.rejects = 0; }
          }
        }
      }
      this.y2 = y1; this.t2 = this.t1; this.y1 = y; this.t1 = time;
      return beat;
    }
    // Noise scores up to about 0.6 for likeness, a real pulse about 0.95. Two thresholds stop flicker.
    steady(time) {
      const q = this.quality();
      this.trusted = this.trusted ? q > 0.55 : q > 0.72;
      return this.trusted && this.recent.length >= 3 && time - this.lastBeatAt < 2.5;
    }
    heartRate() {
      const r = this.recent.slice(-5);
      return r.length ? 60 / (r.reduce((a, b) => a + b, 0) / r.length) : null;
    }
  }

  function solve(m, v) {             // Gaussian elimination with pivoting
    const n = v.length, a = m.map((r, i) => r.concat(v[i]));
    for (let i = 0; i < n; i++) {
      let p = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
      if (Math.abs(a[p][i]) < 1e-12) return null;
      [a[i], a[p]] = [a[p], a[i]];
      for (let r = i + 1; r < n; r++) { const f = a[r][i] / a[i][i]; for (let k = i; k <= n; k++) a[r][k] -= f * a[i][k]; }
    }
    const x = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) { let s = a[i][n]; for (let k = i + 1; k < n; k++) s -= a[i][k] * x[k]; x[i] = s / a[i][i]; }
    return x;
  }

  /* Fits a wave at the breathing pace to beat-by-beat heart rate over the last
     few breaths. swing = peak-to-trough in beats a minute; coherence = share of
     the heart rate's variation that the wave explains; score = 0..1 for the lamp. */
  function measureResonance(beats, breathsPerMinute, now, cycles) {
    const T = 60 / breathsPerMinute, win = (cycles || 3) * T;
    const b = beats.filter(x => x.time > now - win);
    if (b.length < 10 || b[b.length - 1].time - b[0].time < 1.5 * T) return null;
    const w = 2 * Math.PI / T, t0 = b[0].time;
    // Terms: average, wave at the breathing pace (two parts), and a slow straight-line drift,
    // because a heart that is gradually calming down should not count as unsteady.
    let rows = b.map(x => { const t = x.time - x.interval / 2 - t0; return [[1, t / win - 0.5, Math.cos(w * t), Math.sin(w * t)], 60 / x.interval]; });
    const fitN = (rs, n) => {
      const M = Array.from({ length: n }, () => new Array(n).fill(0)), V = new Array(n).fill(0);
      for (const [f, h] of rs) for (let i = 0; i < n; i++) { V[i] += f[i] * h; for (let k = 0; k < n; k++) M[i][k] += f[i] * f[k]; }
      return solve(M, V);
    };
    const fitRows = rs => fitN(rs, 4);
    const at = (c, f) => c.reduce((sum, v, i) => sum + v * f[i], 0);
    let c = fitRows(rows);
    if (!c) return null;
    // One pass of outlier removal: a mistimed beat shows up as a pair of wild values.
    const dev = rows.map(([f, h]) => Math.abs(h - at(c, f)));
    const limit = Math.max(4, 3.5 * median(dev));
    const kept = rows.filter((r, i) => dev[i] <= limit);
    if (kept.length < rows.length) {
      if (kept.length < 10 || kept.length < 0.75 * rows.length) return null;   // too messy to judge
      rows = kept; c = fitRows(rows);
      if (!c) return null;
    }
    const line = fitN(rows, 2);          // what is left to explain once the drift is taken out
    if (!line) return null;
    let res = 0, tot = 0;
    for (const [f, h] of rows) { res += (h - at(c, f)) ** 2; tot += (h - at(line, f)) ** 2; }
    const swing = 2 * Math.hypot(c[2], c[3]);
    const coherence = tot > 1e-9 ? Math.max(0, 1 - res / tot) : 0;
    const clamp = x => Math.min(1, Math.max(0, x));
    return { swing, coherence, score: clamp((coherence - 0.35) / 0.45) * clamp((swing - 1) / 2) };
  }

  const api = { PulseProcessor, measureResonance, median };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Pulse = api;
})(typeof self !== 'undefined' ? self : this);
