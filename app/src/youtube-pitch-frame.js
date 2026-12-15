/**
 * youtube-pitch-frame.js
 * Shifts the pitch of the YouTube play-along audio so it follows the key the
 * song is displayed in (KEY +/-).
 *
 * This file is NOT loaded by index.html. The YouTube player is a cross-origin
 * iframe: a web page cannot reach the audio of a cross-origin frame, and the
 * IFrame API has no pitch control. Two hosts instead run this script inside
 * the YouTube frame itself, where the <video> element is same-origin and its
 * audio can be routed through Web Audio:
 *   - the Android shell (WebViewCompat.addDocumentStartJavaScript, see
 *     MainActivity.installYouTubePitchBridge);
 *   - the "Songbook Key Shift" Chrome/Edge extension (devops/chrome-extension),
 *     as a content script, and right after it is installed also in the players
 *     of app tabs that are already open (background.js). It sets an allowlist
 *     of app origins first, because it runs in every YouTube embed on the web.
 *     When it starts after the video, it routes the <video> already on the page.
 *
 * Protocol (window.postMessage between the app page and the YouTube frame):
 *   app   -> frame  { type: 'songbook:pitch', semitones }         -12..12
 *   frame -> app    { type: 'songbook:pitch-status', version, semitones, active, error }
 * The frame sends a status message as soon as it loads. The app sends nothing
 * until it has received one, so in a plain browser (where nothing injects this
 * script) the app never posts anything into YouTube's player.
 *
 * In the Android shell the script runs in YouTube's own JS world, under its CSP
 * and Trusted Types (the extension's content script runs in an isolated world).
 * It uses no script sinks, and it does its DSP on a ScriptProcessorNode because
 * an AudioWorklet module would need a URL that YouTube's script-src allows.
 *
 * Audio is untouched until the first non-zero shift is requested. After that
 * the video's audio stays routed through the shifter: at 0 semitones it is
 * passed through delayed by the shifter's latency, so changing key never
 * makes the audio jump in time.
 */
