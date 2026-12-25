/**
 * youtube-player.js
 * Per-song YouTube URL parsing and persistent, scroll-safe play-along dock.
 */

let ytApiPromise = null;
let ytPlayer = null;
let ytPlayerReady = false;
let ytTimeInterval = null;
let ytPendingLoad = null;
let ytIsPlaying = false;
const YT_SPEEDS = [1, 0.75, 0.5];
let ytSpeedIndex = 0;
const YT_SEEK_SECONDS = 10;
let ytCurrentStartSeconds = 0;
let ytIsSeeking = false;
let ytSeekLockUntil = 0;

// --- Key-matched audio --------------------------------------------------------
// The player is a cross-origin iframe, so this page cannot reach its audio. In
// the Android app, and in Chrome/Edge with the Songbook Key Shift extension, a
// helper (src/youtube-pitch-frame.js) runs inside the YouTube frame and shifts
// the pitch on request; see that file for the message protocol. Nothing is posted to the frame until the helper has announced
// itself, so a plain browser never sends YouTube anything unexpected.
const YT_PITCH_SET = 'songbook:pitch';
const YT_PITCH_STATUS = 'songbook:pitch-status';
let ytPitchBridge = null; // last status from the frame helper; null until one arrives

// Store pages of the Songbook Key Shift extension. Paste each one in once the
// extension is published there; until then the player explains the original
// key without offering a link. Edge installs from the Chrome Web Store too,
// after one extra "Allow extensions from other stores" click, so the Chrome
// link stands in while the Edge one is empty.
const KEY_SHIFT_STORE_URLS = {
  chrome: '', // https://chromewebstore.google.com/detail/<item id>
  edge: ''    // https://microsoftedge.microsoft.com/addons/detail/<product id>
};
let ytKeyShiftInstallClicked = false;

function parseYouTubeStartSeconds(rawTime) {
  if (!rawTime) return 0;
  const str = String(rawTime).trim();
  if (/^\d+$/.test(str)) return parseInt(str, 10);

  const match = str.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i);
  if (!match) return 0;
  const h = parseInt(match[1] || '0', 10);
  const m = parseInt(match[2] || '0', 10);
  const s = parseInt(match[3] || '0', 10);
  return h * 3600 + m * 60 + s;
}

function parseYouTubeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) {
    return { videoId: trimmed, startSeconds: 0 };
  }

  let url;
  try {
    url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch (e) {
    return null;
  }

  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  let videoId = null;

  if (host === 'youtu.be') {
    videoId = url.pathname.split('/').filter(Boolean)[0] || null;
  } else if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    if (url.pathname === '/watch') {
      videoId = url.searchParams.get('v');
    } else {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['embed', 'shorts', 'live', 'v'].includes(parts[0])) {
        videoId = parts[1];
      }
    }
  }

  if (!videoId || !/^[A-Za-z0-9_-]{11}$/.test(videoId)) {
    return null;
  }

  const startRaw = url.searchParams.get('t') || url.searchParams.get('start');
  const startSeconds = parseYouTubeStartSeconds(startRaw);
  return { videoId, startSeconds };
}

function formatYtTime(totalSec) {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function loadYouTubeIframeApi() {
  if (window.YT && window.YT.Player) {
    return Promise.resolve();
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise((resolve, reject) => {
    if (navigator.onLine === false) {
      ytApiPromise = null;
      reject(new Error('Offline'));
      return;
    }

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof prevReady === 'function') prevReady();
      resolve();
    };

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      ytApiPromise = null;
      reject(new Error('Failed to load YouTube IFrame API'));
    };
    document.head.appendChild(script);
  });

  return ytApiPromise;
}

