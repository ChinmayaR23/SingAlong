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
