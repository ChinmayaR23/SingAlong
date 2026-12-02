/* Sing-Along Chords: app wiring. Two modes:
   Live     - chords follow your voice as you sing.
   Accurate - sing a phrase first, check the chords found for it, then sing along with them on loop. */
(function () {
  'use strict';
  const E = self.SAEngine, S = self.SASynth;
  const $ = (id) => document.getElementById(id);

  const cfg = { instrument: 'piano', style: 'simple', rhythm: 'sustain', segBeats: 4, keyMode: 'auto', manualKey: '7-major', bpm: 90, volume: 0.7, click: true, cam: true, include: true, phrase: 4 };
  const run = {
    ctx: null, synth: null, master: null, recSend: null, recDest: null, clickBus: null,
    micStream: null, videoTracks: [], analyser: null, timeBuf: null,
    timers: [], queue: [], raf: 0, clock: null,
    segStart: 0, segDur: 4, barHist: new Array(12).fill(0), keyHist: new Array(12).fill(0),
    key: null, keyConf: 0, chord: null, history: [], curSnap: null,
    lastMidi: null, lastMf: null, stable: 0, lastSeen: 0, recent: [], maxRms: 0, sessionStart: 0, warnedSilent: false, warnedCam: false,
    recorder: null, chunks: [], recStart: 0, recWall: 0, chordLog: [], recording: false
  };
  const ui = { view: 'modes', mode: null, step: 1, playback: false, capturing: false, looping: false, previewing: false };
  const acc = { frames: [], nBars: 4, analysis: null, chords: [], sel: 0, segBeats: 4, keyForce: null, lastRel: 0, curBar: -1 };
  let takes = [], selectedTake = null;

  /* ---------- helpers ---------- */
  const fmt = (s) => { s = Math.max(0, Math.floor(s)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const parseKey = (v) => { const p = v.split('-'); return { tonic: +p[0], mode: p[1] }; };
  const nameOf = (ch, key) => E.chordName(ch, cfg.style, E.useFlatsFor(key));
  const subOf = (ch, key) => E.chordLong(ch, E.useFlatsFor(key));
  function say(msg) { $('start-msg').textContent = msg; }
  function status(msg) { const el = $('stage-status'); el.textContent = msg || ''; el.hidden = !msg; }
  function schedUI(t, fn) { run.queue.push({ t: t, fn: fn }); run.queue.sort((a, b) => a.t - b.t); }
  function setBeatTag(text) { const el = $('tag-beat'); el.textContent = text; el.hidden = !text || ui.playback; }

  /* ---------- settings UI ---------- */
  function buildOptions(containers, items, key, after) {
    containers = [].concat(containers);
    const sync = () => containers.forEach((c) => Array.prototype.forEach.call(c.children, (b, i) => b.setAttribute('aria-pressed', String(cfg[key] === items[i][0]))));
    containers.forEach((c) => {
      c.innerHTML = '';
      items.forEach((it) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'opt'; b.textContent = it[1];
        b.addEventListener('click', () => { cfg[key] = it[0]; sync(); if (after) after(); });
        c.appendChild(b);
      });
    });
    sync();
  }
  buildOptions($('inst'), Object.keys(S.INSTRUMENTS).map((k) => [k, S.INSTRUMENTS[k].label]), 'instrument');
  buildOptions($('seg-style'), [['simple', 'Simple'], ['sevenths', '7ths'], ['rich', 'Rich']], 'style', refreshNames);
  buildOptions($('seg-rhythm'), [['sustain', 'Sustain'], ['arp', 'Arpeggio'], ['strum', 'Strum']], 'rhythm');
  buildOptions([$('seg-rate'), $('seg-rate2')], [[4, 'Every bar'], [2, 'Every 2 beats']], 'segBeats', onRateChange);
  buildOptions($('seg-key'), [['auto', 'Auto-detect'], ['manual', 'Manual']], 'keyMode', applyKeyMode);
  buildOptions($('seg-phrase'), [[4, '4 bars'], [8, '8 bars']], 'phrase');

  function fillKeySelect(el) {
    for (let t = 0; t < 12; t++) ['major', 'minor'].forEach((m) => {
      const o = document.createElement('option');
      o.value = t + '-' + m; o.textContent = E.pcName(t, E.useFlatsFor({ tonic: t, mode: m })) + ' ' + m;
      el.appendChild(o);
    });
  }
  const sel = $('key-select');
  fillKeySelect(sel); sel.value = cfg.manualKey;
  sel.addEventListener('change', () => { cfg.manualKey = sel.value; applyKeyMode(); });
  const accKey = $('acc-key');
  const autoOpt = document.createElement('option'); autoOpt.value = 'auto'; autoOpt.textContent = 'Auto-detected'; accKey.appendChild(autoOpt);
  fillKeySelect(accKey);
  accKey.addEventListener('change', () => { acc.keyForce = accKey.value === 'auto' ? null : parseKey(accKey.value); analyse(); renderCheck(); });

  function applyKeyMode() {
    const manual = cfg.keyMode === 'manual';
    $('key-pick').hidden = !manual; $('key-help').hidden = manual;
    if (manual) setKey(parseKey(cfg.manualKey), 1); else { run.key = null; run.keyHist.fill(0); showKey(); }
    if (ui.mode === 'accurate' && acc.frames.length) { analyse(); renderCheck(); }
  }
  $('vol').addEventListener('input', (e) => { cfg.volume = e.target.value / 100; if (run.master) run.master.gain.value = cfg.volume; });
  $('bpm').addEventListener('input', (e) => { cfg.bpm = +e.target.value; $('bpm-label').textContent = cfg.bpm; $('chip-bpm').textContent = cfg.bpm + ' BPM'; });

  function setClick(on) {
    cfg.click = on; $('click').checked = on;
    const b = $('btn-click'); b.setAttribute('aria-pressed', String(on)); b.textContent = on ? 'Metronome: on' : 'Metronome: off';
    if (run.clickBus) run.clickBus.gain.value = on ? 1 : 0;
  }
  $('click').addEventListener('change', (e) => setClick(e.target.checked));
  $('btn-click').addEventListener('click', () => setClick(!cfg.click));
  function toggleBtn(btn, key, onText, offText, after) {
    btn.addEventListener('click', () => { cfg[key] = !cfg[key]; btn.setAttribute('aria-pressed', String(cfg[key])); btn.textContent = cfg[key] ? onText : offText; if (after) after(); });
  }
  toggleBtn($('btn-cam'), 'cam', 'Camera on', 'Camera off', () => run.videoTracks.forEach((t) => { t.enabled = cfg.cam; }));
  toggleBtn($('btn-inc'), 'include', 'Chords in recording: on', 'Chords in recording: off', () => { if (run.recSend) run.recSend.gain.value = cfg.include ? 1 : 0; });

  /* ---------- key ---------- */
  function showKey() {
    const k = ui.mode === 'accurate' && acc.analysis ? acc.analysis.key : run.key;
    $('chip-key').textContent = k ? E.keyName(k) : 'listening…';
    $('chip-conf').textContent = ui.mode === 'live' && run.key && cfg.keyMode === 'auto' ? '· ' + Math.round(run.keyConf * 100) + '% sure' : '';
  }
  function setKey(key, conf) { run.key = key; run.keyConf = conf; showKey(); refreshNames(); }
  function updateKey() {
    if (ui.mode !== 'live' || cfg.keyMode !== 'auto') return;
    if (sum(run.keyHist) < 1.2) return;
    const est = E.estimateKey(run.keyHist, { majorBias: 0.08 });
    if (!run.key) return setKey({ tonic: est.tonic, mode: est.mode }, est.confidence);
    const cur = est.scores.find((s) => s.tonic === run.key.tonic && s.mode === run.key.mode);
    if (est.r > (cur ? cur.r : -1) + 0.1) setKey({ tonic: est.tonic, mode: est.mode }, est.confidence);
    else { run.keyConf = Math.max(est.confidence, 0.3); showKey(); }
  }

  /* ---------- pitch loop (shared) ---------- */
  function pitchTick() {
    const an = run.analyser;
    if (!an) return;
    an.getFloatTimeDomainData(run.timeBuf);
    const now = run.ctx.currentTime, dt = 0.025;
    let rms = 0;
    for (let i = 0; i < run.timeBuf.length; i += 4) rms += run.timeBuf[i] * run.timeBuf[i];
    rms = Math.sqrt(rms / (run.timeBuf.length / 4));
    const db = rms > 0 ? 20 * Math.log10(rms) : -90;
    const lit = Math.max(0, Math.min(8, Math.round((db + 60) / 7.5)));
    Array.prototype.forEach.call($('meter').children, (s, i) => { s.className = i < lit ? (i >= 6 ? 'hot' : 'on') : ''; });
    if (rms > run.maxRms) run.maxRms = rms;
    if (now - run.sessionStart > 3 && run.maxRms < 0.0015 && !run.warnedSilent) { run.warnedSilent = true; status('I cannot hear your microphone. Check the Microphone choice under Devices, and your computer\'s input volume.'); }
    if (run.warnedSilent && rms > 0.004) { run.warnedSilent = false; if (!run.warnedCam) status(''); }

    const r = E.detectPitch(run.timeBuf, run.ctx.sampleRate, { gate: 0.002, threshold: 0.2 });
    if (r && r.clarity > 0.68) {
      const flats = run.key ? E.useFlatsFor(run.key) : false;
      const n = E.noteInfo(r.freq, flats), mf = E.freqToMidiFloat(r.freq);
      if (run.lastMf !== null && Math.abs(mf - run.lastMf) < 0.8) run.stable++; else run.stable = 1;
      run.lastMf = mf; run.lastMidi = n.midi;
      if (run.stable >= 3) {
        run.lastSeen = now;
        const w = r.clarity * dt;
        if (ui.capturing) captureNote(n, w, now);
        else if (ui.mode === 'live' && run.clock) liveNote(n, w, now, dt);
        $('note-now').textContent = n.name;
        $('cents-text').textContent = (n.cents > 0 ? '+' : '') + n.cents + ' cents';
        $('tuner-dot').style.left = 50 + Math.max(-50, Math.min(50, n.cents)) + '%';
        if (run.recent[run.recent.length - 1] !== n.name) { run.recent.push(n.name); if (run.recent.length > 4) run.recent.shift(); $('recent').textContent = run.recent.join(' · '); }
      }
    } else {
      run.stable = 0; run.lastMf = null;
      if (now - run.lastSeen > 0.4) { $('note-now').textContent = '–'; $('cents-text').textContent = '–'; $('tuner-dot').style.left = '50%'; }
    }
  }

  /* ---------- beat clock ---------- */
  // o: {segBeats, countInBars, fixed, endBeats, onBeat(info), onSegment(idx, t, beatDur), onEnd()}
  function startClock(o) {
    stopClock();
    const ctx = run.ctx, bd = 60 / cfg.bpm;
    const c = { o: o, beat: 0, next: ctx.currentTime + 0.2, countBeats: (o.countInBars || 0) * 4, segBeats: o.segBeats || 4, beatDur: bd, done: false };
    c.zeroT = c.next + c.countBeats * bd;
    c.bus = ctx.createGain(); c.bus.connect(run.master);
    run.synth.out = c.bus;
    run.clock = c;
    c.timer = setInterval(() => clockTick(c), 25);
    clockTick(c);
  }
  function clockTick(c) {
    const ctx = run.ctx;
    if (!ctx || run.clock !== c || c.done) return;
    while (c.next < ctx.currentTime + 0.15) {
      const t = c.next, beat = c.beat, rel = beat - c.countBeats;
      const bd = c.o.fixed ? c.beatDur : 60 / cfg.bpm;
      run.synth.click(t, beat % 4 === 0, run.clickBus);
      if (c.o.onBeat) schedUI(t, () => c.o.onBeat({ beat: beat, rel: rel }));
      if (rel >= 0 && rel % c.segBeats === 0) {
        run.segStart = t; run.segDur = bd * c.segBeats;
        if (c.o.onSegment) c.o.onSegment(rel / c.segBeats, t, bd);
      }
      if (c.o.endBeats && rel + 1 >= c.o.endBeats) {
        c.done = true; clearInterval(c.timer);
        schedUI(t + bd, () => { if (run.clock === c && c.o.onEnd) c.o.onEnd(); });
        return;
      }
      c.beat++; c.next += bd;
    }
  }
  function stopClock() {
    const c = run.clock;
    if (!c) return;
    clearInterval(c.timer);
    run.clock = null; run.queue = [];
    if (run.ctx) { // silence anything scheduled ahead
      c.bus.gain.setTargetAtTime(0, run.ctx.currentTime, 0.03);
      setTimeout(() => { try { c.bus.disconnect(); } catch (e) { /* closed */ } }, 400);
    }
  }

  /* ---------- LIVE mode ---------- */
  function startLive(countIn) {
    run.history = []; run.curSnap = null; run.chord = null; run.recent = [];
    run.barHist.fill(0);
    if (cfg.keyMode === 'auto') { run.key = null; run.keyHist.fill(0); } else run.key = parseKey(cfg.manualKey);
    showKey(); renderTimeline();
    startClock({
      segBeats: cfg.segBeats, countInBars: countIn === undefined ? 1 : countIn, fixed: false,
      onBeat: (i) => { if (ui.mode !== 'live') return; setBeatTag(i.rel < 0 ? 'Count-in ' + (i.beat + 1) : 'Bar ' + (Math.floor(i.rel / 4) + 1) + ' · beat ' + (i.rel % 4 + 1)); },
      onSegment: liveSegment
    });
    layout();
  }
  function liveNote(n, w, now, dt) {
    const prog = Math.min(1, Math.max(0, (now - run.segStart) / run.segDur));
    run.barHist[n.pc] += w * (0.5 + prog);
    for (let i = 0; i < 12; i++) run.keyHist[i] *= 1 - dt / 20;
    run.keyHist[n.pc] += w;
  }
  function liveSegment(idx, t, bd) {
    let key = run.key;
    if (!key && sum(run.barHist) > 0.4) { const e = E.estimateKey(run.barHist, { majorBias: 0.08 }); key = { tonic: e.tonic, mode: e.mode }; }
    if (key) {
      const res = E.chooseChord(key, run.barHist, run.chord ? run.chord.ch : null);
      if (!res.silent) run.chord = { ch: res.chord, key: key };
    }
    run.barHist.fill(0);
    const cur = run.chord, segBeats = run.clock.segBeats;
    if (cur) run.synth.bar(cfg.instrument, cfg.rhythm, E.voicing(cur.ch, cfg.style), t, bd, 0.9, segBeats);
    const snap = cur ? { ch: cur.ch, key: cur.key } : null;
    schedUI(t, () => onLiveSegment(snap, t));
  }
  function onLiveSegment(snap, t) {
    run.history.push(snap ? { name: nameOf(snap.ch, snap.key), roman: snap.ch.roman } : { name: '·', roman: 'listening' });
    run.curSnap = snap;
    renderTimeline(); showLiveChord();
    if (run.recording && snap) run.chordLog.push({ t: Math.max(0, t - run.recStart), name: nameOf(snap.ch, snap.key), sub: subOf(snap.ch, snap.key) });
  }
  function showLiveChord() {
    if (ui.mode !== 'live' || ui.playback) return;
    const s = run.curSnap;
    $('chord-badge').hidden = false; $('chord-next-box').hidden = true;
    $('chord-name').textContent = s ? nameOf(s.ch, s.key) : '–';
    $('chord-sub').textContent = s ? subOf(s.ch, s.key) : 'sing something…';
  }
  function renderTimeline() {
    const el = $('timeline'), h = run.history, start = Math.max(0, h.length - 6);
    el.innerHTML = '';
    for (let i = 0; i < 8; i++) {
      const e = h[start + i], d = document.createElement('div');
      d.className = 'bar ' + (!e ? 'empty' : start + i === h.length - 1 ? 'now' : 'past');
      d.innerHTML = '<b></b><span></span>';
      d.firstChild.textContent = e ? e.name : '·'; d.lastChild.textContent = e ? e.roman : '';
      el.appendChild(d);
    }
  }

  /* ---------- ACCURATE mode: step 1, sing a phrase ---------- */
  function startCapture() {
    acc.frames = []; acc.nBars = cfg.phrase; acc.lastRel = 0; acc.curBar = -1;
    ui.capturing = true; status('');
    renderProgress();
    startClock({
      segBeats: 4, countInBars: 1, fixed: true, endBeats: acc.nBars * 4,
      onBeat: (i) => {
        if (i.rel < 0) setBeatTag('Count-in ' + (i.beat + 1));
        else { acc.curBar = Math.floor(i.rel / 4); setBeatTag('Listening · bar ' + (acc.curBar + 1) + ' of ' + acc.nBars + ' · beat ' + (i.rel % 4 + 1)); renderProgress(); }
      },
      onEnd: () => finishCapture(false)
    });
    layout();
  }
  function captureNote(n, w, now) {
    const c = run.clock;
    if (!c) return;
    const rel = (now - (run.ctx.outputLatency || 0) - c.zeroT) / c.beatDur; // beats since the phrase started
    if (rel >= 0 && rel < acc.nBars * 4) { acc.frames.push({ beat: rel, pc: n.pc, w: w }); if (rel > acc.lastRel) acc.lastRel = rel; }
  }
  function finishCapture(early) {
    ui.capturing = false;
    stopClock();
    if (early) acc.nBars = Math.max(1, Math.min(acc.nBars, Math.ceil((acc.lastRel + 0.01) / 4)));
    setBeatTag('');
    if (sum(acc.frames.map((f) => f.w)) < 0.4) {
      status('I did not hear enough singing. Move closer to the mic, sing a little louder, and try again.');
      acc.frames = []; layout(); return;
    }
    status('');
    analyse();
    ui.step = 2; acc.sel = Math.max(0, acc.analysis.segs.findIndex((s) => s.low));
    renderCheck(); layout();
  }
  function renderProgress() {
    const el = $('progress'); el.innerHTML = '';
    for (let i = 0; i < acc.nBars; i++) {
      const d = document.createElement('div');
      d.className = 'pbar' + (ui.capturing && i < acc.curBar ? ' done' : '') + (ui.capturing && i === acc.curBar ? ' now' : '');
      d.textContent = 'Bar ' + (i + 1);
      el.appendChild(d);
    }
  }
  $('btn-sing').addEventListener('click', () => { ui.capturing ? finishCapture(true) : startCapture(); });

  /* ---------- ACCURATE mode: step 2, check the chords ---------- */
  function analyse() {
    const force = cfg.keyMode === 'manual' ? parseKey(cfg.manualKey) : acc.keyForce;
    const r = E.analysePhrase(acc.frames, { nBars: acc.nBars, segBeats: cfg.segBeats, key: force || undefined });
    acc.analysis = r; acc.chords = r.segs.map((s) => s.chord); acc.segBeats = cfg.segBeats;
    acc.sel = Math.min(acc.sel, acc.chords.length - 1);
    showKey();
  }
  function segLabel(i) {
    if (acc.segBeats === 4) return 'Bar ' + (i + 1);
    return 'Bar ' + (Math.floor(i / 2) + 1) + (i % 2 ? 'b' : 'a');
  }
  function renderCheck() {
    if (!acc.analysis) return;
    const key = acc.analysis.key, segs = acc.analysis.segs, flats = E.useFlatsFor(key);
    accKey.options[0].textContent = 'Auto: ' + E.keyName(key);
    accKey.value = cfg.keyMode === 'manual' ? cfg.manualKey : acc.keyForce ? acc.keyForce.tonic + '-' + acc.keyForce.mode : 'auto';
    accKey.disabled = cfg.keyMode === 'manual';
    const grid = $('acc-grid'); grid.innerHTML = '';
    segs.forEach((s, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'cbar'; b.id = 'cbar-' + i;
      b.setAttribute('aria-pressed', String(i === acc.sel));
      b.setAttribute('aria-label', segLabel(i) + ', chord ' + nameOf(acc.chords[i], key));
      const notes = s.silent ? 'Nothing heard' : 'You sang ' + s.notes.map((pc) => E.pcName(pc, flats)).join(' ');
      b.innerHTML = '<span class="l"></span><span class="c"></span><span class="s"></span>' + (s.low ? '<span class="q" aria-hidden="true">?</span>' : '');
      b.children[0].textContent = segLabel(i); b.children[1].textContent = nameOf(acc.chords[i], key); b.children[2].textContent = notes;
      b.addEventListener('click', () => { acc.sel = i; renderCheck(); });
      grid.appendChild(b);
    });
    $('alt-label').textContent = 'Other chords that fit ' + segLabel(acc.sel).toLowerCase() + '. Tap one to swap it in.';
    const alts = $('alts'); alts.innerHTML = '';
    segs[acc.sel].alts.forEach((ch) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'alt'; b.textContent = nameOf(ch, key);
      b.setAttribute('aria-pressed', String(ch.root === acc.chords[acc.sel].root && ch.quality === acc.chords[acc.sel].quality));
      b.addEventListener('click', () => { acc.chords[acc.sel] = ch; renderCheck(); });
      alts.appendChild(b);
    });
    renderLoopGrid(-1, -1);
  }
  $('btn-again').addEventListener('click', () => { stopLoop(); goStep(1); });
  $('btn-go').addEventListener('click', () => { stopLoop(); goStep(3); });
  $('btn-listen').addEventListener('click', () => { if (ui.looping && ui.previewing) stopLoop(); else startLoop('preview'); });

  /* ---------- ACCURATE mode: loop (preview, practice, record) ---------- */
  function startLoop(kind) {
    if (!acc.chords.length || !run.ctx) return;
    const n = acc.chords.length, preview = kind === 'preview';
    stopLoop();
    ui.looping = true; ui.previewing = preview;
    startClock({
      segBeats: acc.segBeats, countInBars: preview ? 0 : 1, fixed: true, endBeats: preview ? n * acc.segBeats : 0,
      onBeat: (i) => { if (!preview && i.rel < 0) setBeatTag('Count-in ' + (i.beat + 1)); },
      onSegment: (idx, t, bd) => {
        const k = idx % n, ch = acc.chords[k];
        run.synth.bar(cfg.instrument, cfg.rhythm, E.voicing(ch, cfg.style), t, bd, 0.9, acc.segBeats);
        schedUI(t, () => onLoopSegment(idx, k, t));
      },
      onEnd: () => stopLoop()
    });
    layout();
  }
  function stopLoop() {
    if (!ui.looping) return;
    ui.looping = false; ui.previewing = false;
    stopClock();
    renderLoopGrid(-1, -1); setBeatTag('');
    Array.prototype.forEach.call($('acc-grid').children, (c) => { c.style.outline = 'none'; });
    $('chord-badge').hidden = true;
    if (run.recording) stopRecording();
    layout();
  }
  function onLoopSegment(idx, k, t) {
    if (!ui.looping) return;
    const key = acc.analysis.key, n = acc.chords.length;
    const now = acc.chords[k], next = acc.chords[(k + 1) % n];
    if (ui.previewing) { Array.prototype.forEach.call($('acc-grid').children, (c, i) => { c.style.outline = i === k ? '3px solid #5ED0C3' : 'none'; }); return; }
    $('chord-badge').hidden = false; $('chord-next-box').hidden = false;
    $('chord-name').textContent = nameOf(now, key); $('chord-sub').textContent = 'now';
    $('chord-next').textContent = nameOf(next, key);
    setBeatTag('Loop ' + (Math.floor(idx / n) + 1) + ' · ' + segLabel(k).toLowerCase() + ' of ' + (acc.segBeats === 4 ? n : n / 2));
    renderLoopGrid(k, (k + 1) % n);
    if (run.recording) run.chordLog.push({ t: Math.max(0, t - run.recStart), name: nameOf(now, key), sub: segLabel(k) });
  }
  function renderLoopGrid(now, next) {
    if (!acc.analysis) return;
    const key = acc.analysis.key, el = $('loop-grid');
    el.innerHTML = '';
    el.style.gridTemplateColumns = 'repeat(' + Math.min(8, acc.chords.length) + ', minmax(0, 1fr))';
    acc.chords.forEach((ch, i) => {
      const d = document.createElement('div');
      d.className = 'bar ' + (i === now ? 'now' : 'past');
      if (i !== now) d.style.color = 'var(--text)';
      if (i === next) d.style.borderColor = 'var(--amber)';
      d.innerHTML = '<b></b>'; d.firstChild.textContent = nameOf(ch, key);
      el.appendChild(d);
    });
  }
  $('btn-practice').addEventListener('click', () => { if (ui.looping && !ui.previewing) stopLoop(); else startLoop('practice'); });

  /* ---------- steps, modes, guide ---------- */
  function goStep(n) {
    if (n > 1 && !acc.analysis) return;
    if (ui.looping) stopLoop();
    if (ui.capturing) { ui.capturing = false; stopClock(); setBeatTag(''); }
    ui.step = n; status('');
    if (n === 2) renderCheck();
    layout();
  }
  function renderStepper() {
    const el = $('stepper'); el.innerHTML = '';
    ['Sing a phrase', 'Check the chords', 'Play along'].forEach((label, i) => {
      const n = i + 1, li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button';
      b.className = ui.step === n ? 'cur' : ui.step > n ? 'done' : '';
      b.disabled = n > 1 && !acc.analysis;
      if (ui.step === n) b.setAttribute('aria-current', 'step');
      b.innerHTML = '<span class="n"></span><span></span>';
      b.firstChild.textContent = ui.step > n ? '✓' : String(n); b.lastChild.textContent = label;
      b.addEventListener('click', () => goStep(n));
      li.appendChild(b); el.appendChild(li);
    });
  }
  const GUIDE = {
    live: { title: 'How Live mode works', tip: 'Live mode guesses your key as you sing, so the first bars may be off. Want chords that fit your tune better? Choose Change mode, then Accurate.', list: ['Put on your headphones.', 'Allow your mic and wait for the 4 count-in clicks.', 'Sing anything. Chords follow your notes, a little behind your voice.', 'Press Record to capture a video of yourself with the chords.'] },
    1: { title: 'What to do now', tip: 'Sing the part of the song that repeats, like the chorus. Hum or sing "la" if you do not remember the words.', list: ['Put on your headphones.', 'Choose a phrase length. 4 bars is about 11 seconds at 90 BPM.', 'Press Start. You will hear 4 clicks.', 'Sing your tune in time with the clicks. Keep each note steady.', 'When the bars have filled, we move on to the chords.'] },
    2: { title: 'Check your chords', tip: 'Bars marked with a red ? were hard to hear. Check those first. If the key looks wrong, change it at the top.', list: ['Press Listen to hear all the chords once.', 'Tap a bar to see other chords that fit it.', 'Tap a chord to swap it in.', 'When it sounds right, press Looks good.'] },
    3: { title: 'Sing along', tip: 'The chords are saved now, so you can sing the phrase as many times as you like.', list: ['Press Practice to rehearse, or Record to capture a video.', 'Sing the phrase. The chords loop, and the next chord is always shown.', 'Press Stop when you are done. Your take is saved.', 'Not happy with a chord? Go back and edit the chords.'] }
  };
  function renderGuide() {
    const g = ui.mode === 'live' ? GUIDE.live : GUIDE[ui.step];
    $('guide-title').textContent = g.title; $('guide-tip').textContent = g.tip;
    const ol = $('guide-list'); ol.innerHTML = '';
    g.list.forEach((t, i) => { const li = document.createElement('li'); li.innerHTML = '<b></b><span></span>'; li.firstChild.textContent = i + 1; li.lastChild.textContent = t; ol.appendChild(li); });
  }

  function layout() {
    const modes = ui.view === 'modes';
    $('view-modes').hidden = !modes; $('view-work').hidden = modes;
    $('btn-change-mode').hidden = modes; $('chip-mode').hidden = modes;
    $('chip-key-wrap').hidden = modes; $('chip-bpm-wrap').hidden = modes;
    if (modes) return;
    const live = ui.mode === 'live', accm = ui.mode === 'accurate', sess = !!run.ctx, pb = ui.playback, step = ui.step;
    const stepSing = accm && step === 1 && !pb, stepCheck = accm && step === 2 && !pb, stepLoop = accm && step === 3 && !pb;
    const chip = $('chip-mode'); chip.textContent = live ? 'Live mode' : 'Accurate mode'; chip.className = 'chip modechip' + (accm ? ' acc' : '');
    $('stepper').hidden = !accm; if (accm) renderStepper();
    $('stage-card').hidden = stepCheck;
    $('stage-empty').hidden = sess || pb;
    $('stage-video').hidden = !sess && !pb;
    $('tag-play').hidden = !pb; $('tag-rec').hidden = !run.recording;
    $('tag-beat').hidden = pb || !$('tag-beat').textContent;
    const rec = (live || stepLoop) && sess;
    $('btn-back').hidden = !pb;
    $('btn-sing').hidden = !(stepSing && sess); $('seg-phrase').hidden = !(stepSing && sess && !ui.capturing);
    $('btn-sing').textContent = ui.capturing ? 'Stop and find chords' : 'Start'; $('btn-sing').classList.toggle('stopping', ui.capturing);
    $('btn-rec').hidden = pb || !rec; $('btn-inc').hidden = pb || !rec;
    $('btn-practice').hidden = !(stepLoop && sess); $('btn-practice').textContent = ui.looping && !ui.previewing ? 'Stop practice' : 'Practice';
    $('btn-listen').textContent = ui.looping && ui.previewing ? 'Stop listening' : 'Listen to the chords';
    $('meter-wrap').hidden = pb || !sess; $('btn-click').hidden = pb || !sess; $('btn-cam').hidden = pb || !sess; $('btn-stop').hidden = pb || !sess;
    $('acc-progress').hidden = !stepSing; $('acc-check').hidden = !stepCheck; $('loop-card').hidden = !stepLoop;
    $('live-timeline').hidden = !(live && !pb);
    $('sing-card').hidden = !(sess && !pb && (live || stepSing || stepLoop));
    $('ready-note').hidden = !(stepSing && sess && !ui.capturing);
    const badge = (live && sess && run.curSnap) || (stepLoop && ui.looping && !ui.previewing) || pb;
    if (!badge) $('chord-badge').hidden = true;
    $('chord-next-box').hidden = !stepLoop || pb;
    if (live && sess && !pb) showLiveChord();
    renderGuide(); showKey();
  }

  function chooseMode(m) {
    stopSession();
    ui.mode = m; ui.view = 'work'; ui.step = 1; ui.playback = false; acc.keyForce = null;
    if (m === 'accurate') { acc.frames = []; acc.analysis = null; acc.chords = []; }
    layout();
    startSession();
  }
  $('pick-live').addEventListener('click', () => chooseMode('live'));
  $('pick-accurate').addEventListener('click', () => chooseMode('accurate'));
  $('btn-change-mode').addEventListener('click', () => { stopSession(); ui.view = 'modes'; ui.playback = false; layout(); window.scrollTo(0, 0); });

  function refreshNames() {
    if (ui.mode === 'accurate' && acc.analysis) renderCheck();
    if (ui.mode === 'live') { renderTimeline(); showLiveChord(); }
  }
  function onRateChange() {
    if (ui.mode === 'accurate' && acc.frames.length && acc.analysis) {
      stopLoop(); analyse(); if (ui.step === 3) ui.step = 2;
      renderCheck(); layout();
    } else if (ui.mode === 'live' && run.ctx && !ui.playback) startLive(0);
  }

  /* ---------- session (mic, camera, audio graph) ---------- */
  async function startSession() {
    if (run.ctx) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { say('This browser cannot use the microphone here. Open the page over https in Chrome, Edge, Firefox or Safari.'); return false; }
    const AC = self.AudioContext || self.webkitAudioContext;
    const ctx = new AC({ latencyHint: 'interactive' });
    await ctx.resume();
    let stream, camProblem = '';
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 };
    if ($('mic-select').value) audio.deviceId = { exact: $('mic-select').value };
    const video = { width: { ideal: 1280 }, height: { ideal: 720 } };
    if ($('cam-select').value) video.deviceId = { exact: $('cam-select').value }; else video.facingMode = 'user';
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: audio, video: video }); }
    catch (e) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audio });
        camProblem = e && e.name === 'NotAllowedError' ? 'Camera is blocked. Allow it in the address bar (camera icon), then press Stop session and start again. Voice and chords still work.' : 'No working camera found (it may be in use by another app). Voice and chords still work.';
      } catch (e2) { ctx.close(); say(e2 && e2.name === 'NotFoundError' ? 'No microphone found.' : 'Microphone blocked. Allow it in the address bar, then press the button again.'); return false; }
    }
    fillDevices();
    run.ctx = ctx; run.micStream = stream; run.videoTracks = stream.getVideoTracks();
    run.videoTracks.forEach((t) => { t.enabled = cfg.cam; });

    run.master = ctx.createGain(); run.master.gain.value = cfg.volume;
    const comp = ctx.createDynamicsCompressor();
    run.master.connect(comp); comp.connect(ctx.destination);
    run.clickBus = ctx.createGain(); run.clickBus.gain.value = cfg.click ? 1 : 0; run.clickBus.connect(ctx.destination);
    run.recDest = ctx.createMediaStreamDestination();
    run.recSend = ctx.createGain(); run.recSend.gain.value = cfg.include ? 1 : 0;
    comp.connect(run.recSend); run.recSend.connect(run.recDest);
    run.synth = new S.Synth(ctx, run.master);

    const src = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
    run.analyser = ctx.createAnalyser(); run.analyser.fftSize = 2048;
    run.timeBuf = new Float32Array(2048);
    src.connect(run.analyser);
    src.connect(run.recDest); // your voice goes to the recording, never to the speakers

    const v = $('stage-video');
    v.srcObject = new MediaStream(run.videoTracks);
    v.className = 'mirror'; v.muted = true; v.controls = false; v.hidden = false;
    v.onloadedmetadata = () => v.play().catch(() => {});
    if (run.videoTracks.length) {
      v.play().catch(() => {});
      run.videoTracks[0].onmute = () => { run.warnedCam = true; status('The camera is not sending a picture. Is another app using it?'); };
      run.videoTracks[0].onunmute = () => { run.warnedCam = false; status(''); };
    }
    run.warnedCam = !!camProblem; run.warnedSilent = false; run.maxRms = 0; run.lastMf = null; run.sessionStart = ctx.currentTime;
    status(camProblem);
    run.timers.push(setInterval(pitchTick, 25), setInterval(updateKey, 400));
    run.raf = requestAnimationFrame(frame);
    if (ui.mode === 'live') startLive(); else layout();
    return true;
  }
  $('btn-start').addEventListener('click', startSession);

  function frame() {
    if (!run.ctx) return;
    const now = run.ctx.currentTime;
    while (run.queue.length && run.queue[0].t <= now) run.queue.shift().fn();
    if (run.recording) $('rec-time').textContent = 'REC ' + fmt((performance.now() - run.recWall) / 1000);
    run.raf = requestAnimationFrame(frame);
  }

  function fillDevices() {
    if (!navigator.mediaDevices.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices().then((list) => {
      [['audioinput', 'mic-select', 'Default microphone'], ['videoinput', 'cam-select', 'Default camera']].forEach((row) => {
        const el = $(row[1]), cur = el.value;
        el.innerHTML = '';
        const d0 = document.createElement('option'); d0.value = ''; d0.textContent = row[2]; el.appendChild(d0);
        list.filter((d) => d.kind === row[0] && d.deviceId).forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || (row[0] === 'audioinput' ? 'Microphone ' : 'Camera ') + (i + 1); el.appendChild(o); });
        el.value = cur;
      });
    }).catch(() => {});
  }
  ['mic-select', 'cam-select'].forEach((id) => $(id).addEventListener('change', async () => { if (run.ctx) { stopSession(); await startSession(); } }));

  function stopSession() {
    status('');
    if (run.recording) stopRecording();
    ui.capturing = false; ui.looping = false; ui.previewing = false;
    stopClock();
    run.timers.forEach(clearInterval); run.timers = [];
    cancelAnimationFrame(run.raf);
    if (run.micStream) run.micStream.getTracks().forEach((t) => t.stop());
    if (run.ctx) run.ctx.close();
    run.ctx = null; run.analyser = null; run.queue = []; run.micStream = null; run.videoTracks = []; run.curSnap = null;
    if (!ui.playback) $('stage-video').srcObject = null;
    setBeatTag('');
    $('chord-badge').hidden = true;
    layout();
  }
  $('btn-stop').addEventListener('click', stopSession);

  /* ---------- recording ---------- */
  function pickMime(hasVideo) {
    const list = hasVideo ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'] : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    for (const m of list) if (self.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
    return '';
  }
  async function startRecording() {
    if (!self.MediaRecorder) { say('Recording is not supported in this browser.'); return; }
    if (!run.ctx && !(await startSession())) return;
    // In Accurate mode, recording means singing along with the chord loop.
    if (ui.mode === 'accurate' && (!ui.looping || ui.previewing)) startLoop('record');
    const hasVideo = run.videoTracks.length > 0;
    const mime = pickMime(hasVideo);
    const rec = new MediaRecorder(new MediaStream(run.recDest.stream.getAudioTracks().concat(run.videoTracks)), mime ? { mimeType: mime } : undefined);
    run.chunks = []; run.recorder = rec;
    rec.ondataavailable = (e) => { if (e.data && e.data.size) run.chunks.push(e.data); };
    const started = performance.now(), ctxStart = run.ctx.currentTime;
    const keyNow = ui.mode === 'accurate' && acc.analysis ? acc.analysis.key : run.key;
    const info = { mode: ui.mode, instrument: cfg.instrument, style: cfg.style, rhythm: cfg.rhythm, key: keyNow ? E.keyName(keyNow) : '' };
    const log = [];
    if (ui.mode === 'live' && run.curSnap) log.push({ t: 0, name: nameOf(run.curSnap.ch, run.curSnap.key), sub: subOf(run.curSnap.ch, run.curSnap.key) });
    rec.onstop = () => {
      const type = rec.mimeType || mime || (hasVideo ? 'video/webm' : 'audio/webm');
      const take = { id: Date.now(), blob: new Blob(run.chunks, { type: type }), mime: type, hasVideo: hasVideo, duration: (performance.now() - started) / 1000, chordLog: log, info: info, created: new Date().toISOString() };
      takes.unshift(take); renderTakes(); db.put(take);
    };
    run.chordLog = log; run.recStart = ctxStart; run.recWall = started; run.recording = true;
    rec.start(1000);
    $('tag-rec').hidden = false;
    $('rec-text').textContent = 'Stop'; $('btn-rec').classList.add('on'); $('btn-rec').setAttribute('aria-label', 'Stop recording');
  }
  function stopRecording() {
    const was = run.recording;
    run.recording = false;
    if (run.recorder && run.recorder.state !== 'inactive') run.recorder.stop();
    $('tag-rec').hidden = true;
    $('rec-text').textContent = 'Record'; $('btn-rec').classList.remove('on'); $('btn-rec').setAttribute('aria-label', 'Start recording');
    if (was && ui.mode === 'accurate' && ui.looping) stopLoop();
  }
  $('btn-rec').addEventListener('click', () => { if (run.recording) stopRecording(); else startRecording(); });

  /* ---------- playback of takes ---------- */
  function openTake(t) {
    if (run.ctx) stopSession();
    selectedTake = t.id; ui.playback = true;
    const v = $('stage-video');
    v.srcObject = null; v.className = 'playing'; v.muted = false; v.controls = true;
    if (v._url) URL.revokeObjectURL(v._url);
    v._url = URL.createObjectURL(t.blob); v.src = v._url;
    const syncChord = () => {
      let cur = null;
      for (const e of t.chordLog) if (e.t <= v.currentTime + 0.05) cur = e;
      $('chord-name').textContent = cur ? cur.name : '–'; $('chord-sub').textContent = cur ? cur.sub : '';
    };
    v.onloadedmetadata = () => { if (v.duration === Infinity) { v.currentTime = 1e101; v.ontimeupdate = () => { v.ontimeupdate = syncChord; v.currentTime = 0; }; } };
    v.ontimeupdate = syncChord;
    layout();
    $('chord-badge').hidden = false; $('chord-next-box').hidden = true; syncChord();
    v.play().catch(() => {});
    renderTakes();
  }
  $('btn-back').addEventListener('click', () => {
    const v = $('stage-video'); v.pause(); v.removeAttribute('src'); v.load(); v.controls = false; v.ontimeupdate = null;
    selectedTake = null; ui.playback = false; $('chord-badge').hidden = true; layout(); renderTakes();
  });

  /* ---------- takes list ---------- */
  function renderTakes() {
    const box = $('takes'); box.innerHTML = '';
    $('takes-empty').hidden = takes.length > 0;
    takes.forEach((t, i) => {
      const n = takes.length - i, d = document.createElement('div');
      d.className = 'take' + (t.id === selectedTake ? ' sel' : '');
      const play = document.createElement('button');
      play.type = 'button'; play.className = 'round'; play.setAttribute('aria-label', 'Play take ' + n);
      play.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z"/></svg>';
      play.addEventListener('click', () => openTake(t));
      const info = document.createElement('div'); info.className = 'info';
      const b = document.createElement('b'); b.textContent = 'Take ' + n;
      const m = document.createElement('span'); m.className = 'muted small';
      m.textContent = fmt(t.duration) + ' · ' + (t.info.mode === 'accurate' ? 'Accurate' : 'Live') + ' · ' + ((S.INSTRUMENTS[t.info.instrument] || {}).label || '') + (t.info.key ? ' · ' + t.info.key : '') + (t.hasVideo ? '' : ' · audio only');
      info.append(b, m);
      const dl = document.createElement('a');
      dl.textContent = t.hasVideo ? 'Download video' : 'Download audio';
      dl.href = URL.createObjectURL(t.blob);
      dl.download = 'singalong-take-' + n + (/mp4/.test(t.mime) ? '.mp4' : '.webm');
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'link'; del.textContent = 'Delete';
      del.addEventListener('click', () => { takes = takes.filter((x) => x.id !== t.id); db.del(t.id); if (selectedTake === t.id) $('btn-back').click(); renderTakes(); });
      d.append(play, info, dl, del);
      box.appendChild(d);
    });
  }

  /* ---------- IndexedDB (takes survive a reload) ---------- */
  const db = (function () {
    let h = null;
    const open = () => h || (h = new Promise((res, rej) => {
      try {
        const r = indexedDB.open('singalong', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('takes', { keyPath: 'id' });
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      } catch (e) { rej(e); }
    }));
    const tx = (mode, fn) => open().then((d) => new Promise((res, rej) => { const t = d.transaction('takes', mode); const out = fn(t.objectStore('takes')); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); })).catch(() => null);
    return {
      put: (x) => tx('readwrite', (s) => s.put(x)),
      del: (id) => tx('readwrite', (s) => s.delete(id)),
      all: () => open().then((d) => new Promise((res) => { const q = d.transaction('takes').objectStore('takes').getAll(); q.onsuccess = () => res(q.result); q.onerror = () => res([]); })).catch(() => [])
    };
  })();

  /* ---------- start ---------- */
  layout();
  renderTimeline(); renderProgress();
  db.all().then((rows) => { takes = (rows || []).sort((a, b) => b.id - a.id); renderTakes(); });
  if (!self.isSecureContext) say('Microphone needs a secure page (https or localhost).');
})();
