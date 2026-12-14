/**
 * metronome.js
 * Web Audio API metronome (kick/hi-hat synthesis) and visual LED beat timer.
 */

let metroAudioCtx = null;

function ensureMetroAudioContext() {
  if (!metroAudioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    metroAudioCtx = new AudioCtx();
  }
  if (metroAudioCtx.state === 'suspended') {
    metroAudioCtx.resume().catch(() => {});
  }
  return metroAudioCtx;
}

async function playTick(isDownbeat = false) {
  const ctx = ensureMetroAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    try {
      await ctx.resume();
    } catch (e) {
      return;
    }
  }

  const time = ctx.currentTime;

  if (isDownbeat) {
    // Foot Drum (Kick Drum) on the downbeat/new bar
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(30, time + 0.15);

    gain.gain.setValueAtTime(1.0, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);

    osc.start(time);
    osc.stop(time + 0.18);
  } else {
    // Closed Hi-Hat on other beats
    const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * 0.05));
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(7000, time);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.2, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.04);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    noise.start(time);
    noise.stop(time + 0.04);
  }
}

function updateMetronomeTimer() {
  if (state.metroIntervalId) {
    clearInterval(state.metroIntervalId);
    state.metroIntervalId = null;
  }

  if (el.metroLed) {
    el.metroLed.style.backgroundColor = 'var(--text-secondary)';
    el.metroLed.style.boxShadow = 'none';
  }

  if (state.metroMode !== 'off') {
    const intervalMs = (60 / state.metroBpm) * 1000;
    state.metroBeatCounter = 0;

    triggerMetroBeat();

    state.metroIntervalId = setInterval(() => {
      triggerMetroBeat();
    }, intervalMs);
  }
}

function triggerMetroBeat() {
  const beats = parseInt(state.metroBeats) || 4;
  const isDownbeat = (state.metroBeatCounter % beats) === 0;

  if (state.metroMode === 'audio') {
    try {
      playTick(isDownbeat);
    } catch (e) {
      console.warn("AudioContext error:", e);
    }
  }

  if (el.metroLed) {
    const flashColor = isDownbeat ? '#22c55e' : '#eab308';
    el.metroLed.style.backgroundColor = flashColor;
    el.metroLed.style.boxShadow = `0 0 8px ${flashColor}`;

    setTimeout(() => {
      if (state.metroIntervalId) {
        el.metroLed.style.backgroundColor = 'var(--text-secondary)';
        el.metroLed.style.boxShadow = 'none';
      }
    }, 100);
  }

  state.metroBeatCounter++;
}

function changeBpm(delta) {
  const newBpm = Math.max(40, Math.min(250, state.metroBpm + delta));
  if (newBpm !== state.metroBpm) {
    state.metroBpm = newBpm;
    if (el.metroBpmVal) {
      el.metroBpmVal.textContent = newBpm;
    }

    const song = state.songs.find(s => s.id === state.currentSongId);
    if (song) {
      song.bpm = newBpm;
      if (db) {
        dbPutSong(db, song).catch(e => console.error("Error saving song BPM:", e));
      }
    }

    if (state.metroIntervalId) {
      updateMetronomeTimer();
    }
  }
}