function updateYouTubeDockControlsUI() {
  const playBtn = document.getElementById('yt-playpause-btn');
  const speedBtn = document.getElementById('yt-speed-btn');
  const expandBtn = document.getElementById('yt-expand-btn');
  const dock = el.youtubeDock;

  if (playBtn) {
    playBtn.textContent = ytIsPlaying ? 'Pause' : 'Play';
    playBtn.classList.toggle('playing', ytIsPlaying);
  }
  if (speedBtn) {
    const rate = YT_SPEEDS[ytSpeedIndex];
    speedBtn.textContent = `${rate === 1 ? '1.0' : rate}x`;
  }
  if (dock && expandBtn) {
    const isPip = dock.classList.contains('mode-pip');
    expandBtn.title = isPip ? 'Minimize to Mini Bar' : 'Expand Video';
    expandBtn.setAttribute('aria-label', expandBtn.title);
  }
}

function updateYouTubeTimeUI(currentSec, durationSec) {
  const readout = document.getElementById('yt-time-readout');
  const durationEl = document.getElementById('yt-duration-readout');
  const seekBar = document.getElementById('yt-seek-bar');
  const safeCurrent = Math.max(0, Number(currentSec) || 0);
  const safeDuration = Math.max(0, Number(durationSec) || 0);

  if (readout) {
    readout.textContent = formatYtTime(safeCurrent);
  }
  if (durationEl) {
    durationEl.textContent = safeDuration > 0 ? formatYtTime(safeDuration) : '--:--';
  }
  if (seekBar) {
    const maxVal = safeDuration > 0 ? Math.floor(safeDuration) : 0;
    const clampedVal = maxVal > 0 ? Math.min(Math.floor(safeCurrent), maxVal) : 0;
    seekBar.max = String(maxVal);
    seekBar.value = String(clampedVal);
    seekBar.disabled = !(maxVal > 0);
    const pct = maxVal > 0 ? Math.min(100, (clampedVal / maxVal) * 100) : 0;
    seekBar.style.setProperty('--yt-progress', `${pct}%`);
  }
}

function syncYouTubeTimeFromPlayer() {
  if (!ytPlayer || !ytPlayerReady || typeof ytPlayer.getCurrentTime !== 'function') return;
  if (ytIsSeeking || Date.now() < ytSeekLockUntil) return;
  const current = ytPlayer.getCurrentTime() || 0;
  const duration = typeof ytPlayer.getDuration === 'function' ? (ytPlayer.getDuration() || 0) : 0;
  updateYouTubeTimeUI(current, duration);
}

function seekYouTubeTo(seconds) {
  if (!ytPlayer || !ytPlayerReady || typeof ytPlayer.seekTo !== 'function') return;
  const duration = typeof ytPlayer.getDuration === 'function' ? (ytPlayer.getDuration() || 0) : 0;
  let target = Math.max(0, Number(seconds) || 0);
  if (duration > 0) {
    target = Math.min(duration, target);
  }
  ytSeekLockUntil = Date.now() + 600;
  ytPlayer.seekTo(target, true);
  updateYouTubeTimeUI(target, duration);
}

function seekYouTubeBy(deltaSeconds) {
  if (!ytPlayer || !ytPlayerReady || typeof ytPlayer.seekTo !== 'function') return;
  const current = typeof ytPlayer.getCurrentTime === 'function' ? (ytPlayer.getCurrentTime() || 0) : 0;
  seekYouTubeTo(current + deltaSeconds);
}

function restartYouTubeVideo() {
  if (!ytPlayer || !ytPlayerReady || typeof ytPlayer.seekTo !== 'function') return;
  seekYouTubeTo(ytCurrentStartSeconds || 0);
  const YTState = window.YT && window.YT.PlayerState;
  const playerState = typeof ytPlayer.getPlayerState === 'function' ? ytPlayer.getPlayerState() : null;
  if (YTState && playerState === YTState.ENDED && typeof ytPlayer.playVideo === 'function') {
    ytPlayer.playVideo();
  }
  const syncCheckbox = document.getElementById('yt-sync-scroll');
  if (syncCheckbox && syncCheckbox.checked && el && el.songViewport) {
    el.songViewport.scrollTop = 0;
    state.scrollAccumulator = 0;
    state.lastSetScrollTop = 0;
  }
}

