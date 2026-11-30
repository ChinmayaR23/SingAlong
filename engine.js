/* Sing-Along Chords: music logic (pitch detection, key estimation, chord choice).
   Pure functions, no browser APIs, so it can be tested in Node. */
(function (root) {
  'use strict';

  const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

  /* ---------- pitch ---------- */

  // YIN pitch detector. buf: Float32Array of mono samples. Returns {freq, clarity, rms} or null.
  function detectPitch(buf, sr, opts) {
    opts = opts || {};
    const minF = opts.minFreq || 75, maxF = opts.maxFreq || 1100;
    const thr = opts.threshold || 0.15, gate = opts.gate || 0.008;
    const n = buf.length, half = n >> 1;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / n);
    if (rms < gate) return null;
    const tauMin = Math.max(2, Math.floor(sr / maxF));
    const tauMax = Math.min(half - 2, Math.floor(sr / minF));
    const d = new Float32Array(tauMax + 2);
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      let s = 0;
      for (let i = 0; i < half; i++) { const x = buf[i] - buf[i + tau]; s += x * x; }
      d[tau] = s;
    }
    const c = new Float32Array(tauMax + 2);
    c[0] = 1;
    let run = 0;
    for (let tau = 1; tau <= tauMax + 1; tau++) { run += d[tau]; c[tau] = run ? (d[tau] * tau) / run : 1; }
    let tau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
      if (c[t] < thr) { while (t + 1 <= tauMax && c[t + 1] < c[t]) t++; tau = t; break; }
    }
    if (tau < 0) return null;
    const a = c[tau - 1], b = c[tau], cc = c[tau + 1];
    const den = a - 2 * b + cc;
    const shift = den ? (a - cc) / (2 * den) : 0;
    return { freq: sr / (tau + shift), clarity: 1 - b, rms: rms };
  }

  const freqToMidiFloat = (f) => 69 + 12 * Math.log2(f / 440);
  const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);
  function noteInfo(freq, useFlats) {
    const mf = freqToMidiFloat(freq), m = Math.round(mf);
    const names = useFlats ? FLAT : SHARP;
    return { midi: m, pc: ((m % 12) + 12) % 12, name: names[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1), cents: Math.round((mf - m) * 100) };
  }

  /* ---------- key ---------- */

  const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  function corr(x, y) {
    let mx = 0, my = 0;
    for (let i = 0; i < 12; i++) { mx += x[i]; my += y[i]; }
    mx /= 12; my /= 12;
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < 12; i++) { const a = x[i] - mx, b = y[i] - my; sxy += a * b; sxx += a * a; syy += b * b; }
    return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
  }

  // pcw: 12 pitch-class weights. Returns {tonic, mode:'major'|'minor', r, confidence, scores}.
  function estimateKey(pcw) {
    const scores = [];
    for (let t = 0; t < 12; t++) {
      const rot = new Array(12);
      for (let i = 0; i < 12; i++) rot[i] = pcw[(i + t) % 12];
      scores.push({ tonic: t, mode: 'major', r: corr(rot, MAJOR) });
      scores.push({ tonic: t, mode: 'minor', r: corr(rot, MINOR) });
    }
    scores.sort((a, b) => b.r - a.r);
    const margin = scores[0].r - scores[1].r;
    const conf = Math.max(0, Math.min(0.99, scores[0].r * (0.6 + margin * 2)));
    return { tonic: scores[0].tonic, mode: scores[0].mode, r: scores[0].r, confidence: conf, scores: scores };
  }

  function useFlatsFor(key) {
    const majorFlat = [5, 10, 3, 8, 1], minorFlat = [2, 7, 0, 5, 10, 3];
    return (key.mode === 'major' ? majorFlat : minorFlat).indexOf(key.tonic) >= 0;
  }
  const pcName = (pc, flats) => (flats ? FLAT : SHARP)[((pc % 12) + 12) % 12];
  const keyName = (key) => pcName(key.tonic, useFlatsFor(key)) + ' ' + key.mode;

  /* ---------- chords ---------- */

  // Diatonic chord candidates for a key. 'dom' = dominant function (gets a b7 in 7th/9th styles).
  function diatonicChords(key) {
    const t = key.tonic;
    const mk = (off, q, roman, prior, dom) => ({ root: (t + off) % 12, quality: q, roman: roman, prior: prior, dom: !!dom });
    if (key.mode === 'major') {
      return [mk(0, 'maj', 'I', 0.12), mk(2, 'min', 'ii', 0.02), mk(4, 'min', 'iii', 0), mk(5, 'maj', 'IV', 0.08), mk(7, 'maj', 'V', 0.08, true), mk(9, 'min', 'vi', 0.06)];
    }
    return [mk(0, 'min', 'i', 0.12), mk(3, 'maj', 'III', 0.03), mk(5, 'min', 'iv', 0.07), mk(7, 'min', 'v', 0.03), mk(7, 'maj', 'V', 0.05, true), mk(8, 'maj', 'VI', 0.06), mk(10, 'maj', 'VII', 0.04, true)];
  }

  // Semitone offsets from the chord root for a given style.
  function chordIntervals(chord, style) {
    const third = chord.quality === 'maj' ? 4 : 3;
    const iv = [0, third, 7];
    if (style === 'sevenths' || style === 'rich') {
      iv.push(chord.quality === 'maj' && !chord.dom ? 11 : 10);
      if (style === 'rich') iv.push(14);
    }
    return iv;
  }

  function chordName(chord, style, flats) {
    const r = pcName(chord.root, flats);
    if (style === 'simple') return r + (chord.quality === 'min' ? 'm' : '');
    const dom = chord.quality === 'maj' && chord.dom;
    if (style === 'sevenths') return r + (dom ? '7' : chord.quality === 'maj' ? 'maj7' : 'm7');
    return r + (dom ? '9' : chord.quality === 'maj' ? 'maj9' : 'm9');
  }

  function chordLong(chord, flats) {
    return pcName(chord.root, flats) + (chord.quality === 'min' ? ' minor' : ' major') + ' · ' + chord.roman;
  }

  const GOOD_NEXT = { V: ['I', 'vi', 'i', 'VI'], IV: ['V', 'I', 'i'], I: ['IV', 'V', 'vi', 'ii'], vi: ['IV', 'V', 'ii'], i: ['iv', 'V', 'VI', 'VII'], ii: ['V'], iv: ['V', 'i'], VII: ['III', 'i'], VI: ['VII', 'V', 'i'], III: ['VI', 'iv'] };

  // Choose the chord that best fits the pitch classes sung in the last bar.
  // pcw: 12 weights. prev: previous chord (from diatonicChords) or null.
  function chooseChord(key, pcw, prev) {
    let total = 0;
    for (let i = 0; i < 12; i++) total += pcw[i];
    const cands = diatonicChords(key);
    if (total < 0.05) return { chord: null, silent: true };
    let best = null, bestScore = -1e9;
    for (const ch of cands) {
      const tones = [ch.root, (ch.root + (ch.quality === 'maj' ? 4 : 3)) % 12, (ch.root + 7) % 12];
      const wts = [1.0, 0.9, 0.8];
      let inside = 0;
      for (let k = 0; k < 3; k++) inside += pcw[tones[k]] * wts[k];
      let outside = 0;
      for (let p = 0; p < 12; p++) if (tones.indexOf(p) < 0) outside += pcw[p];
      let s = inside / total - 0.45 * (outside / total) + ch.prior;
      if (prev) {
        if (prev.root === ch.root && prev.quality === ch.quality) s += 0.07;
        else if ((GOOD_NEXT[prev.roman] || []).indexOf(ch.roman) >= 0) s += 0.04;
      }
      if (s > bestScore) { bestScore = s; best = ch; }
    }
    return { chord: best, silent: false, score: bestScore };
  }

  // MIDI voicing: bass note in C2..B2 plus upper voices near middle C.
  function voicing(chord, style) {
    const iv = chordIntervals(chord, style);
    let bass = 36 + chord.root;
    if (bass > 47) bass -= 12;
    const out = [bass];
    const upper = iv.map((i) => (chord.root + i) % 12);
    const seen = {};
    upper.forEach((pc) => {
      if (seen[pc]) return;
      seen[pc] = 1;
      let m = 60 + pc;
      while (m > 72) m -= 12;
      while (m < 55) m += 12;
      out.push(m);
    });
    return out.sort((a, b) => a - b);
  }

  const api = { detectPitch, freqToMidiFloat, midiToFreq, noteInfo, estimateKey, useFlatsFor, pcName, keyName, diatonicChords, chordIntervals, chordName, chordLong, chooseChord, voicing };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SAEngine = api;
})(typeof self !== 'undefined' ? self : this);
