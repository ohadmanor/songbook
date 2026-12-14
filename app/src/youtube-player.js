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

function startYtTimePolling() {
  stopYtTimePolling();
  ytTimeInterval = setInterval(() => {
    if (!ytPlayer || !ytPlayerReady || typeof ytPlayer.getCurrentTime !== 'function') return;
    const readout = document.getElementById('yt-time-readout');
    if (readout) {
      readout.textContent = formatYtTime(ytPlayer.getCurrentTime());
    }
  }, 500);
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

  setYouTubeStatusMessage('');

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
        const readout = document.getElementById('yt-time-readout');
        if (readout) readout.textContent = formatYtTime(parsed.startSeconds || 0);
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
              if (syncEnabled && state.isScrolling && typeof toggleAutoScroll === 'function') {
                toggleAutoScroll();
              }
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
  const speedBtn = document.getElementById('yt-speed-btn');
  const expandBtn = document.getElementById('yt-expand-btn');
  const closeBtn = document.getElementById('yt-close-btn');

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