function startYtTimePolling() {
  stopYtTimePolling();
  syncYouTubeTimeFromPlayer();
  ytTimeInterval = setInterval(syncYouTubeTimeFromPlayer, 500);
}

function stopYtTimePolling() {
  if (ytTimeInterval) {
    clearInterval(ytTimeInterval);
    ytTimeInterval = null;
  }
}

function applyYouTubeDockMode(mode) {
  const dock = el.youtubeDock;
  if (!dock) return;
  state.youtubeDockMode = mode === 'pip' ? 'pip' : 'mini';
  dock.classList.toggle('mode-pip', state.youtubeDockMode === 'pip');
  dock.classList.toggle('mode-mini', state.youtubeDockMode !== 'pip');
  updateYouTubeDockControlsUI();
}

/**
 * Semitones to shift the audio for a display transpose offset. A key is a pitch
 * class, so +7 and -5 give the same key; the audio takes the shorter way
 * because a smaller shift sounds noticeably more natural.
 */
function youtubeAudioSemitones(offset) {
  let n = Math.round(offset || 0) % 12;
  if (n > 6) n -= 12;
  if (n < -6) n += 12;
  return n;
}

function getYouTubeIframe() {
  const node = document.getElementById('yt-iframe-target');
  return node && node.tagName === 'IFRAME' ? node : null;
}

// Desktop Chrome, Edge and other Chromium browsers can run the Songbook Key
// Shift extension (devops/chrome-extension); mobile Chromium has no extensions.
function canUseKeyShiftExtension() {
  const uaData = navigator.userAgentData;
  return !!uaData && !uaData.mobile && Array.isArray(uaData.brands) &&
    uaData.brands.some((b) => /Chromium/i.test(b.brand));
}

function keyShiftStoreUrl() {
  const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
  const isEdge = brands.some((b) => /Edge/i.test(b.brand));
  return (isEdge && KEY_SHIFT_STORE_URLS.edge) || KEY_SHIFT_STORE_URLS.chrome;
}

function isAndroidPitchUnsupported() {
  const bridge = window.AndroidApp;
  if (!bridge || typeof bridge.isYouTubePitchSupported !== 'function') return false;
  try {
    return !bridge.isYouTubePitchSupported();
  } catch (e) {
    return false;
  }
}

function updateYouTubeKeyUI() {
  const badge = document.getElementById('yt-key-badge');
  const note = document.getElementById('yt-key-note');
  const offset = state.transposeOffset || 0;
  const semitones = youtubeAudioSemitones(offset);
  const following = !!ytPitchBridge && !ytPitchBridge.error && semitones !== 0;

  if (badge) {
    const pending = following && (ytPitchBridge.semitones !== semitones || !ytPitchBridge.active);
    badge.hidden = !following;
    badge.classList.toggle('pending', pending);
    if (following) {
      const steps = Math.abs(semitones);
      badge.textContent = `♪ ${offset > 0 ? '+' : ''}${offset}`;
      badge.title = `YouTube audio follows the displayed key ` +
        `(shifted ${steps} semitone${steps === 1 ? '' : 's'} ${semitones > 0 ? 'up' : 'down'})` +
        (pending ? ' — starting…' : '');
    }
  }

  if (note) {
    let msg = '';
    let installUrl = '';
    if (semitones !== 0) {
      if (ytPitchBridge && ytPitchBridge.error === 'audio-blocked') {
        msg = 'Could not start key-matched audio. Tap the video, then change the key again.';
      } else if (ytPitchBridge && ytPitchBridge.error) {
        msg = 'This video’s audio cannot follow the key; it plays in the original key.';
      } else if (!ytPitchBridge && ytPlayerReady) {
        // A helper announces itself before the player is ready, so by now its
        // absence is settled; saying so earlier would flash past those who have it.
        if (isAndroidPitchUnsupported()) {
          msg = 'Key-matched YouTube audio needs a newer Android System WebView. The audio plays in the original key.';
        } else if (!window.AndroidApp && canUseKeyShiftExtension()) {
          installUrl = keyShiftStoreUrl();
          if (installUrl && ytKeyShiftInstallClicked) {
            // A fresh install starts in this tab by itself (devops/chrome-extension/background.js).
            msg = 'Once the extension is added, the audio follows the key by itself. If it does not, reload this page.';
          } else if (installUrl) {
            msg = 'YouTube audio plays in the original key. To hear it in the displayed key, add the free Songbook Key Shift extension.';
          } else {
            msg = 'YouTube audio plays in the original key. Add the Songbook Key Shift extension to Chrome or Edge to hear it in the displayed key.';
          }
        } else if (!window.AndroidApp) {
          msg = 'YouTube audio plays in the original key here. The Android app and the Chrome/Edge extension play it in the displayed key.';
        }
      }
    }
    renderYouTubeKeyNote(note, msg, installUrl);
  }
}

