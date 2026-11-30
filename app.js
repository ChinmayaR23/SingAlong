/* Sing-Along Chords: app wiring (mic, scheduler, recording, UI). */
(function () {
  'use strict';
  const E = self.SAEngine, S = self.SASynth;
  const $ = (id) => document.getElementById(id);

  const cfg = { instrument: 'piano', style: 'simple', rhythm: 'sustain', keyMode: 'auto', manualKey: '7-major', bpm: 90, volume: 0.7, click: true, cam: true, include: true };
  const run = {
    ctx: null, synth: null, master: null, recSend: null, recDest: null, clickBus: null,
    micStream: null, videoTracks: [], analyser: null, timeBuf: null,
    timers: [], queue: [], raf: 0,
    barIndex: 0, nextBar: 0, barStart: 0, barDur: 0,
    barHist: new Array(12).fill(0), keyHist: new Array(12).fill(0),
    key: null, keyR: 0, chord: null, history: [],
    lastMidi: null, lastMf: null, stable: 0, maxRms: 0, sessionStart: 0, warnedSilent: false, warnedCam: false, lastSeen: 0, recent: [],
    recorder: null, chunks: [], recStart: 0, recWall: 0, chordLog: [], recording: false
  };
  let takes = [], selectedTake = null, mode = 'idle'; // idle | live | playback

  /* ---------- small helpers ---------- */
  const fmt = (s) => { s = Math.max(0, Math.floor(s)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  const flats = () => (run.key ? E.useFlatsFor(run.key) : false);
  function say(msg) { $('start-msg').textContent = msg; }
  function status(msg) { const el = $('stage-status'); el.textContent = msg || ''; el.hidden = !msg; }

  /* ---------- settings UI ---------- */
  function buildOptions(container, items, key, after) {
    container.innerHTML = '';
    items.forEach(([id, label]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'opt'; b.textContent = label;
      b.setAttribute('aria-pressed', String(cfg[key] === id));
      b.addEventListener('click', () => {
        cfg[key] = id;
        Array.prototype.forEach.call(container.children, (c, i) => c.setAttribute('aria-pressed', String(items[i][0] === id)));
        if (after) after();
      });
      container.appendChild(b);
    });
  }
  buildOptions($('inst'), Object.keys(S.INSTRUMENTS).map((k) => [k, S.INSTRUMENTS[k].label]), 'instrument');
  buildOptions($('seg-style'), [['simple', 'Simple'], ['sevenths', '7ths'], ['rich', 'Rich']], 'style', refreshChordLabels);
  buildOptions($('seg-rhythm'), [['sustain', 'Sustain'], ['arp', 'Arpeggio'], ['strum', 'Strum']], 'rhythm');
  buildOptions($('seg-key'), [['auto', 'Auto-detect'], ['manual', 'Manual']], 'keyMode', applyKeyMode);

  const sel = $('key-select');
  for (let t = 0; t < 12; t++) ['major', 'minor'].forEach((m) => {
    const o = document.createElement('option');
    o.value = t + '-' + m; o.textContent = E.pcName(t, E.useFlatsFor({ tonic: t, mode: m })) + ' ' + m;
    sel.appendChild(o);
  });
  sel.value = cfg.manualKey;
  sel.addEventListener('change', () => { cfg.manualKey = sel.value; applyKeyMode(); });

  function applyKeyMode() {
    const manual = cfg.keyMode === 'manual';
    $('key-pick').hidden = !manual;
    $('key-help').hidden = manual;
    if (manual) { const p = cfg.manualKey.split('-'); setKey({ tonic: +p[0], mode: p[1] }, 1); }
    else { run.key = null; run.keyHist.fill(0); showKey(); }
  }
  $('vol').addEventListener('input', (e) => { cfg.volume = e.target.value / 100; if (run.master) run.master.gain.value = cfg.volume; });
  $('bpm').addEventListener('input', (e) => { cfg.bpm = +e.target.value; $('bpm-label').textContent = cfg.bpm; $('chip-bpm').textContent = cfg.bpm + ' BPM'; });
  function setClick(on) {
    cfg.click = on;
    $('click').checked = on;
    const b = $('btn-click');
    b.setAttribute('aria-pressed', String(on));
    b.textContent = on ? 'Metronome: on' : 'Metronome: off';
    if (run.clickBus) run.clickBus.gain.value = on ? 1 : 0; // also silences clicks already scheduled
  }
  $('click').addEventListener('change', (e) => setClick(e.target.checked));
  $('btn-click').addEventListener('click', () => setClick(!cfg.click));

  function toggleBtn(btn, key, onText, offText, after) {
    btn.addEventListener('click', () => {
      cfg[key] = !cfg[key];
      btn.setAttribute('aria-pressed', String(cfg[key]));
      btn.textContent = cfg[key] ? onText : offText;
      if (after) after();
    });
  }
  toggleBtn($('btn-cam'), 'cam', 'Camera on', 'Camera off', () => run.videoTracks.forEach((t) => { t.enabled = cfg.cam; }));
  toggleBtn($('btn-inc'), 'include', 'Chords in recording: on', 'Chords in recording: off', () => { if (run.recSend) run.recSend.gain.value = cfg.include ? 1 : 0; });

  /* ---------- key ---------- */
  function showKey() {
    $('chip-key').textContent = run.key ? E.keyName(run.key) : 'listening…';
    $('chip-conf').textContent = run.key && cfg.keyMode === 'auto' ? '· ' + Math.round(run.keyConf * 100) + '% sure' : (run.key ? '· manual' : '');
  }
  function setKey(key, conf) { run.key = key; run.keyConf = conf; showKey(); refreshChordLabels(); }
  function updateKey() {
    if (cfg.keyMode !== 'auto') return;
    const total = run.keyHist.reduce((a, b) => a + b, 0);
    if (total < 1.2) return;
    const est = E.estimateKey(run.keyHist);
    if (!run.key) return setKey({ tonic: est.tonic, mode: est.mode }, est.confidence);
    const cur = est.scores.find((s) => s.tonic === run.key.tonic && s.mode === run.key.mode);
    if (est.r > (cur ? cur.r : -1) + 0.1) setKey({ tonic: est.tonic, mode: est.mode }, est.confidence);
    else { run.keyConf = Math.max(est.confidence, 0.3); showKey(); }
  }

  /* ---------- pitch loop ---------- */
  function pitchTick() {
    const an = run.analyser;
    if (!an) return;
    an.getFloatTimeDomainData(run.timeBuf);
    const now = run.ctx.currentTime;
    const dt = 0.025;
    let rms = 0;
    for (let i = 0; i < run.timeBuf.length; i += 4) rms += run.timeBuf[i] * run.timeBuf[i];
    rms = Math.sqrt(rms / (run.timeBuf.length / 4));
    const db = rms > 0 ? 20 * Math.log10(rms) : -90;
    const lit = Math.max(0, Math.min(8, Math.round((db + 60) / 7.5)));
    if (rms > run.maxRms) run.maxRms = rms;
    if (now - run.sessionStart > 3 && run.maxRms < 0.0015 && !run.warnedSilent) { run.warnedSilent = true; status('I cannot hear your microphone. Check the Microphone choice under Devices, and your computer\'s input volume.'); }
    if (run.warnedSilent && rms > 0.004) { run.warnedSilent = false; if (!run.warnedCam) status(''); }
    Array.prototype.forEach.call($('meter').children, (s, i) => { s.className = i < lit ? (i >= 6 ? 'hot' : 'on') : ''; });

    const r = E.detectPitch(run.timeBuf, run.ctx.sampleRate, { gate: 0.002, threshold: 0.2 });
    if (r && r.clarity > 0.68) {
      const n = E.noteInfo(r.freq, flats());
      const mf = E.freqToMidiFloat(r.freq);
      if (run.lastMf !== null && Math.abs(mf - run.lastMf) < 0.8) run.stable++; else run.stable = 1;
      run.lastMf = mf; run.lastMidi = n.midi;
      if (run.stable >= 3 && run.barIndex > 0) {
        run.lastSeen = now;
        const prog = Math.min(1, Math.max(0, (now - run.barStart) / run.barDur));
        const w = r.clarity * dt;
        run.barHist[n.pc] += w * (0.5 + prog);
        for (let i = 0; i < 12; i++) run.keyHist[i] *= 1 - dt / 20;
        run.keyHist[n.pc] += w;
      }
      if (run.stable >= 3) {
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

  /* ---------- bar scheduler ---------- */
  function scheduleBar(t) {
    const beat = 60 / cfg.bpm, barDur = beat * 4;
    run.barDur = barDur;
    const idx = run.barIndex;
    for (let b = 0; b < 4; b++) run.synth.click(t + b * beat, b === 0, run.clickBus);
    if (idx > 0) {
      let key = run.key;
      const total = run.barHist.reduce((a, b) => a + b, 0);
      if (!key && total > 0.4) { const e = E.estimateKey(run.barHist); key = { tonic: e.tonic, mode: e.mode }; }
      if (key) {
        const prev = run.chord ? run.chord.ch : null;
        const res = E.chooseChord(key, run.barHist, prev);
        if (!res.silent) run.chord = { ch: res.chord, key: key };
        else if (run.chord && run.chord.key !== key) run.chord = null;
      }
    }
    run.barHist.fill(0);
    const cur = run.chord;
    if (idx > 0 && cur) {
      const notes = E.voicing(cur.ch, cfg.style);
      run.synth.bar(cfg.instrument, cfg.rhythm, notes, t, beat, 0.9);
    }
    const snapshot = cur ? { name: E.chordName(cur.ch, cfg.style, E.useFlatsFor(cur.key)), sub: E.chordLong(cur.ch, E.useFlatsFor(cur.key)), roman: cur.ch.roman } : null;
    run.queue.push({ t: t, fn: () => onBar(idx, snapshot, t) });
    for (let b = 0; b < 4; b++) run.queue.push({ t: t + b * beat, fn: () => showBeat(idx, b) });
    run.barStart = t;
    run.barIndex++;
    run.nextBar = t + barDur;
  }

  function schedulerTick() {
    while (run.nextBar < run.ctx.currentTime + 0.15) scheduleBar(run.nextBar);
  }

  function onBar(idx, snap, t) {
    if (idx === 0) { run.history.push({ name: 'Count-in', roman: '' }); }
    else run.history.push(snap ? { name: snap.name, roman: snap.roman } : { name: '·', roman: 'listening' });
    run.curSnap = snap;
    renderTimeline();
    showChord(snap);
    if (run.recording && snap) run.chordLog.push({ t: Math.max(0, t - run.recStart), name: snap.name, sub: snap.sub });
  }

  function refreshChordLabels() {
    if (!run.chord) return;
    const f = E.useFlatsFor(run.chord.key);
    run.curSnap = { name: E.chordName(run.chord.ch, cfg.style, f), sub: E.chordLong(run.chord.ch, f), roman: run.chord.ch.roman };
    if (mode === 'live') showChord(run.curSnap);
  }

  function showChord(snap) {
    if (mode !== 'live') return;
    $('chord-badge').hidden = false;
    $('chord-name').textContent = snap ? snap.name : '–';
    $('chord-sub').textContent = snap ? snap.sub : (run.barIndex <= 1 ? 'count-in' : 'sing something…');
  }
  function showBeat(idx, b) {
    if (mode !== 'live') return;
    $('tag-beat').hidden = false;
    $('tag-beat').textContent = idx === 0 ? 'Count-in ' + (b + 1) : 'Bar ' + idx + ' · beat ' + (b + 1);
  }
  function renderTimeline() {
    const el = $('timeline');
    const h = run.history, start = Math.max(0, h.length - 6);
    el.innerHTML = '';
    for (let i = 0; i < 8; i++) {
      const e = h[start + i], d = document.createElement('div');
      const isNow = start + i === h.length - 1;
      d.className = 'bar ' + (!e ? 'empty' : isNow ? 'now' : 'past');
      d.innerHTML = '<b></b><span></span>';
      d.firstChild.textContent = e ? e.name : '·';
      d.lastChild.textContent = e ? e.roman : '';
      el.appendChild(d);
    }
  }

  function frame() {
    if (!run.ctx) return;
    const now = run.ctx.currentTime;
    while (run.queue.length && run.queue[0].t <= now) run.queue.shift().fn();
    if (run.recording) $('rec-time').textContent = 'REC ' + fmt((performance.now() - run.recWall) / 1000);
    run.raf = requestAnimationFrame(frame);
  }

  /* ---------- session ---------- */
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
        camProblem = e && e.name === 'NotAllowedError' ? 'Camera is blocked. Allow it in the address bar (camera icon), then press Stop session and Start again. Voice and chords still work.' : 'No working camera found (it may be in use by another app). Voice and chords still work.';
      } catch (e2) { ctx.close(); say(e2 && e2.name === 'NotFoundError' ? 'No microphone found.' : 'Microphone blocked. Allow it in the address bar, then press Start again.'); return false; }
    }
    fillDevices();
    run.ctx = ctx;
    run.micStream = stream;
    run.videoTracks = stream.getVideoTracks();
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
    v.className = 'mirror'; v.muted = true; v.controls = false;
    v.hidden = false;
    v.onloadedmetadata = () => v.play().catch(() => {});
    if (run.videoTracks.length) { v.play().catch(() => {}); run.videoTracks[0].onmute = () => { run.warnedCam = true; status('The camera is not sending a picture. Is another app using it?'); }; run.videoTracks[0].onunmute = () => { run.warnedCam = false; status(''); }; }
    run.warnedCam = !!camProblem; run.warnedSilent = false; run.maxRms = 0; run.lastMf = null; run.sessionStart = ctx.currentTime;
    status(camProblem);

    run.barIndex = 0; run.history = []; run.chord = null; run.curSnap = null; run.recent = [];
    run.barHist.fill(0); run.keyHist.fill(0);
    if (cfg.keyMode === 'auto') run.key = null;
    run.nextBar = ctx.currentTime + 0.2;
    run.timers.push(setInterval(schedulerTick, 25), setInterval(pitchTick, 25), setInterval(updateKey, 400));
    run.raf = requestAnimationFrame(frame);
    setMode('live');
    renderTimeline();
    return true;
  }

  function fillDevices() {
    if (!navigator.mediaDevices.enumerateDevices) return;
    navigator.mediaDevices.enumerateDevices().then((list) => {
      [['audioinput', 'mic-select', 'Default microphone'], ['videoinput', 'cam-select', 'Default camera']].forEach(([kind, id, def]) => {
        const el = $(id), cur = el.value;
        el.innerHTML = '';
        const d0 = document.createElement('option'); d0.value = ''; d0.textContent = def; el.appendChild(d0);
        list.filter((d) => d.kind === kind && d.deviceId).forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || (kind === 'audioinput' ? 'Microphone ' : 'Camera ') + (i + 1); el.appendChild(o); });
        el.value = cur;
      });
    }).catch(() => {});
  }
  ['mic-select', 'cam-select'].forEach((id) => $(id).addEventListener('change', async () => { if (run.ctx) { stopSession(); await startSession(); } }));

  function stopSession() {
    status('');
    if (run.recording) stopRecording();
    run.timers.forEach(clearInterval); run.timers = [];
    cancelAnimationFrame(run.raf);
    if (run.micStream) run.micStream.getTracks().forEach((t) => t.stop());
    if (run.ctx) run.ctx.close();
    run.ctx = null; run.analyser = null; run.queue = []; run.micStream = null; run.videoTracks = [];
    const v = $('stage-video'); v.srcObject = null;
    setMode('idle');
  }

  /* ---------- recording ---------- */
  function pickMime(hasVideo) {
    const list = hasVideo ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'] : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    for (const m of list) if (self.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
    return '';
  }
  async function startRecording() {
    if (!self.MediaRecorder) { say('Recording is not supported in this browser.'); return; }
    if (!run.ctx && !(await startSession())) return;
    const hasVideo = run.videoTracks.length > 0;
    const parts = run.recDest.stream.getAudioTracks().concat(run.videoTracks);
    const mime = pickMime(hasVideo);
    const rec = new MediaRecorder(new MediaStream(parts), mime ? { mimeType: mime } : undefined);
    run.chunks = []; run.recorder = rec;
    rec.ondataavailable = (e) => { if (e.data && e.data.size) run.chunks.push(e.data); };
    const started = performance.now(), ctxStart = run.ctx.currentTime;
    const info = { instrument: cfg.instrument, style: cfg.style, rhythm: cfg.rhythm, key: run.key ? E.keyName(run.key) : '' };
    const log = [];
    if (run.curSnap) log.push({ t: 0, name: run.curSnap.name, sub: run.curSnap.sub });
    rec.onstop = async () => {
      const type = rec.mimeType || mime || (hasVideo ? 'video/webm' : 'audio/webm');
      const blob = new Blob(run.chunks, { type: type });
      const take = { id: Date.now(), blob: blob, mime: type, hasVideo: hasVideo, duration: (performance.now() - started) / 1000, chordLog: log, info: info, created: new Date().toISOString() };
      takes.unshift(take);
      renderTakes();
      db.put(take);
    };
    run.chordLog = log; run.recStart = ctxStart; run.recWall = started; run.recording = true;
    rec.start(1000);
    $('tag-rec').hidden = false;
    $('rec-text').textContent = 'Stop'; $('btn-rec').classList.add('on'); $('btn-rec').setAttribute('aria-label', 'Stop recording');
  }
  function stopRecording() {
    run.recording = false;
    if (run.recorder && run.recorder.state !== 'inactive') run.recorder.stop();
    $('tag-rec').hidden = true;
    $('rec-text').textContent = 'Record'; $('btn-rec').classList.remove('on'); $('btn-rec').setAttribute('aria-label', 'Start recording');
  }
  $('btn-rec').addEventListener('click', () => { run.recording ? stopRecording() : startRecording(); });
  $('btn-start').addEventListener('click', startSession);
  $('btn-stop').addEventListener('click', stopSession);

  /* ---------- modes ---------- */
  function setMode(m) {
    mode = m;
    const live = m === 'live', play = m === 'playback';
    $('stage-empty').hidden = m !== 'idle';
    $('tag-live').hidden = !live; $('tag-play').hidden = !play; $('tag-beat').hidden = !live;
    $('chord-badge').hidden = m === 'idle';
    $('btn-back').hidden = !play; $('btn-rec').hidden = play; $('meter-wrap').hidden = play;
    $('btn-cam').hidden = play; $('btn-inc').hidden = play; $('btn-stop').hidden = !live;
    if (m === 'idle') $('btn-rec').hidden = false, $('meter-wrap').hidden = false, $('btn-cam').hidden = false, $('btn-inc').hidden = false;
    const v = $('stage-video');
    v.hidden = m === 'idle';
    if (live) { showChord(run.curSnap); }
    if (m === 'idle') { $('chord-badge').hidden = true; }
    renderTakes();
  }

  /* ---------- playback ---------- */
  function openTake(t) {
    if (run.ctx) stopSession();
    selectedTake = t.id;
    const v = $('stage-video');
    v.srcObject = null; v.className = 'playing'; v.muted = false; v.controls = true;
    if (v._url) URL.revokeObjectURL(v._url);
    v._url = URL.createObjectURL(t.blob);
    v.src = v._url;
    v.onloadedmetadata = () => { if (v.duration === Infinity) { v.currentTime = 1e101; v.ontimeupdate = () => { v.ontimeupdate = syncChord; v.currentTime = 0; }; } };
    const syncChord = () => {
      let cur = null;
      for (const e of t.chordLog) if (e.t <= v.currentTime + 0.05) cur = e;
      $('chord-name').textContent = cur ? cur.name : '–';
      $('chord-sub').textContent = cur ? cur.sub : '';
    };
    v.ontimeupdate = syncChord;
    setMode('playback');
    $('chord-badge').hidden = false; syncChord();
    v.play().catch(() => {});
  }
  $('btn-back').addEventListener('click', () => {
    const v = $('stage-video'); v.pause(); v.removeAttribute('src'); v.load(); v.controls = false; v.ontimeupdate = null;
    selectedTake = null; setMode('idle');
  });

  /* ---------- takes list ---------- */
  function renderTakes() {
    const box = $('takes'); box.innerHTML = '';
    $('takes-empty').hidden = takes.length > 0;
    takes.forEach((t, i) => {
      const n = takes.length - i;
      const d = document.createElement('div');
      d.className = 'take' + (t.id === selectedTake ? ' sel' : '');
      const play = document.createElement('button');
      play.type = 'button'; play.className = 'round'; play.setAttribute('aria-label', 'Play take ' + n);
      play.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4l13 8-13 8z"/></svg>';
      play.addEventListener('click', () => openTake(t));
      const info = document.createElement('div'); info.className = 'info';
      const b = document.createElement('b'); b.textContent = 'Take ' + n;
      const m = document.createElement('span'); m.className = 'muted small';
      m.textContent = fmt(t.duration) + ' · ' + (S.INSTRUMENTS[t.info.instrument] || {}).label + (t.info.key ? ' · ' + t.info.key : '') + (t.hasVideo ? '' : ' · audio only');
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

  setMode('idle');
  renderTimeline();
  db.all().then((rows) => { takes = (rows || []).sort((a, b) => b.id - a.id); renderTakes(); });
  if (!self.isSecureContext) say('Microphone needs a secure page (https or localhost).');
})();
