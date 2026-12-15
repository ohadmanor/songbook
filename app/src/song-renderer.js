/**
 * song-renderer.js
 * Renders lyrics, chord-lyric pairs, formatting tags, and active song headers.
 */

function formatLyricText(str) {
  if (!str) return '';
  let escaped = escapeHTML(str);

  escaped = escaped
    .replace(/\*\*([\s\S]*?)\*\*/g, '<strong>$1</strong>')
    .replace(/&lt;b&gt;([\s\S]*?)&lt;\/b&gt;/g, '<strong>$1</strong>')
    .replace(/==([\s\S]*?)==/g, '<mark class="song-highlight">$1</mark>')
    .replace(/&lt;mark&gt;([\s\S]*?)&lt;\/mark&gt;/g, '<mark class="song-highlight">$1</mark>')
    .replace(/%%([\s\S]*?)%%/g, '<mark class="song-highlight-green">$1</mark>')
    .replace(/&lt;mark class=&quot;song-highlight-green&quot;&gt;([\s\S]*?)&lt;\/mark&gt;/g, '<mark class="song-highlight-green">$1</mark>');

  return escaped;
}

function formatSegmentText(text, fmtState) {
  let resultHtml = '';

  if (fmtState.bold) resultHtml += '<strong>';
  if (fmtState.highlight) resultHtml += '<mark class="song-highlight">';
  if (fmtState.highlightGreen) resultHtml += '<mark class="song-highlight-green">';

  let i = 0;
  while (i < text.length) {
    if (text.substring(i, i + 2) === '**') {
      fmtState.bold = !fmtState.bold;
      resultHtml += fmtState.bold ? '<strong>' : '</strong>';
      i += 2;
    } else if (text.substring(i, i + 2) === '==') {
      fmtState.highlight = !fmtState.highlight;
      resultHtml += fmtState.highlight ? '<mark class="song-highlight">' : '</mark>';
      i += 2;
    } else if (text.substring(i, i + 2) === '%%') {
      fmtState.highlightGreen = !fmtState.highlightGreen;
      resultHtml += fmtState.highlightGreen ? '<mark class="song-highlight-green">' : '</mark>';
      i += 2;
    } else {
      resultHtml += escapeHTML(text[i]);
      i++;
    }
  }

  if (fmtState.highlightGreen) resultHtml += '</mark>';
  if (fmtState.highlight) resultHtml += '</mark>';
  if (fmtState.bold) resultHtml += '</strong>';

  return resultHtml;
}

function cleanChordNameForDisplay(chordStr) {
  if (!chordStr) return '';

  const cleanSingle = (str) => {
    const trimmed = str.trim();
    if (trimmed.endsWith('o') || trimmed.endsWith('O')) {
      return trimmed.slice(0, -1) + 'dim';
    }
    return trimmed;
  };

  return chordStr.split('/').map(part => {
    const cleanPart = part.trim();
    if (cleanPart.includes('-')) {
      return cleanPart.split('-').map(cleanSingle).join('-');
    }
    return cleanSingle(cleanPart);
  }).join('/');
}

function formatChordLineHtml(html) {
  if (!html) return '';
  return html
    .replace(/\*\*([\s\S]*?)\*\*/g, '<strong>$1</strong>')
    .replace(/==([\s\S]*?)==/g, '<mark class="song-highlight">$1</mark>')
    .replace(/%%([\s\S]*?)%%/g, '<mark class="song-highlight-green">$1</mark>');
}

function updateFontSizeUI() {
  el.fontSizeVal.textContent = `${state.fontSize.toFixed(1)}x`;
  el.songDisplayArea.style.fontSize = `${state.fontSize}rem`;
  localStorage.setItem('fontSize', state.fontSize);
}

function updateTransposeUI() {
  const sign = state.transposeOffset > 0 ? '+' : '';
  el.transposeVal.textContent = `${sign}${state.transposeOffset}`;
  if (state.transposeOffset !== 0) {
    el.transposeVal.style.color = 'var(--accent-color)';
  } else {
    el.transposeVal.style.color = 'var(--text-primary)';
  }
}