(function (root) {
  'use strict';

  const TWO_PI = Math.PI * 2;

  function princarg(phase) {
    return phase - TWO_PI * Math.round(phase / TWO_PI);
  }

  // ---------------------------------------------------------------------------
  // Radix-2 complex FFT, in place. Forward uses e^{-i...}; inverse uses e^{+i...}
  // and is NOT scaled by 1/N.
  // ---------------------------------------------------------------------------
  function Fft(size) {
    const levels = Math.round(Math.log2(size));
    if (size < 4 || (1 << levels) !== size) {
      throw new Error('FFT size must be a power of two');
    }
    this.size = size;
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0, x = i; b < levels; b++, x >>= 1) r = (r << 1) | (x & 1);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(size >> 1);
    this.sin = new Float64Array(size >> 1);
    for (let i = 0; i < size >> 1; i++) {
      this.cos[i] = Math.cos((TWO_PI * i) / size);
      this.sin[i] = Math.sin((TWO_PI * i) / size);
    }
  }

  Fft.prototype.transform = function (re, im, inverse) {
    const n = this.size;
    const rev = this.rev;
    const cosT = this.cos;
    const sinT = this.sin;
    const sign = inverse ? 1 : -1;

    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }

    for (let size = 2; size <= n; size <<= 1) {
      const halfSize = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0, t = 0; k < halfSize; k++, t += step) {
          const wr = cosT[t];
          const wi = sign * sinT[t];
          const a = start + k;
          const b = a + halfSize;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  };

  // ---------------------------------------------------------------------------
  // Streaming stereo pitch shifter: a phase vocoder with identity phase locking
  // (Laroche & Dolson, "New phase-vocoder techniques for pitch-shifting,
  // harmonizing and other exotic effects", 1999).
  //
  // Every spectral peak carries the bins around it (its "region") to the
  // shifted position as one block, and the whole region is rotated by a single
  // phase. That keeps the bins of each partial phase-coherent, which avoids
  // most of the "phasiness" of a per-bin vocoder on full mixes. Both channels
  // share the peaks, shifts and rotations, which keeps the stereo image intact.
  // Left and right are packed into one complex FFT (L real, R imaginary).
  //
  // Frames are ~85 ms (4096 samples at 44.1/48 kHz): shorter frames cannot
  // separate the partials of a chord in the bass and low mids, and the merged
  // partial then comes out mistuned. The cost of a long frame is smeared
  // attacks, which onset alignment (see _processFrame) mostly undoes.
  //
  // Latency is one frame (frameSize samples); the dry path is delayed to match
  // so the shifter can crossfade between dry and shifted audio without a jump.
  // ---------------------------------------------------------------------------
  function PitchShifter(sampleRate, options) {
    const opts = options || {};
    const N = opts.frameSize ||
      Math.pow(2, Math.max(9, Math.min(14, Math.round(Math.log2(sampleRate * 0.0853)))));
    const H = N >> 2; // 4x overlap
    const half = N >> 1;

    this.sampleRate = sampleRate;
    this.frameSize = N;
    this.hop = H;
    this.latency = N;
    this.fft = new Fft(N);
    // Onset alignment applies above this bin (~1.5 kHz), where moving a region
    // by whole bins is accurate to a few cents.
    this.transientBin = Math.max(2, Math.round((1500 * N) / sampleRate));

    this.window = new Float64Array(N);
    for (let i = 0; i < N; i++) this.window[i] = 0.5 - 0.5 * Math.cos((TWO_PI * i) / N);
    // Inverse FFT is unscaled (1/N); periodic Hann squared overlap-adds to 1.5 at 4x overlap.
    this.olaScale = 1 / (N * 1.5);

    this.inL = new Float64Array(N);
    this.inR = new Float64Array(N);
    this.dryL = new Float64Array(H);
    this.dryR = new Float64Array(H);
    this.wetL = new Float64Array(H);
    this.wetR = new Float64Array(H);
    this.accL = new Float64Array(N);
    this.accR = new Float64Array(N);
    this.re = new Float64Array(N);
    this.im = new Float64Array(N);

    const bins = half + 1;
    this.xLr = new Float64Array(bins); this.xLi = new Float64Array(bins);
    this.xRr = new Float64Array(bins); this.xRi = new Float64Array(bins);
    this.pLr = new Float64Array(bins); this.pLi = new Float64Array(bins);
    this.pRr = new Float64Array(bins); this.pRi = new Float64Array(bins);
    this.yLr = new Float64Array(bins); this.yLi = new Float64Array(bins);
    this.yRr = new Float64Array(bins); this.yRi = new Float64Array(bins);
    this.power = new Float64Array(bins);
    this.peaks = new Int32Array(bins);
    this.theta = new Float64Array(bins);
    this.prevTheta = new Float64Array(bins);

    this.semitones = 0;
    this.ratio = 1;
    this.fadeStep = 1 / Math.max(1, Math.round(sampleRate * 0.03)); // 30 ms crossfade
    this.reset();
  }

  PitchShifter.prototype.setSemitones = function (semitones) {
    let n = Number(semitones);
    if (!isFinite(n)) n = 0;
    n = Math.max(-12, Math.min(12, n));
    this.semitones = n;
    this.ratio = Math.pow(2, n / 12);
  };

  /**
   * Forget all audio history. Use when the input has been silent (playback was
   * paused): the shifter starts straight in the requested mode, because there
   * is no earlier audio to crossfade from.
   */
  PitchShifter.prototype.reset = function () {
    this.inL.fill(0); this.inR.fill(0);
    this.dryL.fill(0); this.dryR.fill(0);
    this._clearSynthesis();
    this.rover = this.frameSize - this.hop;
    this.active = this.ratio !== 1;
    this.mix = this.active ? 1 : 0;
    this.warmup = 0;
  };

  PitchShifter.prototype._clearSynthesis = function () {
    this.wetL.fill(0); this.wetR.fill(0);
    this.accL.fill(0); this.accR.fill(0);
    this.theta.fill(0); this.prevTheta.fill(0);
    this.hasPrev = false;
    this.prevHighEnergy = 0;
    this.onsetPos = -1;
  };

  // Position (in samples from the frame start) where the attack begins: the
  // first 1/32 of the frame whose high-passed energy reaches a quarter of the
  // loudest one.
  PitchShifter.prototype._findOnset = function () {
    const N = this.frameSize;
    const fifoL = this.inL;
    const fifoR = this.inR;
    const blocks = 32;
    const len = N / blocks;
    const energy = this.blockEnergy || (this.blockEnergy = new Float64Array(blocks));
    let max = 0;
    for (let b = 0; b < blocks; b++) {
      let acc = 0;
      for (let n = Math.max(1, b * len), end = (b + 1) * len; n < end; n++) {
        const d = fifoL[n] - fifoL[n - 1] + fifoR[n] - fifoR[n - 1];
        acc += d * d;
      }
      energy[b] = acc;
      if (acc > max) max = acc;
    }
    for (let b = 0; b < blocks; b++) {
      if (energy[b] >= 0.25 * max) return b * len;
    }
    return 0;
  };

  /** Process one block. inR may be the same array as inL (mono input). */
  PitchShifter.prototype.process = function (inL, inR, outL, outR) {
    const N = this.frameSize;
    const H = this.hop;
    const start = N - H;
    const fifoL = this.inL;
    const fifoR = this.inR;
    const fade = this.fadeStep;
    const wantWet = this.ratio !== 1;
    const len = inL.length;

    for (let i = 0; i < len; i++) {
      if (wantWet) {
        if (!this.active) {
          // Coming from dry: run the vocoder for one full frame (plus a hop)
          // before fading it in, so the first shifted audio is fully built.
          this.active = true;
          this._clearSynthesis();
          this.warmup = N + H;
        }
        if (this.warmup > 0) this.warmup--;
        else if (this.mix < 1) this.mix = Math.min(1, this.mix + fade);
      } else if (this.mix > 0) {
        this.mix = Math.max(0, this.mix - fade);
      } else if (this.active) {
        this.active = false;
      }

      const r = this.rover;
      const d = r - start;
      fifoL[r] = inL[i];
      fifoR[r] = inR[i];

      const m = this.mix;
      const dl = this.dryL[d];
      const dr = this.dryR[d];
      if (m === 0) {
        outL[i] = dl;
        outR[i] = dr;
      } else {
        outL[i] = dl + (this.wetL[d] - dl) * m;
        outR[i] = dr + (this.wetR[d] - dr) * m;
      }

      this.rover = r + 1;
      if (this.rover >= N) {
        this.rover = start;
        // The oldest hop of the frame is what the next H output samples carry;
        // copying it here delays the dry path by exactly the vocoder's latency.
        for (let k = 0; k < H; k++) {
          this.dryL[k] = fifoL[k];
          this.dryR[k] = fifoR[k];
        }
        if (this.active) this._processFrame();
        fifoL.copyWithin(0, H);
        fifoR.copyWithin(0, H);
      }
    }
  };

  PitchShifter.prototype._processFrame = function () {
    const N = this.frameSize;
    const H = this.hop;
    const half = N >> 1;
    const win = this.window;
    const re = this.re;
    const im = this.im;
    const fifoL = this.inL;
    const fifoR = this.inR;
    const xLr = this.xLr, xLi = this.xLi, xRr = this.xRr, xRi = this.xRi;
    const pLr = this.pLr, pLi = this.pLi, pRr = this.pRr, pRi = this.pRi;
    const yLr = this.yLr, yLi = this.yLi, yRr = this.yRr, yRi = this.yRi;
    const power = this.power;
    const peaks = this.peaks;
    const theta = this.theta;
    const prevTheta = this.prevTheta;

    // Analysis: both channels through one complex FFT.
    for (let k = 0; k < N; k++) {
      const w = win[k];
      re[k] = fifoL[k] * w;
      im[k] = fifoR[k] * w;
    }
    this.fft.transform(re, im, false);

    for (let k = 0; k <= half; k++) {
      const nk = (N - k) & (N - 1);
      const ar = re[k], ai = im[k], br = re[nk], bi = im[nk];
      // L = (Z[k] + conj Z[N-k]) / 2,  R = (Z[k] - conj Z[N-k]) / 2i
      const lr = 0.5 * (ar + br);
      const li = 0.5 * (ai - bi);
      const rr = 0.5 * (ai + bi);
      const ri = 0.5 * (br - ar);
      xLr[k] = lr; xLi[k] = li; xRr[k] = rr; xRi[k] = ri;
      power[k] = lr * lr + li * li + rr * rr + ri * ri;
    }

    // Onsets. Regions are rotated independently, so the parts of an attack
    // that sit in different regions stop cancelling ahead of it and smear
    // into a pre-echo. While an attack is inside the frame, the regions above
    // transientBin are instead rotated so they all line up at the attack's
    // position. The hold ends once the attack leaves the frame; from there the
    // ordinary per-hop accumulation carries on from the aligned phases.
    const kT = this.transientBin;
    let highEnergy = 0;
    for (let k = kT; k <= half; k++) highEnergy += power[k];
    if (this.onsetPos >= 0) {
      this.onsetPos -= H;
      if (this.onsetPos < 0) this.onsetPos = -1;
    }
    // A rise of more than 6 dB in one hop, above a floor ~60 dB under full scale.
    if (this.onsetPos < 0 && this.hasPrev &&
        highEnergy > 4 * this.prevHighEnergy && highEnergy > 1e-7 * N * N) {
      this.onsetPos = this._findOnset();
    }
    this.prevHighEnergy = highEnergy;
    const onsetPos = this.onsetPos;

    // Peaks: local maxima of the summed channel power. A +-1 bin neighbourhood
    // (rather than +-2) keeps partials only ~2 bins apart as separate peaks.
    let count = 0;
    for (let k = 1; k < half; k++) {
      const p = power[k];
      if (p > power[k - 1] && p >= power[k + 1]) peaks[count++] = k;
    }
    if (count === 0) {
      let best = -1;
      let bestPower = 0;
      for (let k = 0; k <= half; k++) {
        if (power[k] > bestPower) { bestPower = power[k]; best = k; }
      }
      if (best >= 0) peaks[count++] = best;
    }

    yLr.fill(0); yLi.fill(0); yRr.fill(0); yRi.fill(0);
    if (count === 0) theta.fill(0);

    const binOmega = TWO_PI / N;
    const ratioMinusOne = this.ratio - 1;
    for (let j = 0; j < count; j++) {
      const p = peaks[j];
      const lo = j === 0 ? 0 : ((peaks[j - 1] + p) >> 1) + 1;
      const hi = j === count - 1 ? half : (p + peaks[j + 1]) >> 1;

      // True frequency of the peak (rad/sample) from its phase advance over
      // one hop, read from whichever channel is louder at this bin.
      const centre = p * binOmega;
      let omega = centre;
      if (this.hasPrev) {
        const useLeft = xLr[p] * xLr[p] + xLi[p] * xLi[p] >= xRr[p] * xRr[p] + xRi[p] * xRi[p];
        const phase = useLeft ? Math.atan2(xLi[p], xLr[p]) : Math.atan2(xRi[p], xRr[p]);
        const prevPhase = useLeft ? Math.atan2(pLi[p], pLr[p]) : Math.atan2(pRi[p], pRr[p]);
        omega += princarg(phase - prevPhase - centre * H) / H;
      }

      // Move the region by the nearest whole number of bins; the phase
      // rotation, accumulated hop by hop, supplies the exact new frequency.
      const deltaOmega = ratioMinusOne * omega;
      const shift = Math.round(deltaOmega / binOmega);
      // Moving by `shift` bins turns the region's phase by 2*pi*shift*n/N at
      // sample n of the frame; the aligned rotation cancels that at the onset.
      const rot = onsetPos >= 0 && p >= kT
        ? princarg((-TWO_PI * shift * onsetPos) / N)
        : princarg(prevTheta[p] + deltaOmega * H);
      const c = Math.cos(rot);
      const s = Math.sin(rot);

      for (let k = lo; k <= hi; k++) {
        theta[k] = rot;
        const t = k + shift;
        if (t < 0 || t > half) continue;
        const lr = xLr[k], li = xLi[k], rr = xRr[k], ri = xRi[k];
        yLr[t] += lr * c - li * s;
        yLi[t] += lr * s + li * c;
        yRr[t] += rr * c - ri * s;
        yRi[t] += rr * s + ri * c;
      }
    }

    // Synthesis: pack both (Hermitian) spectra into one inverse FFT.
    re[0] = yLr[0]; im[0] = yRr[0];
    re[half] = yLr[half]; im[half] = yRr[half];
    for (let k = 1; k < half; k++) {
      re[k] = yLr[k] - yRi[k];
      im[k] = yLi[k] + yRr[k];
      re[N - k] = yLr[k] + yRi[k];
      im[N - k] = yRr[k] - yLi[k];
    }
    this.fft.transform(re, im, true);

    const accL = this.accL;
    const accR = this.accR;
    const scale = this.olaScale;
    for (let k = 0; k < N; k++) {
      const w = win[k] * scale;
      accL[k] += re[k] * w;
      accR[k] += im[k] * w;
    }
    for (let k = 0; k < H; k++) {
      this.wetL[k] = accL[k];
      this.wetR[k] = accR[k];
    }
    accL.copyWithin(0, H); accL.fill(0, N - H);
    accR.copyWithin(0, H); accR.fill(0, N - H);

    // This frame's spectra and rotations become the next frame's history.
    this.pLr = xLr; this.xLr = pLr;
    this.pLi = xLi; this.xLi = pLi;
    this.pRr = xRr; this.xRr = pRr;
    this.pRi = xRi; this.xRi = pRi;
    this.prevTheta = theta; this.theta = prevTheta;
    this.hasPrev = true;
  };

  if (typeof module === 'object' && module && module.exports) {
    module.exports = { PitchShifter: PitchShifter, Fft: Fft };
  }

  // ---------------------------------------------------------------------------
  // In-frame bridge. Only active when this script runs directly inside the
  // app page's YouTube iframe.
  // ---------------------------------------------------------------------------
  if (!root || !root.document || root.parent === root || root.parent !== root.top) return;
  if (root.__songbookPitch) return;

  // Origin of the page embedding the player, or null if the browser hides it.
  const parentOrigin = (function () {
    const ancestors = root.location.ancestorOrigins;
    // A masked ancestor reads as the string 'null', which postMessage rejects.
    if (ancestors && ancestors.length) return ancestors[0] === 'null' ? null : ancestors[0];
    try {
      return root.document.referrer ? new URL(root.document.referrer).origin : null;
    } catch (e) {
      return null;
    }
  })();

  // The Chrome extension injects this into every YouTube embed on the web, so it
  // lists the pages allowed to use it (config.js, e.g. 'https://example.app' or
  // 'http://localhost:*'); anywhere else the script stays silent and inert. The
  // Android shell only ever shows the app and sets no list.
  const allowedParents = root.__songbookPitchAllowedParents;
  function isAllowedParent(origin) {
    if (!allowedParents) return true;
    if (!origin) return false;
    for (let i = 0; i < allowedParents.length; i++) {
      const rule = allowedParents[i];
      if (rule === origin) return true;
      if (/:\*$/.test(rule)) {
        const base = rule.slice(0, -2);
        if (origin === base || origin.indexOf(base + ':') === 0) return true;
      }
    }
    return false;
  }
  if (!isAllowedParent(parentOrigin)) return;

  // A copy may already run here in another JS world: removing the extension and
  // adding it back leaves the first copy running in open players beside the new
  // one. The first copy keeps the audio (a media element can be routed through
  // Web Audio only once), so a later one stands down. Window properties are
  // per world, but DOM events reach every world, so ask with one.
  const HELLO_EVENT = 'songbook-pitch-hello';
  const HELLO_REPLY_EVENT = 'songbook-pitch-hello-reply';
  let alreadyRunning = false;
  const onHelloReply = function () { alreadyRunning = true; };
  root.addEventListener(HELLO_REPLY_EVENT, onHelloReply);
  root.dispatchEvent(new root.Event(HELLO_EVENT));
  root.removeEventListener(HELLO_REPLY_EVENT, onHelloReply);
  if (alreadyRunning) return;
  root.addEventListener(HELLO_EVENT, function () {
    root.dispatchEvent(new root.Event(HELLO_REPLY_EVENT));
  });

  const SET_TYPE = 'songbook:pitch';
  const STATUS_TYPE = 'songbook:pitch-status';
  const PROTOCOL_VERSION = 1;
  // Large enough to ride out main-thread stalls: this frame shares its renderer
  // main thread with the app page in an Android WebView.
  const BUFFER_SIZE = 4096;

  const bridge = {
    semitones: 0,
    ctx: null,
    shifter: null,
    processor: null,
    media: [],
    failed: typeof WeakSet === 'function' ? new WeakSet() : null,
    error: null,
    wasPlaying: false,
    blockedTimer: null
  };
  // Exposed for debugging from DevTools (chrome://inspect) only.
  Object.defineProperty(root, '__songbookPitch', { value: bridge });

  function isActive() {
    return bridge.semitones !== 0 &&
      bridge.media.length > 0 &&
      !!bridge.ctx && bridge.ctx.state === 'running';
  }

  function postStatus() {
    try {
      root.parent.postMessage({
        type: STATUS_TYPE,
        version: PROTOCOL_VERSION,
        semitones: bridge.semitones,
        active: isActive(),
        error: bridge.error
      }, parentOrigin || '*');
    } catch (e) {}
  }

  function setError(code) {
    if (bridge.error === code) return;
    bridge.error = code;
    postStatus();
  }

  function isAnyMediaPlaying() {
    const list = bridge.media;
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!m.paused && !m.ended) return true;
    }
    return false;
  }

  function onAudioProcess(event) {
    const input = event.inputBuffer;
    const output = event.outputBuffer;
    const outL = output.getChannelData(0);
    const outR = output.numberOfChannels > 1 ? output.getChannelData(1) : new Float32Array(outL.length);

    if (!isAnyMediaPlaying()) {
      // Nothing is playing: skip the DSP and start clean on the next play.
      outL.fill(0);
      outR.fill(0);
      bridge.wasPlaying = false;
      return;
    }
    if (!bridge.wasPlaying) {
      bridge.shifter.reset();
      bridge.wasPlaying = true;
    }
    const inL = input.getChannelData(0);
    const inR = input.numberOfChannels > 1 ? input.getChannelData(1) : inL;
    bridge.shifter.process(inL, inR, outL, outR);
  }

  function hookMedia(el) {
    const ctx = bridge.ctx;
    // Only route a video through a running context: routing it into a
    // suspended one would silence it.
    if (!ctx || ctx.state !== 'running') return;
    if (bridge.media.indexOf(el) !== -1) return;
    if (bridge.failed && bridge.failed.has(el)) return;
    try {
      const source = ctx.createMediaElementSource(el);
      source.connect(bridge.processor);
      bridge.media.push(el);
      if (bridge.error === 'hook-failed') bridge.error = null;
    } catch (e) {
      if (bridge.failed) bridge.failed.add(el);
      bridge.error = 'hook-failed';
    }
    postStatus();
  }

  function hookAllMedia() {
    const list = root.document.querySelectorAll('video, audio');
    for (let i = 0; i < list.length; i++) hookMedia(list[i]);
  }

  function resumeContext() {
    const ctx = bridge.ctx;
    if (!ctx || ctx.state === 'running' || ctx.state === 'closed') return;
    try {
      const pending = ctx.resume();
      if (pending && typeof pending.catch === 'function') pending.catch(function () {});
    } catch (e) {}
    clearTimeout(bridge.blockedTimer);
    bridge.blockedTimer = setTimeout(function () {
      if (bridge.ctx && bridge.ctx.state !== 'running') setError('audio-blocked');
    }, 2000);
  }

  function ensureContext() {
    if (bridge.ctx) return bridge.ctx;
    const AudioCtx = root.AudioContext || root.webkitAudioContext;
    if (!AudioCtx) {
      bridge.error = 'no-webaudio';
      return null;
    }
    let ctx;
    try {
      ctx = new AudioCtx({ latencyHint: 'playback' });
    } catch (e) {
      bridge.error = 'no-webaudio';
      return null;
    }
    if (typeof ctx.createScriptProcessor !== 'function') {
      bridge.error = 'no-webaudio';
      try { ctx.close(); } catch (e) {}
      return null;
    }

    const shifter = new PitchShifter(ctx.sampleRate);
    shifter.setSemitones(bridge.semitones);
    const processor = ctx.createScriptProcessor(BUFFER_SIZE, 2, 2);
    processor.onaudioprocess = onAudioProcess;
    processor.connect(ctx.destination);

    bridge.ctx = ctx;
    bridge.shifter = shifter;
    bridge.processor = processor;

    ctx.onstatechange = function () {
      if (ctx.state === 'running') {
        clearTimeout(bridge.blockedTimer);
        if (bridge.error === 'audio-blocked') bridge.error = null;
        if (bridge.semitones !== 0) hookAllMedia();
      }
      postStatus();
    };
    return ctx;
  }

  function applySemitones(n) {
    bridge.semitones = n;
    if (bridge.shifter) bridge.shifter.setSemitones(n);
    if (n !== 0) {
      const ctx = ensureContext();
      if (ctx) {
        if (ctx.state === 'running') hookAllMedia();
        else resumeContext();
      }
    }
    postStatus();
  }

  root.addEventListener('message', function (event) {
    if (event.source !== root.parent || !isAllowedParent(event.origin)) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.type !== SET_TYPE) return;
    // Ours, not the player's: keep it away from YouTube's own message handlers.
    event.stopImmediatePropagation();
    let n = Math.round(Number(data.semitones));
    if (!isFinite(n)) n = 0;
    applySemitones(Math.max(-12, Math.min(12, n)));
  }, true);

  // 'play' does not bubble, but a capturing listener on the document sees it.
  root.document.addEventListener('play', function (event) {
    const target = event.target;
    if (!root.HTMLMediaElement || !(target instanceof root.HTMLMediaElement)) return;
    if (bridge.semitones === 0 || !bridge.ctx) return;
    if (bridge.ctx.state === 'running') hookMedia(target);
    else resumeContext();
  }, true);

  root.document.addEventListener('pointerdown', resumeContext, true);

  postStatus();
})(typeof window !== 'undefined' ? window : undefined);
