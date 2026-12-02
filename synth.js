/* Sing-Along Chords: small Web Audio synth. Six instruments, three rhythm patterns. No samples. */
(function (root) {
  'use strict';
  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

  // sustained: held for the whole bar; otherwise the note rings out and decays on its own.
  const INSTRUMENTS = {
    piano: { label: 'Piano', sustained: false },
    guitar: { label: 'Acoustic guitar', sustained: false },
    pad: { label: 'Soft pad', sustained: true },
    organ: { label: 'Organ', sustained: true },
    strings: { label: 'Strings', sustained: true },
    ep: { label: 'Electric piano', sustained: false }
  };

  function Synth(ctx, out) {
    this.ctx = ctx;
    this.out = out;
    this.ksCache = {};
  }

  Synth.prototype.env = function (t, peak, attack, hold, release) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.setValueAtTime(peak, t + attack + Math.max(0, hold));
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + Math.max(0, hold) + release);
    g.connect(this.out);
    return g;
  };

  Synth.prototype.decay = function (t, peak, attack, decayTime) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decayTime);
    g.connect(this.out);
    return g;
  };

  function osc(ctx, type, freq, t, stop) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.start(t);
    o.stop(stop);
    return o;
  }

  Synth.prototype.karplus = function (midi) {
    if (this.ksCache[midi]) return this.ksCache[midi];
    const sr = this.ctx.sampleRate, f = mtof(midi), len = Math.floor(sr * 2.2);
    const buf = this.ctx.createBuffer(1, len, sr), d = buf.getChannelData(0);
    const N = Math.max(2, Math.round(sr / f));
    const line = new Float32Array(N);
    for (let i = 0; i < N; i++) line[i] = Math.random() * 2 - 1;
    let p = 0;
    for (let i = 0; i < len; i++) {
      const a = line[p], b = line[(p + 1) % N];
      const v = 0.5 * (a + b) * 0.997;
      line[p] = v;
      d[i] = a;
      p = (p + 1) % N;
    }
    this.ksCache[midi] = buf;
    return buf;
  };

  // Play one note.
  Synth.prototype.note = function (inst, midi, t, dur, vel) {
    const ctx = this.ctx, f = mtof(midi), v = vel || 0.5;
    const end = t + dur + 1.5;
    if (inst === 'piano') {
      const g = this.decay(t, 0.5 * v, 0.006, midi < 55 ? 2.4 : 1.7);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(4200, t);
      lp.frequency.exponentialRampToValueAtTime(900, t + 1.2);
      lp.connect(g);
      [[1, 'triangle', 1], [2, 'sine', 0.35], [3, 'sine', 0.12], [4, 'sine', 0.05]].forEach(([m, type, a]) => {
        const o = osc(ctx, type, f * m, t, t + 3);
        const og = ctx.createGain();
        og.gain.value = a;
        o.connect(og); og.connect(lp);
      });
    } else if (inst === 'ep') {
      const g = this.decay(t, 0.45 * v, 0.004, 2.0);
      const car = osc(ctx, 'sine', f, t, t + 3.2);
      const mod = osc(ctx, 'sine', f, t, t + 3.2);
      const mg = ctx.createGain();
      mg.gain.setValueAtTime(f * 1.6, t);
      mg.gain.exponentialRampToValueAtTime(f * 0.05, t + 0.7);
      mod.connect(mg); mg.connect(car.frequency);
      car.connect(g);
    } else if (inst === 'guitar') {
      const src = ctx.createBufferSource();
      src.buffer = this.karplus(midi);
      const g = ctx.createGain();
      g.gain.value = 0.9 * v;
      src.connect(g); g.connect(this.out);
      src.start(t);
    } else if (inst === 'organ') {
      const g = this.env(t, 0.22 * v, 0.02, dur, 0.12);
      [[1, 0.6], [2, 0.5], [3, 0.3], [4, 0.2], [6, 0.12]].forEach(([m, a]) => {
        const o = osc(ctx, 'sine', f * m, t, end);
        const og = ctx.createGain();
        og.gain.value = a;
        o.connect(og); og.connect(g);
      });
    } else {
      // pad and strings: detuned saws through a low-pass filter
      const strings = inst === 'strings';
      const g = this.env(t, (strings ? 0.17 : 0.2) * v, strings ? 0.3 : 0.55, dur - 0.2, strings ? 0.5 : 0.9);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = strings ? 2400 : 1000;
      lp.connect(g);
      [-8, 0, 8].forEach((c) => {
        const o = osc(ctx, 'sawtooth', f, t, end + 1);
        o.detune.value = c;
        if (strings) {
          const lfo = osc(ctx, 'sine', 5.4, t, end + 1);
          const lg = ctx.createGain();
          lg.gain.value = 5;
          lfo.connect(lg); lg.connect(o.detune);
        }
        o.connect(lp);
      });
    }
  };

  // Rhythm patterns: events inside one 4-beat bar.
  function pattern(rhythm, sustained, notes) {
    const ev = [];
    if (rhythm === 'arp') {
      const order = [0, 1, 2, 3, 2, 1, 2, 3];
      for (let i = 0; i < 8; i++) {
        const n = notes[order[i] % notes.length];
        const list = i === 0 ? [notes[0], n] : [n];
        ev.push({ beat: i * 0.5, notes: list, dur: sustained ? 1.2 : 0.9, stagger: 0 });
      }
    } else if (rhythm === 'strum') {
      [0, 1, 2, 2.5, 3.5].forEach((b) => ev.push({ beat: b, notes: notes, dur: b === 2.5 || b === 3.5 ? 0.5 : 0.9, stagger: 0.022 }));
    } else if (sustained) {
      ev.push({ beat: 0, notes: notes, dur: 4, stagger: 0 });
    } else {
      ev.push({ beat: 0, notes: notes, dur: 2, stagger: 0.012 });
      ev.push({ beat: 2, notes: notes, dur: 2, stagger: 0.012 });
    }
    return ev;
  }

  // Schedule a chord starting at time t, lasting `beats` beats (4 = a full bar, 2 = half a bar).
  Synth.prototype.bar = function (inst, rhythm, midiNotes, t, beatDur, vel, beats) {
    const meta = INSTRUMENTS[inst] || INSTRUMENTS.piano, len = beats || 4;
    pattern(rhythm, meta.sustained, midiNotes).filter((e) => e.beat < len).forEach((e) => {
      const dur = Math.min(e.dur, len - e.beat);
      e.notes.forEach((m, i) => this.note(inst, m, t + e.beat * beatDur + i * e.stagger, dur * beatDur, vel));
    });
  };

  Synth.prototype.click = function (t, accent, dest) {
    const ctx = this.ctx;
    const o = osc(ctx, 'square', accent ? 1500 : 1000, t, t + 0.05);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.18, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
    o.connect(g); g.connect(dest);
  };

  root.SASynth = { Synth: Synth, INSTRUMENTS: INSTRUMENTS };
})(self);