function buildChordLineElement(rawLine, className = 'chord-only-line') {
  const chordDiv = document.createElement('div');
  chordDiv.className = className;
  const chords = window.SongParser.extractChords(rawLine);

  if (chords.length === 0) {
    chordDiv.textContent = rawLine;
    return chordDiv;
  }

  let htmlResult = '';
  let lastIdx = 0;

  chords.forEach(chord => {
    const startIdx = chord.index;
    htmlResult += escapeHTML(rawLine.substring(lastIdx, startIdx));

    const prefixMatch = chord.text.match(/^[%=\*]+/);
    const suffixMatch = chord.text.match(/[%=\*]+$/);
    const prefix = prefixMatch ? prefixMatch[0] : '';
    const suffix = suffixMatch ? suffixMatch[0] : '';

    const coreChord = chord.text.replace(/[%=\*]/g, '');
    const transposed = window.Transposer.transposeChord(coreChord, state.transposeOffset, state.preferFlats);
    const cleanDisplay = cleanChordNameForDisplay(transposed);

    htmlResult += `${prefix}<span class="chord" data-chord="${cleanDisplay}">${cleanDisplay}</span>${suffix}`;
    lastIdx = startIdx + chord.text.length;
  });

  htmlResult += escapeHTML(rawLine.substring(lastIdx));
  chordDiv.innerHTML = formatChordLineHtml(htmlResult);
  return chordDiv;
}

function buildSongBodyFromRawText(rawText, options = {}) {
  const transpose = options.transpose || 0;
  const exportTitle = options.exportTitle || null;
  let scoreCount = 0;

  const blocks = window.SongParser.parseSongText(rawText || '');
  const body = document.createElement('div');
  body.className = 'song-body';

  blocks.forEach(block => {
    if (block.type === 'header') {
      const h = document.createElement('div');
      h.className = 'song-section-header';
      h.textContent = block.text;
      body.appendChild(h);
    } else if (block.type === 'musicxml') {
      const xmlDiv = document.createElement('div');
      xmlDiv.className = 'song-musicxml-container';
      body.appendChild(xmlDiv);

      if (!window.pendingMusicXMLRenders) {
        window.pendingMusicXMLRenders = [];
      }
      window.pendingMusicXMLRenders.push({
        container: xmlDiv,
        data: block.data,
        transpose: transpose,
        exportName: exportTitle ? `${exportTitle} - score ${++scoreCount}` : null
      });
    } else if (block.type === 'spacer') {
      const spacer = document.createElement('div');
      spacer.className = 'song-spacer';
      body.appendChild(spacer);
    } else if (block.type === 'paragraph') {
      const p = document.createElement('div');
      p.className = 'song-paragraph';

      block.lines.forEach(line => {
        if (line.type === 'chord-lyric') {
          const lineDiv = document.createElement('div');
          lineDiv.className = 'chord-lyric-pair';

          const chordDiv = buildChordLineElement(line.rawChordLine || '');
          const lyricDiv = document.createElement('div');
          lyricDiv.className = 'lyric-only-line';
          lyricDiv.innerHTML = formatLyricText(line.rawLyricLine || '');

          lineDiv.appendChild(chordDiv);
          lineDiv.appendChild(lyricDiv);
          p.appendChild(lineDiv);
        } else if (line.type === 'chord-only') {
          p.appendChild(buildChordLineElement(line.rawLine || ''));
        } else {
          const lineDiv = document.createElement('div');
          lineDiv.className = 'lyric-only-line';
          lineDiv.innerHTML = formatLyricText(line.text);
          p.appendChild(lineDiv);
        }
      });

      body.appendChild(p);
    }
  });

  return body;
}

