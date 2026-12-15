/**
 * Self-checking test for the YouTube key-shift DSP in src/youtube-pitch-frame.js.
 *
 *   node app/test/pitch-shifter.test.js
 *
 * Feeds synthetic tones through PitchShifter and measures what comes out:
 * pitch accuracy, level, stereo separation, chords, crossfades and that block
 * size does not change the result. Exits non-zero on the first failure.
 */
'use strict';

const path = require('path');
const { PitchShifter, Fft } = require(path.join(__dirname, '..', 'src', 'youtube-pitch-frame.js'));

const SR = 48000;
let failures = 0;

function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failures++;
}

function tone(freqs, seconds, amp = 0.5) {
  const n = Math.round(SR * seconds);
  const out = new Float32Array(n);
  const list = Array.isArray(freqs) ? freqs : [freqs];
  for (const f of list) {
    const a = amp / list.length;
    for (let i = 0; i < n; i++) out[i] += a * Math.sin((2 * Math.PI * f * i) / SR);
  }
  return out;
}

function run(shifter, inL, inR, blockSize = 4096) {
  const n = inL.length;
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  for (let i = 0; i < n; i += blockSize) {
    const end = Math.min(n, i + blockSize);
    shifter.process(inL.subarray(i, end), inR.subarray(i, end), outL.subarray(i, end), outR.subarray(i, end));
  }
  return { outL, outR };
}

// Magnitude of a Hann-windowed DFT of x evaluated at an arbitrary frequency.
function dftMag(x, f) {
  const n = x.length;
  const w = (2 * Math.PI * f) / SR;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
    re += v * Math.cos(w * i);
    im -= v * Math.sin(w * i);
  }
  return Math.hypot(re, im) / (n / 4);
}

// Frequency of the strongest component within +-span Hz of `around`.
function peakFreq(x, around, span) {
  let best = around;
  let bestMag = -1;
  for (let f = around - span; f <= around + span; f += 0.5) {
    const m = dftMag(x, f);
    if (m > bestMag) { bestMag = m; best = f; }
  }
  let lo = best - 0.5;
  let hi = best + 0.5;
  for (let i = 0; i < 30; i++) {
    const a = lo + (hi - lo) / 3;
    const b = hi - (hi - lo) / 3;
    if (dftMag(x, a) < dftMag(x, b)) lo = a; else hi = b;
  }
  return (lo + hi) / 2;
}

function rms(x) {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / x.length);
}

const db = (r) => 20 * Math.log10(r);
const cents = (f, ref) => 1200 * Math.log2(f / ref);

// Steady-state segment, well clear of the start-up and the shifter's latency.
const steady = (x) => x.subarray(Math.round(SR * 0.5), Math.round(SR * 1.5));

