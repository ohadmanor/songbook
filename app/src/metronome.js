/**
 * metronome.js
 * Web Audio API metronome (kick/hi-hat synthesis) and visual LED beat timer.
 */

let metroAudioCtx = null;

function playTick(isDownbeat = false) {
  if (!metroAudioCtx) {
    metroAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (metroAudioCtx.state === 'suspended') {
    metroAudioCtx.resume();
  }

  const time = metroAudioCtx.currentTime;

  if (isDownbeat) {
    // Foot Drum (Kick Drum) on the downbeat/new bar
    const osc = metroAudioCtx.createOscillator();
    const gain = metroAudioCtx.createGain();

    osc.connect(gain);
    gain.connect(metroAudioCtx.destination);

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(30, time + 0.15);

    gain.gain.setValueAtTime(1.0, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);

    osc.start(time);
    osc.stop(time + 0.18);
  } else {
    // Closed Hi-Hat on other beats
    const bufferSize = metroAudioCtx.sampleRate * 0.05;
    const buffer = metroAudioCtx.createBuffer(1, bufferSize, metroAudioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    const noise = metroAudioCtx.createBufferSource();
    noise.buffer = buffer;

    const filter = metroAudioCtx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(7000, time);

    const gain = metroAudioCtx.createGain();
    gain.gain.setValueAtTime(0.2, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.04);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(metroAudioCtx.destination);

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