function renderActiveSong() {
  if (state.activeTab === 'setlists' && !state.activeSetlistId) {
    showView('setlists-dashboard-view');
    renderSetlistsDashboard();
    return;
  }

  el.songDisplayArea.innerHTML = '';

  if (!state.currentSongId) {
    if (typeof onActiveSongChangedForYouTube === 'function') {
      onActiveSongChangedForYouTube(null);
    }
    el.songDisplayArea.innerHTML = `
      <div class="empty-state">
        <h2>No Song Selected</h2>
        <p>Choose a song from the library or add a new one to begin.</p>
      </div>
    `;
    showView('song-viewport');
    return;
  }

  showView('song-viewport');

  let song = state.songs.find(s => s.id === state.currentSongId);
  if (!song) return;

  const activeSetlist = state.setlists.find(s => s.id === state.activeSetlistId);

  if (activeSetlist && state.activeSetlistSongIndex !== null) {
    const setlistSongItem = activeSetlist.songs[state.activeSetlistSongIndex];
    if (setlistSongItem) {
      song = {
        ...song,
        title: setlistSongItem.title !== undefined ? setlistSongItem.title : song.title,
        artist: setlistSongItem.artist !== undefined ? setlistSongItem.artist : song.artist,
        key: setlistSongItem.key !== undefined ? setlistSongItem.key : song.key,
        bpm: setlistSongItem.bpm !== undefined ? setlistSongItem.bpm : song.bpm,
        isRTL: setlistSongItem.isRTL !== undefined ? setlistSongItem.isRTL : song.isRTL,
        rawText: setlistSongItem.rawText !== undefined ? setlistSongItem.rawText : song.rawText,
        youtubeUrl: setlistSongItem.youtubeUrl !== undefined ? setlistSongItem.youtubeUrl : song.youtubeUrl,
        remarks: setlistSongItem.remarks || ''
      };
    }
  }

  state.metroBpm = song.bpm || 120;
  if (el.metroBpmVal) {
    el.metroBpmVal.textContent = state.metroBpm;
  }
  if (state.metroIntervalId) {
    updateMetronomeTimer();
  }

  const container = document.createElement('div');
  container.className = `song-container ${song.isRTL ? 'rtl' : ''}`;

  const gigNavContainer = document.getElementById('gig-nav-container');
  if (gigNavContainer) {
    gigNavContainer.innerHTML = '';
    if (activeSetlist && state.activeSetlistSongIndex !== null) {
      gigNavContainer.style.display = 'block';
      const navBar = document.createElement('div');
      navBar.className = 'setlist-gig-nav';

      const prevDisabled = state.activeSetlistSongIndex === 0 ? 'disabled' : '';
      const nextDisabled = state.activeSetlistSongIndex === activeSetlist.songs.length - 1 ? 'disabled' : '';

      const inlineControlsHtml = state.isFullscreen ? `
        <div class="gig-nav-inline-controls">
          <span class="control-label" style="font-size: 0.65rem; color: var(--text-primary); opacity: 0.8; font-weight: bold; margin-right: 0.2rem; user-select: none;">Speed</span>
          <button class="control-btn" id="gig-inline-speed-dec-btn" title="Decrease Scroll Speed" style="width: 24px; height: 24px; font-size: 0.85rem;">-</button>
          <span class="control-value" id="gig-inline-speed-val" style="min-width: 18px; font-size: 0.8rem;">${state.scrollSpeed}</span>
          <button class="control-btn" id="gig-inline-speed-inc-btn" title="Increase Scroll Speed" style="width: 24px; height: 24px; font-size: 0.85rem; margin-right: 0.2rem;">+</button>
          <button class="btn autoscroll-btn" id="gig-inline-scroll-toggle" title="Toggle Auto-Scroll" style="padding: 4px 8px; font-size: 0.75rem; border-radius: 4px; margin-right: 0.3rem; height: 26px; flex: none; width: auto;">${state.isScrolling ? 'Pause' : 'Play'}</button>
          <div style="width: 1px; height: 16px; background-color: var(--border-color); margin-right: 0.3rem;"></div>
          <button class="btn" id="gig-inline-restore-btn" title="Exit Fullscreen" style="border: none; padding: 0; background: transparent; cursor: pointer; display: flex; align-items: center; justify-content: center; width: 24px; height: 24px; color: var(--text-primary);">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
              <path d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/>
            </svg>
          </button>
        </div>
      ` : '';

      navBar.innerHTML = `
        <button class="btn gig-nav-btn" id="gig-prev-btn" ${prevDisabled}>← Prev</button>
        <div class="gig-nav-info">
          <span class="gig-setlist-name">${escapeHTML(activeSetlist.name)}</span>
          <span class="gig-song-counter">Song ${state.activeSetlistSongIndex + 1} of ${activeSetlist.songs.length}</span>
        </div>
        ${inlineControlsHtml}
        <button class="btn gig-nav-btn" id="gig-next-btn" ${nextDisabled}>Next →</button>
      `;

      gigNavContainer.appendChild(navBar);

      if (state.isFullscreen && el.fullscreenControls) {
        el.fullscreenControls.style.display = 'none';
      }

      const inlineSpeedDecBtn = navBar.querySelector('#gig-inline-speed-dec-btn');
      const inlineSpeedIncBtn = navBar.querySelector('#gig-inline-speed-inc-btn');
      const inlineScrollToggle = navBar.querySelector('#gig-inline-scroll-toggle');
      const inlineRestoreBtn = navBar.querySelector('#gig-inline-restore-btn');

      if (inlineSpeedDecBtn) {
        inlineSpeedDecBtn.addEventListener('click', () => changeScrollSpeed(-1));
      }
      if (inlineSpeedIncBtn) {
        inlineSpeedIncBtn.addEventListener('click', () => changeScrollSpeed(1));
      }
      if (inlineScrollToggle) {
        inlineScrollToggle.addEventListener('click', () => {
          toggleAutoScroll();
          inlineScrollToggle.textContent = state.isScrolling ? 'Pause' : 'Play';
          inlineScrollToggle.classList.toggle('active', state.isScrolling);
        });
      }
      if (inlineRestoreBtn) {
        inlineRestoreBtn.addEventListener('click', () => {
          toggleFullscreen(false);
          renderActiveSong();
        });
      }

      navBar.querySelector('#gig-prev-btn').addEventListener('click', () => {
        if (state.activeSetlistSongIndex > 0) {
          navigateToSetlistSong(state.activeSetlistSongIndex - 1);
        }
      });

      navBar.querySelector('#gig-next-btn').addEventListener('click', () => {
        if (state.activeSetlistSongIndex < activeSetlist.songs.length - 1) {
          navigateToSetlistSong(state.activeSetlistSongIndex + 1);
        }
      });
    } else {
      gigNavContainer.style.display = 'none';
      if (state.isFullscreen && el.fullscreenControls) {
        el.fullscreenControls.style.display = 'flex';
      }
    }
  }

  const hasYouTube = typeof parseYouTubeUrl === 'function' && !!parseYouTubeUrl(song.youtubeUrl);
  const canEditSong = (state.currentUser && !state.currentUser.isAnonymous);

  const headerHtml = `
    <div class="song-header">
      <div class="song-header-top" style="display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 0.6rem 1rem;">
        <div class="song-header-titles" style="min-width: 0; flex: 1 1 220px;">
          <h1 id="song-title-heading">${escapeHTML(song.title)}</h1>
          <div class="artist">${escapeHTML(song.artist)}</div>
        </div>
        <div class="song-header-actions" style="display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap;">
          ${song.key ? `<button class="btn" style="flex: none; font-size: 0.8rem; padding: 4px 10px; font-weight: bold; background: var(--bg-secondary);">Orig: ${song.key}</button>` : ''}
          ${hasYouTube ? `
          <button class="btn youtube-header-btn ${state.youtubeDockOpen ? 'active' : ''}" id="song-youtube-toggle-btn" title="Play Along with YouTube">
            <span class="youtube-header-dot"></span>
            <span>Play Along</span>
          </button>
          ` : (canEditSong ? `
          <button class="btn youtube-header-add-btn" id="song-add-youtube-btn" title="Add YouTube Play-Along Link">
            + YouTube
          </button>
          ` : '')}
          <button class="btn" id="song-add-to-setlist-btn" title="Add Song to Setlist" style="flex: none; font-size: 0.8rem; padding: 4px 10px; display: inline-flex; align-items: center; gap: 0.25rem;">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" style="display: block;">
              <path d="M14 10H3v2h11v-2zm0-4H3v2h11V6zm4 8v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zM3 16h7v-2H3v2z"/>
            </svg>
            <span>Setlist</span>
          </button>
          ${canEditSong ? `
          <button class="btn" id="edit-active-btn" style="flex: none; font-size: 0.8rem; padding: 4px 10px;">Edit</button>
          ` : ''}
        </div>
      </div>
      ${song.remarks ? `
        <div class="song-remarks-box" style="margin-top: 1rem; padding: 0.6rem 1rem; background-color: var(--accent-light); border-left: 4px solid var(--accent-color); border-radius: 4px; font-size: 0.9rem; font-style: italic; color: var(--text-primary); text-align: left;">
          <strong>Note:</strong> ${escapeHTML(song.remarks)}
        </div>
      ` : ''}
    </div>
  `;
  const headerDiv = document.createElement('div');
  headerDiv.innerHTML = headerHtml;
  container.appendChild(headerDiv);

  const body = buildSongBodyFromRawText(song.rawText, {
    isRTL: song.isRTL,
    transpose: state.transposeOffset,
    exportTitle: song.title
  });

  container.appendChild(body);
  el.songDisplayArea.appendChild(container);
  renderPendingMusicXMLs();

  const addToSetlistBtn = document.getElementById('song-add-to-setlist-btn');
  if (addToSetlistBtn && typeof openAddToSetlistModal === 'function') {
    addToSetlistBtn.addEventListener('click', () => {
      openAddToSetlistModal(song.id, { transposeOffset: state.transposeOffset });
    });
  }

  const editBtn = document.getElementById('edit-active-btn');
  if (editBtn) {
    editBtn.addEventListener('click', () => {
      openSongModal(song);
    });
  }

  const ytToggleBtn = document.getElementById('song-youtube-toggle-btn');
  if (ytToggleBtn && typeof openYouTubeDock === 'function') {
    ytToggleBtn.addEventListener('click', () => {
      if (state.youtubeDockOpen) {
        closeYouTubeDock();
      } else {
        openYouTubeDock(song, true);
      }
    });
  }

  const ytAddBtn = document.getElementById('song-add-youtube-btn');
  if (ytAddBtn) {
    ytAddBtn.addEventListener('click', () => {
      openSongModal(song);
      if (el.formYoutubeUrl) {
        setTimeout(() => el.formYoutubeUrl.focus(), 50);
      }
    });
  }

  if (typeof onActiveSongChangedForYouTube === 'function') {
    onActiveSongChangedForYouTube(song);
  }
}