// --- FFT round trip ----------------------------------------------------------
{
  const n = 1024;
  const fft = new Fft(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const orig = new Float64Array(n);
  for (let i = 0; i < n; i++) orig[i] = re[i] = Math.sin(i * 0.37) + 0.3 * Math.cos(i * 1.91);
  fft.transform(re, im, false);
  fft.transform(re, im, true);
  let err = 0;
  for (let i = 0; i < n; i++) err = Math.max(err, Math.abs(re[i] / n - orig[i]), Math.abs(im[i] / n));
  check('FFT forward/inverse round trip', err < 1e-9, `max error ${err.toExponential(2)}`);
}

// --- 0 semitones: exact pass-through delayed by the latency --------------------
{
  const s = new PitchShifter(SR);
  const input = tone([440, 1234], 1);
  const { outL } = run(s, input, input);
  let err = 0;
  for (let i = s.latency; i < input.length; i++) err = Math.max(err, Math.abs(outL[i] - input[i - s.latency]));
  check('0 semitones is a delayed pass-through', err === 0, `latency ${s.latency} samples (${(1000 * s.latency / SR).toFixed(1)} ms)`);
}

// --- Pitch accuracy across the range -----------------------------------------
const cases = [
  [55, 2], [82.41, -3], [110, 5], [220, -5], [440, 3], [440, -1], [440, 1],
  [660, 6], [660, -6], [1000, 4], [2500, -2], [4000, 2]
];
for (const [f, semis] of cases) {
  const s = new PitchShifter(SR);
  s.setSemitones(semis);
  s.reset();
  const input = tone(f, 2);
  const { outL } = run(s, input, input);
  const expected = f * Math.pow(2, semis / 12);
  const seg = steady(outL);
  const got = peakFreq(seg, expected, Math.max(6, expected * 0.08));
  const err = cents(got, expected);
  const level = db(rms(seg) / rms(steady(input)));
  check(
    `${f} Hz ${semis > 0 ? '+' : ''}${semis} st -> ${expected.toFixed(2)} Hz`,
    Math.abs(err) < 5 && Math.abs(level) < 1.5,
    `got ${got.toFixed(2)} Hz (${err.toFixed(2)} cents), level ${level.toFixed(2)} dB`
  );
}

// --- Level steadiness (amplitude modulation from the overlap-add) --------------
{
  let worst = 0;
  for (const [f, semis] of [[440, 3], [196, -4], [1500, 5]]) {
    const s = new PitchShifter(SR);
    s.setSemitones(semis);
    s.reset();
    const input = tone(f, 2);
    const seg = steady(run(s, input, input).outL);
    const win = Math.round(SR * 0.02);
    let lo = Infinity;
    let hi = 0;
    for (let i = 0; i + win <= seg.length; i += win) {
      const r = rms(seg.subarray(i, i + win));
      lo = Math.min(lo, r);
      hi = Math.max(hi, r);
    }
    worst = Math.max(worst, db(hi / lo));
  }
  check('Level is steady over 20 ms windows', worst < 1.5, `worst swing ${worst.toFixed(2)} dB`);
}

// --- Chords: every partial lands where it should, the originals are gone --------
// Close partials in the bass and low mids are what a short analysis frame
// cannot separate; these are the cases that pick the frame size.
const chords = {
  'A major (220/277/330)': [220, 277.18, 329.63],
  'C major, low (131/165/196)': [130.81, 164.81, 196],
  'E2 power chord (82/123/165)': [82.41, 123.47, 164.81],
  'Cmaj7 (523/659/784/988)': [523.25, 659.26, 783.99, 987.77],
  'minor second (440/466)': [440, 466.16]
};
for (const [name, chord] of Object.entries(chords)) {
  for (const semis of [-2, 3]) {
    const s = new PitchShifter(SR);
    s.setSemitones(semis);
    s.reset();
    const input = tone(chord, 2, 0.6);
    const seg = steady(run(s, input, input).outL);
    const r = Math.pow(2, semis / 12);
    let worstCents = 0;
    let weakest = 0;
    for (const f of chord) {
      worstCents = Math.max(worstCents, Math.abs(cents(peakFreq(seg, f * r, 4), f * r)));
      weakest = Math.min(weakest, db(dftMag(seg, f * r) / (0.6 / chord.length)));
    }
    // A minor-third shift maps chord tones onto each other (C# -> E in A
    // major), so originals that coincide with a target are not leftovers.
    const targets = chord.map((f) => f * r);
    const leftover = Math.max(...chord
      .filter((f) => targets.every((t) => Math.abs(cents(f, t)) > 20))
      .map((f) => dftMag(seg, f) / dftMag(seg, f * r)), 0);
    check(
      `${name} ${semis > 0 ? '+' : ''}${semis} st`,
      worstCents < 5 && weakest > -6 && db(leftover) < -25,
      `worst ${worstCents.toFixed(2)} cents, weakest partial ${weakest.toFixed(1)} dB, leftover ${db(leftover).toFixed(1)} dB`
    );
  }
}

// --- Attacks: little pre-echo ahead of a drum hit ---------------------------------
function drumTrack(seconds, bed) {
  const n = SR * seconds;
  const x = new Float32Array(n);
  const onsets = [];
  for (let t = 0.5; t < seconds - 0.4; t += 0.5) onsets.push(Math.round(t * SR));
  for (let i = 0; i < n; i++) {
    for (const f of bed.freqs) x[i] += bed.amp * Math.sin((2 * Math.PI * f * i) / SR);
  }
  let seed = 3;
  for (const o of onsets) {
    for (let i = 0; i < SR * 0.08 && o + i < n; i++) {
      seed = (seed * 16807) % 2147483647;
      x[o + i] += 0.6 * Math.exp(-i / (SR * 0.012)) * ((seed / 2147483647) * 2 - 1);
    }
  }
  return { x, onsets };
}
{
  let worst = -Infinity;
  for (const semis of [3, -4]) {
    const s = new PitchShifter(SR);
    s.setSemitones(semis);
    s.reset();
    const { x, onsets } = drumTrack(4, { freqs: [220, 277.18], amp: 0.002 });
    const out = run(s, x, x).outL;
    const w = Math.round(SR * 0.01);
    let pre = 0;
    let post = 0;
    for (const o of onsets.slice(1)) {
      const at = o + s.latency;
      pre += rms(out.subarray(at - w, at)) ** 2;
      post += rms(out.subarray(at, at + w)) ** 2;
    }
    worst = Math.max(worst, 10 * Math.log10(pre / post));
  }
  check('Pre-echo 10 ms ahead of a hit', worst < -13, `worst ${worst.toFixed(1)} dB relative to the hit`);
}

// --- Onset alignment does not detune sustained notes it passes over -------------
{
  const s = new PitchShifter(SR);
  s.setSemitones(3);
  s.reset();
  const { x } = drumTrack(4, { freqs: [196, 2093], amp: 0.1 });
  const seg = run(s, x, x).outL.subarray(SR, SR * 3);
  const r = Math.pow(2, 3 / 12);
  const low = cents(peakFreq(seg, 196 * r, 4), 196 * r);
  const high = cents(peakFreq(seg, 2093 * r, 6), 2093 * r);
  check('Sustained notes under drum hits stay in tune', Math.abs(low) < 5 && Math.abs(high) < 5,
    `196 Hz part ${low.toFixed(2)} cents, 2093 Hz part ${high.toFixed(2)} cents`);
}

// --- Stereo: channels stay separate --------------------------------------------
{
  const s = new PitchShifter(SR);
  s.setSemitones(3);
  s.reset();
  const { outL, outR } = run(s, tone(440, 2), tone(660, 2));
  const r = Math.pow(2, 3 / 12);
  const L = steady(outL);
  const R = steady(outR);
  const leakLR = dftMag(L, 660 * r) / dftMag(L, 440 * r);
  const leakRL = dftMag(R, 440 * r) / dftMag(R, 660 * r);
  check('Stereo separation', db(Math.max(leakLR, leakRL)) < -40, `leak ${db(Math.max(leakLR, leakRL)).toFixed(1)} dB`);
}

// --- Block size does not change the output --------------------------------------
{
  const input = tone([311, 740], 1.5);
  const a = new PitchShifter(SR); a.setSemitones(4); a.reset();
  const b = new PitchShifter(SR); b.setSemitones(4); b.reset();
  const ref = run(a, input, input, 4096).outL;
  const n = input.length;
  const out = new Float32Array(n);
  let seed = 7;
  for (let i = 0; i < n;) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const end = Math.min(n, i + 1 + (seed % 3000));
    b.process(input.subarray(i, end), input.subarray(i, end), out.subarray(i, end), new Float32Array(end - i));
    i = end;
  }
  let err = 0;
  for (let i = 0; i < n; i++) err = Math.max(err, Math.abs(out[i] - ref[i]));
  check('Output independent of block size', err === 0, `max diff ${err}`);
}

