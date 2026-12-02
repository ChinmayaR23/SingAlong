# Sing-Along Chords

Sing (or hum) into your microphone and hear chords played along with you, live in the browser. You can also record video of yourself with the accompaniment and play it back.

**Try it:** https://chinmayar23.github.io/SingAlong/ (use headphones, in Chrome, Edge, Firefox or Safari)

## How it works
1. **Pitch:** the mic is read with the Web Audio API and a YIN pitch detector finds the note you are singing.
2. **Key:** your recent notes are matched against all 24 major/minor keys (Krumhansl–Schmuckler profiles). You can also lock a key by hand.
3. **Chords:** at the start of each bar the app picks the chord from the key that best fits the notes you sang in the previous bar.
4. **Sound:** a built-in synth plays it: piano, acoustic guitar, soft pad, organ, strings, electric piano; sustain, arpeggio or strum; simple, 7th or 9th chords.
5. **Recording:** MediaRecorder captures camera + your voice (+ the chords, if enabled). Takes are kept in this browser (IndexedDB) and can be downloaded.

Chords change on the beat (default 90 BPM, 4/4), after a one-bar count-in. Everything runs locally; no audio or video leaves your device.

## Files
- `engine.js`: pitch detection, key estimation, chord choice (pure functions)
- `synth.js`: instruments and rhythm patterns
- `app.js`: microphone, scheduler, recording, UI
- `test/engine.test.js`: `node test/engine.test.js`

## Run locally
Browsers only allow the microphone on https or localhost:
```
python3 -m http.server 8000
```
then open http://localhost:8000.


## Two modes

When the page opens you choose how to sing:

- **Accurate (sing first)**: 1) sing a 4 or 8 bar phrase to the clicks, 2) check the chords found for each bar and swap any you don't like, 3) sing along with the chords on a loop, practise or record a video.
- **Live (less accurate)**: chords follow your voice as you sing. The key is guessed as you go, so the first bars may be off.

Metronome, instrument, chord style, rhythm, key (auto or manual) and camera can all be changed in either mode.
