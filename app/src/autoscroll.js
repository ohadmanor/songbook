/**
 * autoscroll.js
 * Smooth sub-pixel auto-scroll engine and Screen Wake Lock management.
 */

function updateScrollSpeedUI() {
  if (el.scrollSpeedVal) {
    el.scrollSpeedVal.textContent = state.scrollSpeed;
  }
  if (el.fullscreenScrollSpeedVal) {
    el.fullscreenScrollSpeedVal.textContent = state.scrollSpeed;
  }
  const gigInlineVal = document.getElementById('gig-inline-speed-val');
  if (gigInlineVal) {
    gigInlineVal.textContent = state.scrollSpeed;
  }
}

function changeScrollSpeed(delta) {
  const nextSpeed = Math.max(1, Math.min(10, state.scrollSpeed + delta));
  if (nextSpeed === state.scrollSpeed) return;
  state.scrollSpeed = nextSpeed;
  updateScrollSpeedUI();
}

function toggleAutoScroll() {
  state.isScrolling = !state.isScrolling;

  if (state.isScrolling) {
    el.scrollToggleBtn.textContent = 'Pause';
    el.scrollToggleBtn.classList.add('active');
    if (el.fullscreenScrollToggleBtn) {
      el.fullscreenScrollToggleBtn.textContent = 'Pause';
      el.fullscreenScrollToggleBtn.classList.add('active');
    }
    lastScrollTime = performance.now();
    state.scrollAccumulator = el.songViewport.scrollTop;
    state.lastSetScrollTop = el.songViewport.scrollTop;
    scrollAnimationId = requestAnimationFrame(autoScrollStep);
    showToast("Auto-scroll started.");
  } else {
    el.scrollToggleBtn.textContent = 'Play';
    el.scrollToggleBtn.classList.remove('active');
    if (el.fullscreenScrollToggleBtn) {
      el.fullscreenScrollToggleBtn.textContent = 'Play';
      el.fullscreenScrollToggleBtn.classList.remove('active');
    }
    if (scrollAnimationId) {
      cancelAnimationFrame(scrollAnimationId);
      scrollAnimationId = null;
    }
    showToast("Auto-scroll paused.");
  }
}

function autoScrollStep(timestamp) {
  if (!state.isScrolling) return;

  let elapsed = timestamp - lastScrollTime;
  if (elapsed > 50) {
    elapsed = 50;
  }

  const clampedSpeed = Math.max(1, Math.min(10, state.scrollSpeed));
  const pxPerSec = 2.0 + Math.pow(1.65, clampedSpeed - 1) * 1.5;
  const speedRatio = pxPerSec / 1000.0;
  const scrollDelta = elapsed * speedRatio;

  if (scrollDelta > 0) {
    state.scrollAccumulator += scrollDelta;
    el.songViewport.scrollTop = Math.round(state.scrollAccumulator);
    state.lastSetScrollTop = el.songViewport.scrollTop;
    lastScrollTime = timestamp;

    const maxScrollTop = el.songViewport.scrollHeight - el.songViewport.clientHeight;
    if (el.songViewport.scrollTop >= maxScrollTop - 3) {
      toggleAutoScroll();
      return;
    }
  }

  scrollAnimationId = requestAnimationFrame(autoScrollStep);
}

async function toggleWakeLock() {
  if (!('wakeLock' in navigator)) {
    showToast("Screen Wake Lock not supported on this browser.");
    return;
  }

  if (state.wakeLock) {
    try {
      await state.wakeLock.release();
      state.wakeLock = null;
      el.wakelockIndicator.style.display = 'none';
      showToast("Wake Lock released.");
    } catch (e) {
      console.error(e);
    }
  } else {
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
      el.wakelockIndicator.style.display = 'inline-block';
      showToast("Screen Lock active. Screen will stay on.");

      state.wakeLock.addEventListener('release', () => {
        state.wakeLock = null;
        el.wakelockIndicator.style.display = 'none';
      });
    } catch (e) {
      console.error(e);
      showToast("Failed to lock screen wake.");
    }
  }
}