function renderYouTubeKeyNote(note, msg, installUrl) {
  // Rebuilt only when it changes, so a link being pointed at keeps its focus.
  const key = `${msg}\n${installUrl}`;
  if (note.dataset.key === key) return;
  note.dataset.key = key;
  note.textContent = msg;
  if (msg && installUrl) {
    const link = document.createElement('a');
    link.className = 'youtube-dock-note-action';
    link.href = installUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = ytKeyShiftInstallClicked ? 'Open the store page again' : 'Get the extension';
    link.addEventListener('click', () => {
      ytKeyShiftInstallClicked = true;
      // After the store tab opens, so the link is not swapped out from under the click.
      setTimeout(updateYouTubeKeyUI, 0);
    });
    note.append(' ', link);
  }
  note.style.display = msg ? 'block' : 'none';
}

/** Tell the frame helper which key to play in; a no-op until it has announced itself. */
function syncYouTubePitch() {
  updateYouTubeKeyUI();
  if (!ytPitchBridge) return;
  const frame = getYouTubeIframe();
  if (!frame || !frame.contentWindow) return;
  const semitones = youtubeAudioSemitones(state.transposeOffset);
  if (ytPitchBridge.semitones === semitones) return;
  let targetOrigin;
  try {
    targetOrigin = new URL(frame.src).origin;
  } catch (e) {
    return;
  }
  frame.contentWindow.postMessage({ type: YT_PITCH_SET, semitones }, targetOrigin);
}

function handleYouTubePitchMessage(event) {
  const data = event.data;
  if (!data || typeof data !== 'object' || data.type !== YT_PITCH_STATUS) return;
  const frame = getYouTubeIframe();
  if (!frame || event.source !== frame.contentWindow) return;
  ytPitchBridge = {
    semitones: Number(data.semitones) || 0,
    active: !!data.active,
    error: typeof data.error === 'string' ? data.error : null
  };
  // Re-sends when the frame disagrees with the current key: covers a freshly
  // loaded frame (it starts at 0) and a key change made while one was in flight.
  syncYouTubePitch();
}

function setYouTubeStatusMessage(msg) {
  const statusEl = document.getElementById('yt-dock-status');
  if (!statusEl) return;
  if (msg) {
    statusEl.textContent = msg;
    statusEl.style.display = 'block';
  } else {
    statusEl.textContent = '';
    statusEl.style.display = 'none';
  }
}