// --- Key changes mid-stream: crossfades stay bounded, end up at the new pitch -----
{
  const s = new PitchShifter(SR);
  const input = tone(440, 3);
  const outL = new Float32Array(input.length);
  const outR = new Float32Array(input.length);
  const plan = [[0, 0], [0.5, 3], [1.2, 5], [1.8, 0], [2.2, -2]];
  let peak = 0;
  for (let p = 0; p < plan.length; p++) {
    s.setSemitones(plan[p][1]);
    const from = Math.round(plan[p][0] * SR);
    const to = p + 1 < plan.length ? Math.round(plan[p + 1][0] * SR) : input.length;
    for (let i = from; i < to; i += 4096) {
      const end = Math.min(to, i + 4096);
      s.process(input.subarray(i, end), input.subarray(i, end), outL.subarray(i, end), outR.subarray(i, end));
    }
  }
  let finite = true;
  for (let i = 0; i < outL.length; i++) {
    if (!Number.isFinite(outL[i])) finite = false;
    peak = Math.max(peak, Math.abs(outL[i]));
  }
  const tail = outL.subarray(Math.round(2.5 * SR), Math.round(3 * SR));
  const expected = 440 * Math.pow(2, -2 / 12);
  const got = peakFreq(tail, expected, 20);
  check('Key changes mid-stream stay bounded', finite && peak < 0.5 * 1.3, `peak ${peak.toFixed(3)} (input 0.5)`);
  check('Key changes mid-stream settle at the last key', Math.abs(cents(got, expected)) < 5, `got ${got.toFixed(2)} Hz, want ${expected.toFixed(2)} Hz`);
}

// --- Speed ----------------------------------------------------------------------
{
  const s = new PitchShifter(SR);
  s.setSemitones(3);
  s.reset();
  const n = SR * 10;
  const input = new Float32Array(n);
  let seed = 1;
  for (let i = 0; i < n; i++) {
    seed = (seed * 16807) % 2147483647;
    input[i] = 0.3 * Math.sin(i * 0.05) + 0.1 * ((seed / 2147483647) * 2 - 1);
  }
  const t0 = process.hrtime.bigint();
  run(s, input, input);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const load = ms / 10000;
  check('Stereo 48 kHz runs well under real time', load < 0.25, `${(load * 100).toFixed(1)}% of one core on this machine`);
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nAll checks passed');
