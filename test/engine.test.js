const E = require('../engine.js');
const assert = require('assert');
let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log('ok -', name); };

function sine(freq, sr, n, harmonics) {
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    (harmonics || [1, 0.5, 0.25]).forEach((a, k) => { v += a * Math.sin(2 * Math.PI * freq * (k + 1) * i / sr); });
    b[i] = 0.3 * v;
  }
  return b;
}

t('detects pitch across the vocal range', () => {
  for (const f of [110, 146.83, 196, 246.94, 293.66, 440, 659.25, 880]) {
    for (const sr of [44100, 48000]) {
      const r = E.detectPitch(sine(f, sr, 2048), sr);
      assert(r, 'no pitch at ' + f);
      assert(Math.abs(1200 * Math.log2(r.freq / f)) < 8, f + ' got ' + r.freq);
    }
  }
});
t('ignores silence and noise', () => {
  assert.strictEqual(E.detectPitch(new Float32Array(2048), 48000), null);
  const n = new Float32Array(2048);
  for (let i = 0; i < n.length; i++) n[i] = (Math.random() - 0.5) * 0.4;
  const r = E.detectPitch(n, 48000);
  assert(!r || r.clarity < 0.7);
});
t('note names and cents', () => {
  const a = E.noteInfo(440); assert.strictEqual(a.name, 'A4'); assert.strictEqual(a.cents, 0);
  const b = E.noteInfo(246.94); assert.strictEqual(b.name, 'B3');
  const c = E.noteInfo(261.63 * Math.pow(2, 20 / 1200)); assert.strictEqual(c.name, 'C4'); assert.strictEqual(c.cents, 20);
});
function hist(notes) { const h = new Array(12).fill(0); notes.forEach(([pc, w]) => { h[pc] += w || 1; }); return h; }
t('key: C major scale and melody', () => {
  const k = E.estimateKey(hist([[0, 4], [2, 1], [4, 3], [5, 2], [7, 3], [9, 1], [11, 0.5]]));
  assert.strictEqual(E.keyName(k), 'C major');
});
t('key: G major (Happy-birthday style notes)', () => {
  const k = E.estimateKey(hist([[7, 6], [9, 2], [11, 3], [0, 2], [2, 3], [4, 1], [6, 1]]));
  assert.strictEqual(E.keyName(k), 'G major');
});
t('key: A minor', () => {
  const k = E.estimateKey(hist([[9, 5], [0, 3], [4, 4], [11, 1], [2, 1], [5, 2], [7, 1], [8, 1]]));
  assert.strictEqual(E.keyName(k), 'A minor');
});
const G = { tonic: 7, mode: 'major' };
t('chords in G major', () => {
  const name = (pcs) => { const r = E.chooseChord(G, hist(pcs), null); return E.chordName(r.chord, 'simple', false); };
  assert.strictEqual(name([[7, 2], [11, 2], [2, 2]]), 'G');      // G B D
  assert.strictEqual(name([[0, 2], [4, 2], [7, 1]]), 'C');       // C E G
  assert.strictEqual(name([[2, 2], [6, 2], [9, 1]]), 'D');       // D F# A
  assert.strictEqual(name([[4, 2], [7, 1], [11, 2]]), 'Em');     // E G B
});
t('silence holds / returns silent', () => {
  const r = E.chooseChord(G, new Array(12).fill(0), null);
  assert(r.silent && r.chord === null);
});
t('chord names per style', () => {
  const I = E.diatonicChords(G)[0], V = E.diatonicChords(G)[4], vi = E.diatonicChords(G)[5];
  assert.strictEqual(E.chordName(I, 'simple', false), 'G');
  assert.strictEqual(E.chordName(I, 'sevenths', false), 'Gmaj7');
  assert.strictEqual(E.chordName(V, 'sevenths', false), 'D7');
  assert.strictEqual(E.chordName(vi, 'sevenths', false), 'Em7');
  assert.strictEqual(E.chordName(I, 'rich', false), 'Gmaj9');
  assert.strictEqual(E.chordName(V, 'rich', false), 'D9');
  const F = { tonic: 5, mode: 'major' };
  assert(E.useFlatsFor(F));
  assert.strictEqual(E.chordName(E.diatonicChords(F)[3], 'simple', true), 'Bb');
});
t('voicing is sorted, in range, contains chord tones', () => {
  const I = E.diatonicChords(G)[0];
  const v = E.voicing(I, 'simple');
  assert.deepStrictEqual(v.map((m) => m % 12).sort((a, b) => a - b), [2, 7, 7, 11]);
  assert(v[0] >= 36 && v[0] <= 47 && v.every((m, i) => i === 0 || (m >= 55 && m <= 72)));
});
console.log(pass + ' tests passed');

/* ---- Accurate mode: whole-phrase analysis on public-domain tunes ---- */
const NN = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const bars = (list) => { let t = 0; const f = []; list.forEach((b) => b.split(' ').forEach((x) => { const [n, d] = x.split(':'); const dur = +(d || 1); for (let k = 0; k < dur; k += 0.05) f.push({ beat: t + k, pc: NN[n], w: 0.05 }); t += dur; })); return { f, total: t }; };
const triOf = (ch) => [ch.root, (ch.root + (ch.quality === 'maj' ? 4 : 3)) % 12, (ch.root + 7) % 12];
function fit(song, opts) {
  const { f, total } = bars(song);
  const r = E.analysePhrase(f, Object.assign({ nBars: Math.round(total / 4) }, opts));
  let ins = 0, tot = 0;
  f.forEach((x) => { const seg = r.segs[Math.floor(x.beat / (opts.segBeats || 4))]; tot += x.w; if (triOf(seg.chord).indexOf(x.pc) >= 0) ins += x.w; });
  return { r, fit: ins / tot };
}
const TWINKLE = ['C C G G', 'A A G:2', 'F F E E', 'D D C:2', 'G G F F', 'E E D:2', 'G G F F', 'E E D:2'];
const MARY = ['E D C D', 'E E E:2', 'D D D:2', 'E G G:2'];
t('phrase analysis: key and chords for Twinkle', () => {
  const a = fit(TWINKLE, {});
  assert.strictEqual(E.keyName(a.r.key), 'C major');
  assert.strictEqual(E.chordName(a.r.segs[0].chord, 'simple', false), 'C');
  assert(a.fit > 0.5, 'fit ' + a.fit);
  assert(a.r.segs.every((s) => s.alts.length >= 3 && s.alts[0] === s.chord));
});
t('phrase analysis: chords every 2 beats fit better', () => {
  assert(fit(TWINKLE, { segBeats: 2 }).fit > 0.8);
  assert.strictEqual(fit(TWINKLE, { segBeats: 2 }).r.segs.length, 16);
});
t('phrase analysis: a forced key is respected (Mary Had a Little Lamb)', () => {
  const a = fit(MARY, { key: { tonic: 0, mode: 'major' } });
  assert.strictEqual(E.keyName(a.r.key), 'C major');
  assert(a.fit > 0.75, 'fit ' + a.fit);
});
t('phrase analysis: silent bars hold the chord and are flagged', () => {
  const { f } = bars(['C C G G', 'C C G G']);
  const r = E.analysePhrase(f, { nBars: 4 });
  assert(r.segs[2].silent && r.segs[3].silent && r.segs[3].low);
  assert.strictEqual(r.segs[2].chord.root, r.segs[1].chord.root);
});
console.log('analysis tests ok');