function createOrLoadYouTubeVideo(parsed, autoplay = false) {
  const frameWrap = document.getElementById('yt-iframe-target');
  if (!frameWrap) return;

  ytCurrentStartSeconds = parsed.startSeconds || 0;
  ytSeekLockUntil = 0;
  ytIsSeeking = false;
  setYouTubeStatusMessage('');
  updateYouTubeTimeUI(ytCurrentStartSeconds, 0);

  loadYouTubeIframeApi()
    .then(() => {
      if (!state.youtubeDockOpen) return;

      if (ytPlayer && ytPlayerReady) {
        if (autoplay) {
          ytPlayer.loadVideoById({
            videoId: parsed.videoId,
            startSeconds: parsed.startSeconds || 0
          });
        } else {
          ytPlayer.cueVideoById({
            videoId: parsed.videoId,
            startSeconds: parsed.startSeconds || 0
          });
        }
        updateYouTubeTimeUI(parsed.startSeconds || 0, 0);
        return;
      }

      ytPendingLoad = { parsed, autoplay };
      if (ytPlayer) return;

      const playerVars = {
        playsinline: 1,
        rel: 0,
        modestbranding: 1,
        start: parsed.startSeconds || 0
      };
      if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
        playerVars.origin = window.location.origin;
      }

      ytPlayer = new window.YT.Player('yt-iframe-target', {
        videoId: parsed.videoId,
        width: '100%',
        height: '100%',
        playerVars,
        events: {
          onReady: (event) => {
            ytPlayerReady = true;
            event.target.setPlaybackRate(YT_SPEEDS[ytSpeedIndex]);
            syncYouTubePitch();
            syncYouTubeTimeFromPlayer();
            if (ytPendingLoad && ytPendingLoad.parsed.videoId !== parsed.videoId) {
              const next = ytPendingLoad;
              ytPendingLoad = null;
              createOrLoadYouTubeVideo(next.parsed, next.autoplay);
            } else if (ytPendingLoad && ytPendingLoad.autoplay) {
              ytPendingLoad = null;
              event.target.playVideo();
            }
          },
          onStateChange: (event) => {
            const YTState = window.YT && window.YT.PlayerState;
            if (!YTState) return;
            const syncCheckbox = document.getElementById('yt-sync-scroll');
            const syncEnabled = syncCheckbox && syncCheckbox.checked;

            if (event.data === YTState.PLAYING) {
              ytIsPlaying = true;
              startYtTimePolling();
              if (syncEnabled && !state.isScrolling && typeof toggleAutoScroll === 'function') {
                toggleAutoScroll();
              }
            } else if (event.data === YTState.PAUSED || event.data === YTState.ENDED) {
              ytIsPlaying = false;
              stopYtTimePolling();
              syncYouTubeTimeFromPlayer();
              if (syncEnabled && state.isScrolling && typeof toggleAutoScroll === 'function') {
                toggleAutoScroll();
              }
            } else if (event.data === YTState.CUED) {
              syncYouTubeTimeFromPlayer();
            }
            updateYouTubeDockControlsUI();
          },
          onError: () => {
            ytIsPlaying = false;
            stopYtTimePolling();
            updateYouTubeDockControlsUI();
            setYouTubeStatusMessage('Video unavailable or embedding disabled.');
          }
        }
      });
    })
    .catch((err) => {
      console.warn('YouTube API error:', err);
      setYouTubeStatusMessage(
        navigator.onLine === false
          ? 'Offline — connect to play YouTube.'
          : 'Could not load YouTube player.'
      );
    });
}

function openYouTubeDock(song, autoplay = true) {
  if (!song || !el.youtubeDock) return;
  const parsed = parseYouTubeUrl(song.youtubeUrl);
  if (!parsed) {
    showToast('Invalid or missing YouTube link.');
    return;
  }

  state.youtubeDockOpen = true;
  state.youtubeActiveSongId = song.id;

  const titleEl = document.getElementById('yt-dock-title');
  if (titleEl) titleEl.textContent = song.title || 'YouTube';

  applyYouTubeDockMode(state.youtubeDockMode || 'mini');
  el.youtubeDock.style.display = 'flex';
  createOrLoadYouTubeVideo(parsed, autoplay);
  updateYouTubeHeaderButtonState();
  syncYouTubePitch();
}

function closeYouTubeDock() {
  state.youtubeDockOpen = false;
  if (ytPlayer && ytPlayerReady && typeof ytPlayer.pauseVideo === 'function') {
    try {
      ytPlayer.pauseVideo();
    } catch (e) {}
  }
  ytIsPlaying = false;
  stopYtTimePolling();
  if (el.youtubeDock) {
    el.youtubeDock.style.display = 'none';
  }
  updateYouTubeDockControlsUI();
  updateYouTubeHeaderButtonState();
}

function updateYouTubeHeaderButtonState() {
  const btn = document.getElementById('song-youtube-toggle-btn');
  if (!btn) return;
  btn.classList.toggle('active', !!state.youtubeDockOpen);
}

function onActiveSongChangedForYouTube(song) {
  // Every key change re-renders the song and lands here, as does every song
  // change (which resets or restores the offset), so this keeps the audio's
  // key in step with what is on screen.
  syncYouTubePitch();

  if (!song) {
    closeYouTubeDock();
    state.youtubeActiveSongId = null;
    return;
  }

  if (song.id === state.youtubeActiveSongId) {
    // Same song re-rendered (e.g. transpose, theme, font size): keep playing!
    updateYouTubeHeaderButtonState();
    return;
  }

  state.youtubeActiveSongId = song.id;
  const parsed = parseYouTubeUrl(song.youtubeUrl);

  if (!state.youtubeDockOpen) return;

  if (!parsed) {
    closeYouTubeDock();
    return;
  }

  const titleEl = document.getElementById('yt-dock-title');
  if (titleEl) titleEl.textContent = song.title || 'YouTube';
  ytIsPlaying = false;
  updateYouTubeDockControlsUI();
  createOrLoadYouTubeVideo(parsed, false);
}

function initYouTubeDockListeners() {
  const playBtn = document.getElementById('yt-playpause-btn');
  const restartBtn = document.getElementById('yt-restart-btn');
  const rewindBtn = document.getElementById('yt-rewind-btn');
  const forwardBtn = document.getElementById('yt-forward-btn');
  const seekBar = document.getElementById('yt-seek-bar');
  const speedBtn = document.getElementById('yt-speed-btn');
  const expandBtn = document.getElementById('yt-expand-btn');
  const closeBtn = document.getElementById('yt-close-btn');

  window.addEventListener('message', handleYouTubePitchMessage);

  if (playBtn) {
    playBtn.addEventListener('click', () => {
      if (!ytPlayer || !ytPlayerReady) return;
      if (ytIsPlaying) {
        ytPlayer.pauseVideo();
      } else {
        ytPlayer.playVideo();
      }
    });
  }

  if (restartBtn) {
    restartBtn.addEventListener('click', () => {
      restartYouTubeVideo();
    });
  }

  if (rewindBtn) {
    rewindBtn.addEventListener('click', () => {
      seekYouTubeBy(-YT_SEEK_SECONDS);
    });
  }

  if (forwardBtn) {
    forwardBtn.addEventListener('click', () => {
      seekYouTubeBy(YT_SEEK_SECONDS);
    });
  }

  if (seekBar) {
    seekBar.addEventListener('input', () => {
      ytIsSeeking = true;
      const val = Number(seekBar.value) || 0;
      const max = Number(seekBar.max) || 0;
      const readout = document.getElementById('yt-time-readout');
      if (readout) readout.textContent = formatYtTime(val);
      const pct = max > 0 ? Math.min(100, (val / max) * 100) : 0;
      seekBar.style.setProperty('--yt-progress', `${pct}%`);
    });
    seekBar.addEventListener('change', () => {
      ytIsSeeking = false;
      seekYouTubeTo(Number(seekBar.value) || 0);
    });
  }

  if (speedBtn) {
    speedBtn.addEventListener('click', () => {
      ytSpeedIndex = (ytSpeedIndex + 1) % YT_SPEEDS.length;
      const rate = YT_SPEEDS[ytSpeedIndex];
      if (ytPlayer && ytPlayerReady && typeof ytPlayer.setPlaybackRate === 'function') {
        ytPlayer.setPlaybackRate(rate);
      }
      updateYouTubeDockControlsUI();
    });
  }

  if (expandBtn) {
    expandBtn.addEventListener('click', () => {
      const nextMode = state.youtubeDockMode === 'pip' ? 'mini' : 'pip';
      applyYouTubeDockMode(nextMode);
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      closeYouTubeDock();
    });
  }
}
