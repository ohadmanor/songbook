/**
 * main.js
 * Application bootstrap, song list rendering, HTML export, and UI event bindings.
 */

async function init() {
  loadSettings();

  try {
    db = await initDB();
  } catch (error) {
    console.error("Local IndexedDB failed:", error);
    db = null;
  }

  let defaultSongs = window.defaultSongs || [];
  let deletedSongIds = [];
  try {
    deletedSongIds = JSON.parse(localStorage.getItem('deletedSongIds') || '[]');
  } catch (e) {}
  defaultSongs = defaultSongs.filter(s => !deletedSongIds.includes(s.id));
  state.songs = [...defaultSongs];

  if (db) {
    try {
      const localSongs = await dbGetAllSongs(db);
      if (localSongs && localSongs.length > 0) {
        const merged = new Map();
        state.songs.forEach(s => merged.set(s.id, s));
        localSongs.forEach(s => merged.set(s.id, s));
        state.songs = Array.from(merged.values());
      }
    } catch (error) {
      console.error("Error loading local IndexedDB songs:", error);
    }
  }

  state.filteredSongs = [...state.songs];
  sortSongs();
  if (state.songs.length > 0) {
    const lastViewedId = localStorage.getItem('lastViewedSongId');
    const exists = state.songs.some(s => s.id === lastViewedId);
    state.currentSongId = exists ? lastViewedId : state.songs[0].id;
  }

  bindEvents(db);
  renderSidebar();
  renderSongList();
  renderActiveSong();

  initAuthAndSync();

  const handleResponsiveLayout = () => {
    const mobileQuery = window.matchMedia('(max-width: 768px)');
    const toolbarActions = el.toolbarActions;
    const toolbar = document.querySelector('.toolbar');

    if (!toolbarActions || !toolbar) return;

    const moveLayout = (isMobile) => {
      if (isMobile) {
        if (toolbarActions.parentElement !== document.body) {
          document.body.appendChild(toolbarActions);
        }
      } else {
        if (toolbarActions.parentElement !== toolbar) {
          toolbar.appendChild(toolbarActions);
        }
      }
    };

    mobileQuery.addEventListener('change', (e) => moveLayout(e.matches));
    moveLayout(mobileQuery.matches);
  };
  handleResponsiveLayout();
}

const SONG_SORT_ORDERS = ['name-en-he', 'name-he-en', 'date', 'user'];

function isHebrewTitle(song) {
  const title = String((song && song.title) || '').trim();
  const match = title.match(/[A-Za-z\u0590-\u05FF]/);
  if (match) {
    return /[\u0590-\u05FF]/.test(match[0]);
  }
  return Boolean(song && song.isRTL);
}

function normalizeTimestamp(value) {
  if (value == null || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'object' && typeof value.toMillis === 'function') {
    const ms = value.toMillis();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof value === 'object' && typeof value.seconds === 'number') {
    return value.seconds * 1000;
  }
  if (typeof value === 'string') {
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) return num;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function getSongTimestamp(song) {
  if (!song) return 0;
  const updated = normalizeTimestamp(song.updatedAt);
  if (updated > 0) return updated;
  const created = normalizeTimestamp(song.createdAt);
  if (created > 0) return created;
  if (typeof song.id === 'string') {
    const match = song.id.match(/^custom_(\d{10,13})(?:$|_)/);
    if (match) {
      const ts = Number(match[1]);
      if (Number.isFinite(ts) && ts > 0) {
        return match[1].length === 10 ? ts * 1000 : ts;
      }
    }
  }
  return 0;
}

function getSongUserLabel(song) {
  if (!song) return '';
  const ownerId = song.ownerId;
  if (ownerId && state.currentUser && !state.currentUser.isAnonymous && state.currentUser.uid === ownerId) {
    const selfName = (state.currentUser.displayName || state.currentUser.email || '').trim();
    if (selfName) return selfName;
  }
  if (ownerId && Array.isArray(state.knownUsers)) {
    const user = state.knownUsers.find(u => u && u.uid === ownerId);
    if (user) {
      const knownName = (user.displayName || user.email || '').trim();
      if (knownName) return knownName;
    }
  }
  if (song.ownerName && String(song.ownerName).trim()) {
    return String(song.ownerName).trim();
  }
  if (ownerId && String(ownerId).trim()) {
    return String(ownerId).trim();
  }
  return '';
}

function compareTitlesByLanguage(a, b, hebrewFirst) {
  const aHe = isHebrewTitle(a);
  const bHe = isHebrewTitle(b);
  if (aHe !== bHe) {
    return hebrewFirst ? (aHe ? -1 : 1) : (aHe ? 1 : -1);
  }
  const locale = aHe ? 'he' : 'en';
  return String(a.title || '').localeCompare(String(b.title || ''), locale, { sensitivity: 'base' });
}

function formatSongSortDate(timestamp) {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  } catch (e) {
    return d.toISOString().slice(0, 10);
  }
}

function sortSongs() {
  const sortOrder = SONG_SORT_ORDERS.includes(state.songSortOrder) ? state.songSortOrder : 'name-en-he';
  const sortFn = (a, b) => {
    if (sortOrder === 'name-he-en') {
      return compareTitlesByLanguage(a, b, true);
    }
    if (sortOrder === 'date') {
      const aTs = getSongTimestamp(a);
      const bTs = getSongTimestamp(b);
      if (aTs !== bTs) return bTs - aTs;
      return compareTitlesByLanguage(a, b, false);
    }
    if (sortOrder === 'user') {
      const aUser = getSongUserLabel(a);
      const bUser = getSongUserLabel(b);
      if (aUser && !bUser) return -1;
      if (!aUser && bUser) return 1;
      if (aUser && bUser) {
        const cmp = aUser.localeCompare(bUser, undefined, { sensitivity: 'base' });
        if (cmp !== 0) return cmp;
      }
      return compareTitlesByLanguage(a, b, false);
    }
    return compareTitlesByLanguage(a, b, false);
  };
  state.songs.sort(sortFn);
  state.filteredSongs.sort(sortFn);
}

function updateSongSortUI() {
  if (!el.songSortPopup) return;
  const options = el.songSortPopup.querySelectorAll('.song-sort-option');
  let activeLabel = '';
  options.forEach(opt => {
    const isActive = opt.getAttribute('data-sort') === state.songSortOrder;
    opt.classList.toggle('active', isActive);
    opt.setAttribute('aria-checked', isActive ? 'true' : 'false');
    if (isActive) {
      const labelEl = opt.querySelector('span');
      activeLabel = labelEl ? labelEl.textContent : '';
    }
  });
  if (el.songSortBtn) {
    el.songSortBtn.title = activeLabel ? `Sort songs: ${activeLabel}` : 'Sort songs';
  }
}

function setSongSortPopupOpen(isOpen) {
  if (!el.songSortPopup || !el.songSortBtn) return;
  el.songSortPopup.classList.toggle('active', isOpen);
  el.songSortBtn.classList.toggle('open', isOpen);
  el.songSortBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
}

function loadSettings() {
  // Theme
  const savedTheme = localStorage.getItem('theme') || 'light';
  state.theme = savedTheme;
  el.themeSelect.value = savedTheme;
  document.documentElement.setAttribute('data-theme', savedTheme);

  // Font Size
  const savedFontSize = parseFloat(localStorage.getItem('fontSize')) || 1.0;
  state.fontSize = savedFontSize;
  updateFontSizeUI();

  // Flat/Sharp preference
  const savedPreferFlats = localStorage.getItem('preferFlats') === 'true';
  state.preferFlats = savedPreferFlats;
  if (el.enharmonicToggleBtn) el.enharmonicToggleBtn.textContent = savedPreferFlats ? 'b' : '#';

  // Instrument selection
  const savedInstrument = localStorage.getItem('instrument') || 'guitar';
  state.instrument = savedInstrument;
  if (el.instrumentSelect) {
    el.instrumentSelect.value = savedInstrument;
  }

  // Song list sort order
  const savedSortOrder = localStorage.getItem('songSortOrder');
  state.songSortOrder = SONG_SORT_ORDERS.includes(savedSortOrder) ? savedSortOrder : 'name-en-he';
  updateSongSortUI();
}


function bindEvents(db) {
  // Synchronized Search Handler
  const performSearch = (query, sourceInput) => {
    const cleanQuery = query.toLowerCase().trim();

    // Sync query values across both inputs
    if (sourceInput === el.searchInput && el.toolbarSearchInput) {
      el.toolbarSearchInput.value = query;
    } else if (sourceInput === el.toolbarSearchInput && el.searchInput) {
      el.searchInput.value = query;
    }

    if (cleanQuery.length < 3) {
      state.filteredSongs = [...state.songs];
      if (el.toolbarSearchDropdown) {
        el.toolbarSearchDropdown.innerHTML = '';
        el.toolbarSearchDropdown.style.display = 'none';
      }
    } else {
      // Every field is coerced: a song restored from a hand-made backup or a
      // JSON import can be missing artist/key entirely, and one undefined field
      // used to throw here and take the whole search box down with it.
      state.filteredSongs = state.songs.filter(song =>
        String(song.title || '').toLowerCase().includes(cleanQuery) ||
        String(song.artist || '').toLowerCase().includes(cleanQuery) ||
        String(song.key || '').toLowerCase().includes(cleanQuery)
      );

      // Update floating dropdown for toolbar search
      if (el.toolbarSearchDropdown) {
        el.toolbarSearchDropdown.innerHTML = '';
        if (state.filteredSongs.length === 0) {
          el.toolbarSearchDropdown.innerHTML = '<div style="padding: 0.8rem; text-align: center; color: var(--text-secondary); font-size: 0.8rem;">No results found.</div>';
        } else {
          state.filteredSongs.forEach(song => {
            const dropdownItem = document.createElement('div');
            dropdownItem.className = 'search-dropdown-item';

            // Clean display values
            const cleanTitle = escapeHTML(song.title);
            const cleanArtist = escapeHTML(song.artist);

            dropdownItem.innerHTML = `
              <div class="title">${cleanTitle}</div>
              <div class="artist">${cleanArtist}</div>
            `;

            dropdownItem.addEventListener('click', () => {
              // Open selected song
              state.currentSongId = song.id;
              localStorage.setItem('lastViewedSongId', song.id);

              // Reset transposition and scroll state
              state.transposeOffset = 0;
              el.transposeVal.textContent = '0';
              if (state.isScrolling) toggleAutoScroll();

              renderSongList();
              renderActiveSong();

              // Reset search queries and hide dropdown
              el.toolbarSearchInput.value = '';
              if (el.searchInput) el.searchInput.value = '';
              el.toolbarSearchDropdown.innerHTML = '';
              el.toolbarSearchDropdown.style.display = 'none';
              state.filteredSongs = [...state.songs];
              renderSongList();

              // Close settings bottom sheet if open
              if (el.toolbarActions) {
                el.toolbarActions.classList.remove('active');
                el.bottomSheetBackdrop.classList.remove('active');
              }
            });
            el.toolbarSearchDropdown.appendChild(dropdownItem);
          });
        }
        const rect = el.toolbarSearchInput.getBoundingClientRect();
        const dropWidth = Math.max(rect.width, 240);
        const leftPos = Math.max(8, Math.min(rect.left, window.innerWidth - dropWidth - 8));
        el.toolbarSearchDropdown.style.top = `${rect.bottom + 4}px`;
        el.toolbarSearchDropdown.style.left = `${leftPos}px`;
        el.toolbarSearchDropdown.style.width = `${dropWidth}px`;
        el.toolbarSearchDropdown.style.display = 'block';
      }
    }
    renderSongList();
  };

  if (el.searchInput) {
    el.searchInput.addEventListener('input', (e) => {
      performSearch(e.target.value, el.searchInput);
    });
  }
  if (el.songSortBtn && el.songSortPopup) {
    el.songSortBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !el.songSortPopup.classList.contains('active');
      setSongSortPopupOpen(willOpen);
    });

    el.songSortPopup.addEventListener('click', (e) => {
      const option = e.target.closest('.song-sort-option');
      if (!option) return;
      const value = option.getAttribute('data-sort');
      const nextOrder = SONG_SORT_ORDERS.includes(value) ? value : 'name-en-he';
      state.songSortOrder = nextOrder;
      localStorage.setItem('songSortOrder', nextOrder);
      updateSongSortUI();
      setSongSortPopupOpen(false);
      sortSongs();
      renderSongList();
    });
  }
  if (el.toolbarSearchInput) {
    el.toolbarSearchInput.addEventListener('input', (e) => {
      performSearch(e.target.value, el.toolbarSearchInput);
    });
    el.toolbarSearchInput.addEventListener('focus', () => {
      const query = el.toolbarSearchInput.value.toLowerCase().trim();
      if (query.length >= 3) {
        performSearch(el.toolbarSearchInput.value, el.toolbarSearchInput);
      }
    });
  }

  // Close search dropdowns and sort popup when clicking outside
  document.addEventListener('click', (e) => {
    if (el.toolbarSearchDropdown && !e.target.closest('.search-wrapper')) {
      el.toolbarSearchDropdown.style.display = 'none';
    }
    if (el.setlistAddSongDropdown && !e.target.closest('#setlist-add-song-search') && !e.target.closest('#setlist-add-song-dropdown')) {
      el.setlistAddSongDropdown.style.display = 'none';
    }
    if (el.songSortPopup && el.songSortPopup.classList.contains('active') && !e.target.closest('.song-sort-wrapper')) {
      setSongSortPopupOpen(false);
    }
  });

  // Theme selection
  el.themeSelect.addEventListener('change', (e) => {
    const theme = e.target.value;
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
  });

  // Instrument selection
  if (el.instrumentSelect) {
    el.instrumentSelect.addEventListener('change', (e) => {
      const instrument = e.target.value;
      state.instrument = instrument;
      localStorage.setItem('instrument', instrument);

      // If there is an active tooltip, update its content immediately
      if (state.activeTooltipChord) {
        const svgHtml = window.ChordDB.renderChordDiagram(state.activeTooltipChord, state.instrument);
        el.chordTooltip.innerHTML = svgHtml;

        // Reposition tooltip since dimensions change between guitar (130px) and piano (230px)
        const targetEl = state.pinnedChordElement || state.hoveredChordElement;
        if (targetEl) {
          positionTooltip(targetEl);
        }
      }
    });
  }

  // Font Controls
  el.fontDecBtn.addEventListener('click', () => {
    if (state.fontSize > 0.4) {
      state.fontSize = parseFloat((state.fontSize - 0.1).toFixed(1));
      updateFontSizeUI();
    }
  });
  el.fontIncBtn.addEventListener('click', () => {
    if (state.fontSize < 2.0) {
      state.fontSize = parseFloat((state.fontSize + 0.1).toFixed(1));
      updateFontSizeUI();
    }
  });

  // Transpose Controls
  el.transposeDecBtn.addEventListener('click', () => {
    if (state.transposeOffset > -11) {
      state.transposeOffset--;
      updateTransposeUI();
      renderActiveSong();
      if (typeof saveSetlistTransposeOffset === 'function') saveSetlistTransposeOffset();
    }
  });
  el.transposeIncBtn.addEventListener('click', () => {
    if (state.transposeOffset < 11) {
      state.transposeOffset++;
      updateTransposeUI();
      renderActiveSong();
      if (typeof saveSetlistTransposeOffset === 'function') saveSetlistTransposeOffset();
    }
  });
  if (el.enharmonicToggleBtn) {
    el.enharmonicToggleBtn.addEventListener('click', () => {
      state.preferFlats = !state.preferFlats;
      el.enharmonicToggleBtn.textContent = state.preferFlats ? 'b' : '#';
      localStorage.setItem('preferFlats', state.preferFlats);
      renderActiveSong();
    });
  }

  // Auto Scroll Speed Controls
  if (el.scrollSpeedDecBtn) {
    el.scrollSpeedDecBtn.addEventListener('click', () => changeScrollSpeed(-1));
  }
  if (el.scrollSpeedIncBtn) {
    el.scrollSpeedIncBtn.addEventListener('click', () => changeScrollSpeed(1));
  }
  if (el.fullscreenScrollSpeedDecBtn) {
    el.fullscreenScrollSpeedDecBtn.addEventListener('click', () => changeScrollSpeed(-1));
  }
  if (el.fullscreenScrollSpeedIncBtn) {
    el.fullscreenScrollSpeedIncBtn.addEventListener('click', () => changeScrollSpeed(1));
  }

  // Auto Scroll Toggle
  el.scrollToggleBtn.addEventListener('click', () => {
    toggleAutoScroll();
  });

  if (el.fullscreenScrollToggleBtn) {
    el.fullscreenScrollToggleBtn.addEventListener('click', () => {
      toggleAutoScroll();
    });
  }

  // Synchronize scroll accumulator on manual user scroll to prevent scroll fighting
  el.songViewport.addEventListener('scroll', () => {
    if (state.isScrolling) {
      const currentScroll = el.songViewport.scrollTop;
      const diff = Math.abs(currentScroll - state.lastSetScrollTop);
      if (diff > 2) {
        state.scrollAccumulator = currentScroll;
      }
      state.lastSetScrollTop = currentScroll;
    }
  });

  // Wake Lock Button
  el.wakeLockBtn.addEventListener('click', () => {
    toggleWakeLock();
  });

  // Mobile Nav Buttons
  el.showSidebarBtn.addEventListener('click', () => el.sidebar.classList.add('active'));
  el.hideSidebarBtn.addEventListener('click', () => el.sidebar.classList.remove('active'));

  // Mobile Settings Drawer Event Listeners
  if (el.mobileSettingsBtn) {
    el.mobileSettingsBtn.addEventListener('click', () => {
      el.toolbarActions.classList.add('active');
      el.bottomSheetBackdrop.classList.add('active');
    });
  }
  if (el.closeSettingsBtn) {
    el.closeSettingsBtn.addEventListener('click', () => {
      el.toolbarActions.classList.remove('active');
      el.bottomSheetBackdrop.classList.remove('active');
    });
  }
  if (el.bottomSheetBackdrop) {
    el.bottomSheetBackdrop.addEventListener('click', () => {
      el.toolbarActions.classList.remove('active');
      el.bottomSheetBackdrop.classList.remove('active');
    });
  }

  // Maximize / Fullscreen toggle
  if (el.maximizeBtn) {
    el.maximizeBtn.addEventListener('click', () => {
      toggleFullscreen(true);
    });
  }
  if (el.restoreBtn) {
    el.restoreBtn.addEventListener('click', () => {
      toggleFullscreen(false);
    });
  }

  // Escape key to close sort popup or exit fullscreen
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (el.songSortPopup && el.songSortPopup.classList.contains('active')) {
        setSongSortPopupOpen(false);
        return;
      }
      if (state.isFullscreen) {
        toggleFullscreen(false);
      }
    }
  });

  // Modals opening/closing
  el.newSongBtn.addEventListener('click', () => openSongModal());
  if (el.closeModalBtn) el.closeModalBtn.addEventListener('click', () => closeSongModal());
  el.cancelModalBtn.addEventListener('click', () => closeSongModal());
  if (el.editorBackBtn) el.editorBackBtn.addEventListener('click', () => closeSongModal());

  const editorThemeToggleBtn = document.getElementById('editor-theme-toggle-btn');
  if (editorThemeToggleBtn) {
    editorThemeToggleBtn.addEventListener('click', () => {
      const currentTheme = document.documentElement.getAttribute('data-theme') || 'light';
      const newTheme = (currentTheme === 'light') ? 'dark' : 'light';
      state.theme = newTheme;
      document.documentElement.setAttribute('data-theme', newTheme);
      localStorage.setItem('theme', newTheme);
      if (el.themeSelect) el.themeSelect.value = newTheme;
      editorThemeToggleBtn.textContent = newTheme === 'light' ? 'light_mode' : 'dark_mode';
    });
  }

  const editorFullscreenToggleBtn = document.getElementById('editor-fullscreen-toggle-btn');
  if (editorFullscreenToggleBtn) {
    editorFullscreenToggleBtn.addEventListener('click', () => {
      toggleFullscreen(!state.isFullscreen);
    });
  }

  // Editor Preview and Formatting Event Bindings
  if (el.editorPreviewToggleBtn && el.editorPreviewDisplay && el.formText) {
    el.editorPreviewToggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const isPreview = el.editorPreviewDisplay.style.display !== 'none';
      if (isPreview) {
        // Switch back to edit mode
        el.editorPreviewDisplay.style.display = 'none';
        el.formText.style.display = 'block';
        const span = el.editorPreviewToggleBtn.querySelector('span');
        if (span) span.textContent = 'visibility';
        el.editorPreviewToggleBtn.title = 'Preview Mode';
      } else {
        // Switch to preview mode
        renderEditorPreview();
        const span = el.editorPreviewToggleBtn.querySelector('span');
        if (span) span.textContent = 'edit';
        el.editorPreviewToggleBtn.title = 'Edit Mode';
      }
    });
  }

  // Dashboard shortcuts
  if (el.dashboardNewSetlistBtn) {
    el.dashboardNewSetlistBtn.addEventListener('click', () => {
      if (el.newSetlistBtn) el.newSetlistBtn.click();
    });
  }
  if (el.dashboardImportSetlistBtn) {
    el.dashboardImportSetlistBtn.addEventListener('click', () => {
      if (el.mainImportSetlistBtn) el.mainImportSetlistBtn.click();
    });
  }
  if (el.formRtl) {
    el.formRtl.addEventListener('change', () => {
      updateFormTextDirection();
    });
  }
  if (el.formYoutubeUrl) {
    el.formYoutubeUrl.addEventListener('input', () => {
      updateYoutubeUrlValidationUI();
    });
  }
  if (typeof initYouTubeDockListeners === 'function') {
    initYouTubeDockListeners();
  }

  // Editor formatting toolbar selection wrapping helper
  const wrapTextSelection = (tag) => {
    const textarea = el.formText;
    if (!textarea) return;

    let start = textarea.selectionStart;
    let end = textarea.selectionEnd;
    let fullText = textarea.value;

    // 1. Expand selection if immediately bounded by known tags
    let expanded = true;
    while(expanded) {
      expanded = false;
      const tLen = 2;
      
      const before = start >= tLen ? fullText.substring(start - tLen, start) : '';
      const after = end <= fullText.length - tLen ? fullText.substring(end, end + tLen) : '';
      
      for (const t of ['**', '==', '%%']) {
        if (before === t && after === t) {
          start -= tLen;
          end += tLen;
          expanded = true;
          break;
        }
      }
    }

    let selectedText = fullText.substring(start, end);

    // 2. Check if we are toggling OFF the exact requested tag
    const strippedSelected = selectedText.trim();
    const isTogglingOff = strippedSelected.startsWith(tag) && strippedSelected.endsWith(tag) && strippedSelected.length >= tag.length * 2;

    // 3. Clean all formatting tags from the text to prevent nesting
    const cleanText = selectedText.replace(/\*\*|==|%%/g, '');

    // 4. Extract spaces from the cleaned text so we put tags INSIDE the spaces
    const leadingSpacesMatch = cleanText.match(/^\s*/);
    const trailingSpacesMatch = cleanText.match(/\s*$/);
    const leadingSpaces = leadingSpacesMatch ? leadingSpacesMatch[0] : '';
    const trailingSpaces = trailingSpacesMatch ? trailingSpacesMatch[0] : '';
    
    let coreText = cleanText.substring(leadingSpaces.length, cleanText.length - trailingSpaces.length);

    let replacementCore = coreText;
    if (!isTogglingOff) {
      if (coreText.length > 0) {
        replacementCore = tag + coreText + tag;
      } else {
        replacementCore = tag + tag;
      }
    }

    const replacement = leadingSpaces + replacementCore + trailingSpaces;

    textarea.focus();
    textarea.setRangeText(replacement, start, end, 'select');
  };

  if (el.editorBoldBtn) {
    el.editorBoldBtn.addEventListener('click', (e) => {
      e.preventDefault();
      wrapTextSelection('**');
    });
  }

  if (el.editorHighlightBtn) {
    el.editorHighlightBtn.addEventListener('click', (e) => {
      e.preventDefault();
      wrapTextSelection('==');
    });
  }

  if (el.editorHighlightGreenBtn) {
    el.editorHighlightGreenBtn.addEventListener('click', (e) => {
      e.preventDefault();
      wrapTextSelection('%%');
    });
  }



  // Click on import button triggers file selection
  if (el.editorImportXmlBtn && el.editorXmlInput) {
    el.editorImportXmlBtn.addEventListener('click', (e) => {
      e.preventDefault();
      el.editorXmlInput.click();
    });

    // Handle selected file
    el.editorXmlInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (evt) => {
        let dataUrl = evt.target.result;
        if (file.name.toLowerCase().endsWith('.mxl')) {
            dataUrl = dataUrl.replace(/^data:[^;]*;/, 'data:application/mxl;');
        }
        insertMusicXMLToken({ name: file.name, data: dataUrl });
        el.editorXmlInput.value = '';
      };
      reader.onerror = () => {
        showToast("Failed to read MusicXML file.");
        el.editorXmlInput.value = '';
      };
      reader.readAsDataURL(file);
    });
  }

  // Persist a song record to Firestore (signed-in) or IndexedDB + local dev server.
  const persistSong = async (song) => {
    const now = Date.now();
    song.createdAt = song.createdAt || now;
    song.updatedAt = now;

    if (state.currentUser && !state.currentUser.isAnonymous && typeof dbFirestore !== 'undefined' && dbFirestore) {
      const selfName = (state.currentUser.displayName || state.currentUser.email || '').trim();
      song.ownerId = song.ownerId || state.currentUser.uid;
      if (song.ownerId === state.currentUser.uid && selfName) {
        song.ownerName = selfName;
      } else if (!song.ownerName && selfName) {
        song.ownerName = selfName;
      }
      try {
        await dbFirestore.collection('songs').doc(song.id).set(song);
        return { ok: true, mode: 'cloud' };
      } catch (err) {
        console.error(err);
        return { ok: false, reason: 'cloud-error' };
      }
    }

    const isLocalOrDev = location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.protocol === 'file:' || location.hostname === 'appassets.androidplatform.net';
    if (!isLocalOrDev) {
      return { ok: false, reason: 'guest' };
    }

    let deletedSongIds = [];
    try {
      deletedSongIds = JSON.parse(localStorage.getItem('deletedSongIds') || '[]');
    } catch (e) {}
    if (deletedSongIds.includes(song.id)) {
      deletedSongIds = deletedSongIds.filter(x => x !== song.id);
      localStorage.setItem('deletedSongIds', JSON.stringify(deletedSongIds));
    }

    if (db) {
      try {
        await dbPutSong(db, song);
      } catch (e) {
        console.error("Failed to save to IndexedDB:", e);
      }
    }

    let diskSynced = true;
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
      try {
        const response = await fetch('/api/save-song', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(song)
        });
        if (!response.ok) throw new Error("Server save failed");
      } catch (err) {
        console.error("Local sync save failed:", err);
        diskSynced = false;
      }
    }

    const idx = state.songs.findIndex(s => s.id === song.id);
    if (idx !== -1) {
      state.songs[idx] = song;
    } else {
      state.songs.push(song);
    }
    state.filteredSongs = [...state.songs];
    sortSongs();

    return { ok: true, mode: 'local', diskSynced };
  };

  // Save Song Button
  el.saveSongBtn.addEventListener('click', async () => {
    const title = el.formTitle.value.trim();
    const artist = el.formArtist.value.trim() || 'Unknown Artist';
    const key = el.formKey.value.trim();
    const bpmRaw = el.formBpm ? el.formBpm.value.trim() : '';
    const isRTL = el.formRtl.checked;
    const youtubeUrl = el.formYoutubeUrl ? el.formYoutubeUrl.value.trim() : '';
    const rawText = getRawTextFromEditor();

    if (!title || !rawText.trim()) {
      showToast("Title and lyrics content are required.");
      return;
    }

    let bpm = null;
    if (bpmRaw !== '') {
      const parsedBpm = Number(bpmRaw);
      if (!Number.isInteger(parsedBpm) || parsedBpm < 40 || parsedBpm > 250) {
        showToast("Please enter a whole-number BPM between 40 and 250, or leave it empty.");
        if (el.formBpm) el.formBpm.focus();
        return;
      }
      bpm = parsedBpm;
    }

    if (youtubeUrl && typeof parseYouTubeUrl === 'function' && !parseYouTubeUrl(youtubeUrl)) {
      showToast("Please enter a valid YouTube URL or leave it empty.");
      if (el.formYoutubeUrl) el.formYoutubeUrl.focus();
      return;
    }

    const isSetlistEdit = !!(state.activeSetlistId && state.activeSetlistSongIndex !== null);
    if (isSetlistEdit) {
      const setlist = state.setlists.find(s => s.id === state.activeSetlistId);
      if (setlist && setlist.songs[state.activeSetlistSongIndex]) {
        const item = setlist.songs[state.activeSetlistSongIndex];
        const remarks = el.formRemarks ? el.formRemarks.value.trim() : '';

        // Save overrides in the setlist song item
        item.title = title;
        item.artist = artist;
        item.key = key;
        if (bpm !== null) {
          item.bpm = bpm;
        } else {
          delete item.bpm;
        }
        item.isRTL = isRTL;
        item.youtubeUrl = youtubeUrl;
        item.rawText = rawText;
        item.remarks = remarks;

        try {
          await dbPutSetlist(db, setlist);
          showToast("Setlist song updated.");
          closeSongModal();
          renderSetlistEditor();
          renderActiveSong();
        } catch (e) {
          console.error(e);
          showToast("Failed to save setlist song.");
        }
      }
      return;
    }

    const id = el.editSongId.value || 'custom_' + Date.now();
    const originalSong = state.songs.find(s => s.id === id);
    const filename = originalSong ? originalSong.filename : null;

    // Spread the existing record first so fields the editor does not surface
    // survive the save. `bpm` is the one that bites: the metronome writes it
    // onto the song, and rebuilding the object from the six form fields dropped
    // it every time the song was edited.
    const song = { ...(originalSong || {}), id, title, artist, key, isRTL, youtubeUrl, rawText };
    if (bpm !== null) {
      song.bpm = bpm;
    } else {
      delete song.bpm;
    }
    if (filename) song.filename = filename;

    if (state.currentUser && !state.currentUser.isAnonymous && typeof dbFirestore !== 'undefined' && dbFirestore) {
      song.ownerId = originalSong ? (originalSong.ownerId || state.currentUser.uid) : state.currentUser.uid;
    }

    const result = await persistSong(song);
    if (!result.ok) {
      if (result.reason === 'cloud-error') {
        showToast("Failed to save to cloud.");
      } else {
        showToast("Guests cannot save songs.");
      }
      return;
    }

    if (result.mode === 'cloud') {
      showToast("Song saved to cloud.");
      closeSongModal();
      return;
    }

    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
      showToast(result.diskSynced ? "Song saved locally & synced with disk." : "Song saved locally (disk sync failed).");
    } else {
      showToast("Song saved locally.");
    }

    state.currentSongId = id;
    localStorage.setItem('lastViewedSongId', id);

    renderSidebar();
    renderSongList();
    renderActiveSong();
    closeSongModal();
  });


  // Delete Song Button
  el.deleteSongBtn.addEventListener('click', async () => {
    const id = el.editSongId.value;
    if (!id) return;

    const isSetlistEdit = !!(state.activeSetlistId && state.activeSetlistSongIndex !== null);
    if (isSetlistEdit) {
      if (confirm("Are you sure you want to remove this song from the setlist?")) {
        const setlist = state.setlists.find(s => s.id === state.activeSetlistId);
        if (setlist && setlist.songs[state.activeSetlistSongIndex]) {
          setlist.songs.splice(state.activeSetlistSongIndex, 1);
          try {
            await dbPutSetlist(db, setlist);
            showToast("Song removed from setlist.");
            closeSongModal();
            renderSetlistEditor();
            if (state.currentSongId) renderActiveSong();
          } catch (e) {
            console.error(e);
            showToast("Failed to remove song from setlist.");
          }
        }
      }
      return;
    }

    if (confirm("Are you sure you want to delete this song permanently?")) {
      const isLocalOrDev = location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.protocol === 'file:' || location.hostname === 'appassets.androidplatform.net';
      let cloudSuccess = false;

      if (state.currentUser && state.currentUser.email === 'ohad.manor@gmail.com' && typeof dbFirestore !== 'undefined' && dbFirestore) {
        try {
          // Mark the song as deleted in Firestore (works for both default and custom songs)
          await dbFirestore.collection('songs').doc(id).set({
            id,
            deleted: true,
            ownerId: state.currentUser.uid
          });
          
          // Also track in localStorage so it stays deleted even offline
          let deletedSongIds = [];
          try {
            deletedSongIds = JSON.parse(localStorage.getItem('deletedSongIds') || '[]');
          } catch (e) {}
          if (!deletedSongIds.includes(id)) {
            deletedSongIds.push(id);
            localStorage.setItem('deletedSongIds', JSON.stringify(deletedSongIds));
          }

          if (db) {
            try {
              await dbDeleteSong(db, id);
            } catch (e) {
              console.error("Failed to delete from IndexedDB:", e);
            }
          }

          showToast("Song deleted from cloud.");
          cloudSuccess = true;

          state.songs = state.songs.filter(s => s.id !== id);
          state.filteredSongs = state.filteredSongs.filter(s => s.id !== id);

          if (state.currentSongId === id) {
            state.currentSongId = state.songs.length > 0 ? state.songs[0].id : null;
            if (state.currentSongId) {
              localStorage.setItem('lastViewedSongId', state.currentSongId);
            } else {
              localStorage.removeItem('lastViewedSongId');
            }
          }

          renderSidebar();
          renderSongList();
          renderActiveSong();
          closeSongModal();
        } catch (err) {
          console.error("Cloud delete failed:", err);
          showToast("Cloud delete failed: " + (err.message || err.code || 'unknown error'));
        }
      } 
      
      if (!cloudSuccess) {
        if (isLocalOrDev) {
          if (!id.startsWith('custom_')) {
            let deletedSongIds = [];
            try {
              deletedSongIds = JSON.parse(localStorage.getItem('deletedSongIds') || '[]');
            } catch (e) {}
            if (!deletedSongIds.includes(id)) {
              deletedSongIds.push(id);
              localStorage.setItem('deletedSongIds', JSON.stringify(deletedSongIds));
            }
          }

          if (db) {
            try {
              await dbDeleteSong(db, id);
            } catch (e) {
              console.error("Failed to delete from IndexedDB:", e);
            }
          }

          if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
            try {
              const response = await fetch('/api/delete-song', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id })
              });
              if (!response.ok) throw new Error("Server delete failed");
              showToast("Song deleted locally & synced with disk.");
            } catch (err) {
              console.error("Local sync delete failed:", err);
              showToast("Song deleted locally (disk sync failed).");
            }
          } else {
            showToast("Song deleted locally.");
          }

          state.songs = state.songs.filter(s => s.id !== id);
          state.filteredSongs = state.filteredSongs.filter(s => s.id !== id);

          if (state.currentSongId === id) {
            state.currentSongId = state.songs.length > 0 ? state.songs[0].id : null;
            if (state.currentSongId) {
              localStorage.setItem('lastViewedSongId', state.currentSongId);
            } else {
              localStorage.removeItem('lastViewedSongId');
            }
          }

          renderSidebar();
          renderSongList();
          renderActiveSong();
          closeSongModal();
        } else {
          showToast("Only ohad.manor@gmail.com can delete songs.");
        }
      }
    }
  });

  // Export DB Backup Button
  el.exportDbBtn.addEventListener('click', () => {
    const jsonContent = JSON.stringify(state.songs, null, 2);
    const filename = "songbook_backup.json";

    if (typeof AndroidApp !== 'undefined' && AndroidApp.shareTextFile) {
      AndroidApp.shareTextFile(filename, jsonContent);
      showToast("Export triggered via system share sheet.");
    } else {
      const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(jsonContent);
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute("href", dataStr);
      downloadAnchor.setAttribute("download", filename);
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();
      showToast("Backup downloaded.");
    }
  });

  // Restore Backup Button triggers modal (State 1) and checks undo availability
  if (el.restoreBackupBtn) {
    el.restoreBackupBtn.addEventListener('click', async () => {
      if (el.restoreFileInput) el.restoreFileInput.value = '';
      
      // Reset view to State 1
      const selectView = document.getElementById('restore-select-view');
      const changelogView = document.getElementById('restore-changelog-view');
      if (selectView) selectView.style.display = 'flex';
      if (changelogView) changelogView.style.display = 'none';
      if (el.confirmRestoreBtn) el.confirmRestoreBtn.style.display = 'none';
      
      let undoAvailable = false;
      try {
        const response = await fetch('/api/check-undo-available');
        if (response.ok) {
          const data = await response.json();
          undoAvailable = !!data.undoAvailable;
        }
      } catch (err) {
        // Local IndexedDB check
        if (db) {
          try {
            const transaction = db.transaction(['pre_restore'], 'readonly');
            const store = transaction.objectStore('pre_restore');
            const countReq = store.count();
            await new Promise((res) => {
              countReq.onsuccess = () => {
                undoAvailable = countReq.result > 0;
                res();
              };
              countReq.onerror = () => {
                undoAvailable = false;
                res();
              };
            });
          } catch (e) {
            undoAvailable = false;
          }
        }
      }
      
      const undoSection = document.getElementById('restore-undo-section');
      if (undoSection) undoSection.style.display = undoAvailable ? 'flex' : 'none';
      
      el.restoreConfirmModal.classList.add('active');
    });
  }

  // Trigger file selection inside the modal
  const selectFileBtn = document.getElementById('restore-select-file-btn');
  if (selectFileBtn && el.restoreFileInput) {
    selectFileBtn.addEventListener('click', () => {
      el.restoreFileInput.click();
    });
  }

  // Handle selected file for restore
  if (el.restoreFileInput) {
    el.restoreFileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const text = event.target.result;
          let parsedSongs = null;

          if (file.name.endsWith('.js')) {
            // Extract window.defaultSongs = [...]
            const match = text.match(/window\.defaultSongs\s*=\s*(\[[\s\S]*?\])\s*;?/);
            if (match) {
              parsedSongs = JSON.parse(match[1]);
            } else {
              // Fallback: search for first [ and last ]
              const start = text.indexOf('[');
              const end = text.lastIndexOf(']');
              if (start !== -1 && end !== -1) {
                parsedSongs = JSON.parse(text.substring(start, end + 1));
              } else {
                throw new Error("Could not find window.defaultSongs assignment in JS file.");
              }
            }
          } else {
            // JSON file
            parsedSongs = JSON.parse(text);
          }

          if (!Array.isArray(parsedSongs)) {
            throw new Error("Parsed content is not an array of songs.");
          }
          if (parsedSongs.length > 0 && (!parsedSongs[0].id || !parsedSongs[0].title)) {
            throw new Error("Invalid song format. Missing 'id' or 'title' fields.");
          }

          // Calculate Change Log
          const currentMap = new Map(state.songs.map(s => [s.id, s]));
          const backupMap = new Map(parsedSongs.map(s => [s.id, s]));

          const addedSongs = [];
          const modifiedSongs = [];
          const deletedSongs = [];

          for (const bSong of parsedSongs) {
            const cSong = currentMap.get(bSong.id);
            if (!cSong) {
              addedSongs.push(bSong);
            } else {
              const isDiff = cSong.title !== bSong.title ||
                             cSong.artist !== bSong.artist ||
                             cSong.key !== bSong.key ||
                             cSong.isRTL !== bSong.isRTL ||
                             cSong.rawText !== bSong.rawText;
              if (isDiff) {
                modifiedSongs.push({ current: cSong, backup: bSong });
              }
            }
          }

          for (const cSong of state.songs) {
            if (!backupMap.has(cSong.id)) {
              deletedSongs.push(cSong);
            }
          }

          // Update summary counts
          el.restoreFilename.textContent = file.name;
          el.restoreAddedCount.textContent = addedSongs.length;
          el.restoreModifiedCount.textContent = modifiedSongs.length;
          el.restoreDeletedCount.textContent = deletedSongs.length;

          // Render details list
          let html = '';
          if (addedSongs.length === 0 && modifiedSongs.length === 0 && deletedSongs.length === 0) {
            html = `<div style="text-align: center; padding: 1.5rem; color: var(--text-secondary); font-size: 0.9rem;">
                      No changes detected. The selected backup is identical to your current database.
                    </div>`;
          } else {
            if (addedSongs.length > 0) {
              html += `<div>
                <h4 style="color: #22c55e; font-size: 0.85rem; text-transform: uppercase; margin-bottom: 0.4rem; font-weight: 700;">Songs to Add (${addedSongs.length})</h4>
                <ul style="list-style: none; padding-left: 0.5rem; display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.85rem; max-height: 120px; overflow-y: auto;">
                  ${addedSongs.map(s => `
                    <li style="color: var(--text-primary); margin-bottom: 0.15rem; display: flex; align-items: center; gap: 0.5rem;">
                      <input type="checkbox" class="restore-add-checkbox" data-id="${s.id}" checked style="cursor: pointer; width: 14px; height: 14px;">
                      <span class="restore-item-text"><strong>+ ${escapeHTML(s.title)}</strong> <span style="color: var(--text-secondary); font-size: 0.8rem;">by ${escapeHTML(s.artist || 'Unknown')}</span></span>
                    </li>`).join('')}
                </ul>
              </div>`;
            }
            if (modifiedSongs.length > 0) {
              html += `<div style="margin-top: 0.8rem;">
                <h4 style="color: #eab308; font-size: 0.85rem; text-transform: uppercase; margin-bottom: 0.4rem; font-weight: 700;">Songs to Update (${modifiedSongs.length})</h4>
                <ul style="list-style: none; padding-left: 0.5rem; display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.85rem; max-height: 120px; overflow-y: auto;">
                  ${modifiedSongs.map(m => `
                    <li style="color: var(--text-primary); margin-bottom: 0.15rem; display: flex; align-items: center; gap: 0.5rem;">
                      <input type="checkbox" class="restore-modify-checkbox" data-id="${m.backup.id}" checked style="cursor: pointer; width: 14px; height: 14px;">
                      <span class="restore-item-text">
                        <strong>~ ${escapeHTML(m.backup.title)}</strong> 
                        <span style="color: var(--text-secondary); font-size: 0.8rem;">
                          (Key: ${escapeHTML(m.current.key || 'None')} → ${escapeHTML(m.backup.key || 'None')})
                        </span>
                      </span>
                    </li>
                  `).join('')}
                </ul>
              </div>`;
            }
            if (deletedSongs.length > 0) {
              html += `<div style="margin-top: 0.8rem;">
                <h4 style="color: #ef4444; font-size: 0.85rem; text-transform: uppercase; margin-bottom: 0.4rem; font-weight: 700;">Songs to Delete (${deletedSongs.length})</h4>
                <ul style="list-style: none; padding-left: 0.5rem; display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.85rem; max-height: 120px; overflow-y: auto;">
                  ${deletedSongs.map(s => `
                    <li style="color: var(--text-primary); margin-bottom: 0.15rem; display: flex; align-items: center; gap: 0.5rem;">
                      <input type="checkbox" class="restore-delete-checkbox" data-id="${s.id}" checked style="cursor: pointer; width: 14px; height: 14px;">
                      <span class="restore-item-text" style="text-decoration: line-through;"><strong>- ${escapeHTML(s.title)}</strong> <span style="color: var(--text-secondary); font-size: 0.8rem;">by ${escapeHTML(s.artist || 'Unknown')}</span></span>
                    </li>`).join('')}
                </ul>
              </div>`;
            }
          }
          el.restoreChangelogDetails.innerHTML = html;

          // Switch to State 2 (Changelog view)
          const selectView = document.getElementById('restore-select-view');
          const changelogView = document.getElementById('restore-changelog-view');
          if (selectView) selectView.style.display = 'none';
          if (changelogView) changelogView.style.display = 'flex';
          if (el.confirmRestoreBtn) el.confirmRestoreBtn.style.display = 'block';

          // Save pending state
          state.restorePendingSongs = parsedSongs;
        } catch (err) {
          console.error("Error parsing backup file:", err);
          showToast("Failed to parse file: " + err.message);
          el.restoreFileInput.value = '';
        }
      };

      reader.onerror = () => {
        showToast("Error reading file.");
        el.restoreFileInput.value = '';
      };

      reader.readAsText(file);
    });
  }

  // Handle modal closing
  const closeRestoreModal = () => {
    if (el.restoreConfirmModal) {
      el.restoreConfirmModal.classList.remove('active');
    }
    if (el.restoreFileInput) {
      el.restoreFileInput.value = '';
    }
    state.restorePendingSongs = null;
  };

  if (el.closeRestoreModalBtn) {
    el.closeRestoreModalBtn.addEventListener('click', closeRestoreModal);
  }
  if (el.cancelRestoreModalBtn) {
    el.cancelRestoreModalBtn.addEventListener('click', closeRestoreModal);
  }

  // Handle Revert Last Restore click
  const undoBtn = document.getElementById('restore-undo-btn');
  if (undoBtn) {
    undoBtn.addEventListener('click', async () => {
      if (confirm("Are you sure you want to revert to the previous database? Your current edits will be replaced.")) {
        closeRestoreModal();
        showToast("Reverting last restore...");
        
        try {
          const response = await fetch('/api/undo-restore', { method: 'POST' });
          if (response.ok) {
            showToast("Database reverted successfully! Reloading...");
            setTimeout(() => {
              window.location.reload();
            }, 1500);
            return;
          }
        } catch (err) {
          console.log("Server undo unavailable. Attempting local memory undo.", err);
        }
        
        // Local memory undo fallback
        if (state.preRestoreSongs) {
          state.songs = [...state.preRestoreSongs];
          window.defaultSongs = [...state.preRestoreSongs];
          state.filteredSongs = [...state.songs];
          sortSongs();
          if (state.songs.length > 0) {
            state.currentSongId = state.songs[0].id;
            localStorage.setItem('lastViewedSongId', state.currentSongId);
          } else {
            state.currentSongId = null;
          }
          renderSongList();
          renderActiveSong();
          showToast("Database reverted locally! Triggering download...");
          triggerHTMLDownload(state.songs);
        } else {
          showToast("No pre-restore backup available in this session.");
        }
      }
    });
  }

  // Handle checkbox change in restore changelog details (dynamic styling & count update)
  if (el.restoreChangelogDetails) {
    el.restoreChangelogDetails.addEventListener('change', (e) => {
      if (e.target.classList.contains('restore-add-checkbox') ||
          e.target.classList.contains('restore-modify-checkbox') ||
          e.target.classList.contains('restore-delete-checkbox')) {
        
        // Recalculate checked counts
        const addedCount = document.querySelectorAll('.restore-add-checkbox:checked').length;
        const modifiedCount = document.querySelectorAll('.restore-modify-checkbox:checked').length;
        const deletedCount = document.querySelectorAll('.restore-delete-checkbox:checked').length;

        if (el.restoreAddedCount) el.restoreAddedCount.textContent = addedCount;
        if (el.restoreModifiedCount) el.restoreModifiedCount.textContent = modifiedCount;
        if (el.restoreDeletedCount) el.restoreDeletedCount.textContent = deletedCount;

        // Visual feedback styling
        const textSpan = e.target.closest('li').querySelector('.restore-item-text');
        if (textSpan) {
          if (e.target.classList.contains('restore-delete-checkbox')) {
            textSpan.style.textDecoration = e.target.checked ? 'line-through' : 'none';
          } else {
            textSpan.style.opacity = e.target.checked ? '1' : '0.5';
          }
        }
      }
    });
  }

  // Handle Confirm Restore click
  if (el.confirmRestoreBtn) {
    el.confirmRestoreBtn.addEventListener('click', async () => {
      if (!state.restorePendingSongs) {
        showToast("No pending restore database found.");
        return;
      }

      // Calculate final songs list to send to server based on checked boxes!
      const currentMap = new Map(state.songs.map(s => [s.id, s]));
      const backupMap = new Map(state.restorePendingSongs.map(s => [s.id, s]));
      const songsToRestore = [];

      for (const bSong of state.restorePendingSongs) {
        const cSong = currentMap.get(bSong.id);
        if (!cSong) {
          // Added song
          const cb = document.querySelector(`.restore-add-checkbox[data-id="${bSong.id}"]`);
          if (!cb || cb.checked) {
            songsToRestore.push(bSong);
          }
        } else {
          // Modified or Unchanged
          const isModified = cSong.title !== bSong.title ||
                             cSong.artist !== bSong.artist ||
                             cSong.key !== bSong.key ||
                             cSong.isRTL !== bSong.isRTL ||
                             cSong.rawText !== bSong.rawText;
          if (isModified) {
            const cb = document.querySelector(`.restore-modify-checkbox[data-id="${bSong.id}"]`);
            if (!cb || cb.checked) {
              songsToRestore.push(bSong);
            } else {
              songsToRestore.push(cSong);
            }
          } else {
            songsToRestore.push(bSong);
          }
        }
      }

      for (const cSong of state.songs) {
        if (!backupMap.has(cSong.id)) {
          // Deleted song
          const cb = document.querySelector(`.restore-delete-checkbox[data-id="${cSong.id}"]`);
          // If deleted song checkbox is UNchecked, it means "do NOT delete (Keep)" -> include current version
          if (cb && !cb.checked) {
            songsToRestore.push(cSong);
          }
        }
      }

      if (songsToRestore.length === 0) {
        showToast("Cannot restore an empty database. Please select at least one song.");
        return;
      }

      // Save pre-restore state for memory undo
      state.preRestoreSongs = [...state.songs];

      let serverSynced = false;
      try {
        showToast("Restoring selected database changes...");
        if (dbFirestore && state.currentUser && !state.currentUser.isAnonymous) {
          for (let i = 0; i < songsToRestore.length; i += 400) {
            const currentBatch = dbFirestore.batch();
            const chunk = songsToRestore.slice(i, i + 400);
            for (const s of chunk) {
              const docRef = dbFirestore.collection('songs').doc(s.id);
              s.ownerId = s.ownerId || state.currentUser.uid;
              currentBatch.set(docRef, s);
            }
            await currentBatch.commit();
          }
          
          serverSynced = true;
          localStorage.removeItem('deletedSongIds');
          showToast("Database restored to Cloud successfully! Reloading...");
          setTimeout(() => {
            window.location.reload();
          }, 1500);
        } else {
          const response = await fetch('/api/restore-backup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ songs: songsToRestore })
          });

          if (response.ok) {
            serverSynced = true;
            localStorage.removeItem('deletedSongIds');
            showToast("Database restored successfully! Reloading...");
            setTimeout(() => {
              window.location.reload();
            }, 1500);
          } else {
            const errText = await response.text();
            console.error("Restore failed:", errText);
            showToast("Failed to restore backup: " + errText);
          }
        }
      } catch (err) {
        console.error("Error during restore:", err);
        showToast("Restore encountered an error: " + err.message);
      }

      if (!serverSynced) {
        localStorage.removeItem('deletedSongIds');
        state.songs = songsToRestore;
        window.defaultSongs = [...songsToRestore];
        state.filteredSongs = [...songsToRestore];
        sortSongs();
        if (state.songs.length > 0) {
          state.currentSongId = state.songs[0].id;
          localStorage.setItem('lastViewedSongId', state.currentSongId);
        } else {
          state.currentSongId = null;
        }
        renderSongList();
        renderActiveSong();
        closeRestoreModal();
        showToast("Database restored! Download of updated HTML triggered.");
        triggerHTMLDownload(songsToRestore);
      }
    });
  }

  // Chord Hover / Tap Tooltip events
  document.addEventListener('mouseover', handleChordTooltipOpen);
  document.addEventListener('mouseout', handleChordTooltipClose);

  // Touch event for mobile chord interaction (toggle display on tap)
  document.addEventListener('click', handleChordTooltipTap);

  // Handle viewport resize (to close mobile nav)
  window.addEventListener('resize', () => {
    if (window.innerWidth > 768) {
      el.sidebar.classList.remove('active');
    }
  });

  // Word docx Import listener
  if (el.formImportFile) {
    el.formImportFile.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      if (el.importStatus) el.importStatus.textContent = "Processing...";

      try {
        const result = await parseDocxFile(file);

        // Auto-populate fields
        el.formTitle.value = result.title;
        el.formText.value = result.text;
        el.formRtl.checked = result.isRTL;
        updateFormTextDirection();

        if (el.importStatus) el.importStatus.textContent = "Imported successfully!";
        if (result.skippedImageCount > 0) {
          showToast(`Word document converted. ${result.skippedImageCount} image(s) skipped — import notation as MusicXML instead.`);
        } else {
          showToast("Word document converted.");
        }
        
        // Reset file input so same file can be loaded again if needed
        e.target.value = '';
        setTimeout(() => {
          if (el.importStatus) el.importStatus.textContent = "";
        }, 3000);
      } catch (err) {
        console.error(err);
        if (el.importStatus) el.importStatus.textContent = "Import failed.";
        showToast("Failed to parse Word file.");
        
        e.target.value = '';
        setTimeout(() => {
          if (el.importStatus) el.importStatus.textContent = "";
        }, 3000);
      }
    });
  }

  // Normalize a key string (e.g. "F# minor", "Bb major") to match <select id="form-key"> options.
  const normalizeKeyForSelect = (rawKey) => {
    if (!rawKey || typeof rawKey !== 'string') return '';
    let key = rawKey.trim()
      .replace(/\s+(minor|min)\b/i, 'm')
      .replace(/\s+(major|maj)\b/i, '');
    const flatToSharp = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' };
    const match = key.match(/^([A-G]b)(m?)$/);
    if (match && flatToSharp[match[1]]) {
      key = flatToSharp[match[1]] + match[2];
    }
    if (el.formKey && Array.from(el.formKey.options).some(opt => opt.value === key)) {
      return key;
    }
    return '';
  };

  // JSON Import listener
  if (el.formImportJson) {
    el.formImportJson.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (evt) => {
        try {
          const songData = JSON.parse(evt.target.result);
          const title = songData.title || "";
          const rawText = songData.rawText ?? songData.text ?? "";
          if (el.editSongId && !el.editSongId.value && songData.id) {
            el.editSongId.value = songData.id;
          }
          el.formTitle.value = title;
          el.formArtist.value = songData.artist || "";
          el.formKey.value = normalizeKeyForSelect(songData.key);
          if (el.formBpm) {
            const parsedBpm = Number(songData.bpm);
            el.formBpm.value = Number.isFinite(parsedBpm) && parsedBpm > 0 ? String(Math.round(parsedBpm)) : "";
          }
          if (el.formRtl) {
            el.formRtl.checked = songData.isRTL !== undefined
              ? !!songData.isRTL
              : /[\u0590-\u05FF\u0600-\u06FF]/.test(rawText) || /[\u0590-\u05FF\u0600-\u06FF]/.test(title);
          }
          el.formText.value = rawText;
          if (songData.youtubeUrl && el.formYoutubeUrl) el.formYoutubeUrl.value = songData.youtubeUrl;
          if (songData.remarks && el.formRemarks) el.formRemarks.value = songData.remarks;
          
          updateFormTextDirection();
          
          if (el.importStatus) el.importStatus.textContent = "JSON Import successful!";
          showToast("JSON song imported.");
        } catch (err) {
          console.error("Failed to parse JSON file:", err);
          if (el.importStatus) el.importStatus.textContent = "Error parsing JSON.";
          showToast("Failed to parse JSON file.");
        }
        
        e.target.value = '';
        setTimeout(() => {
          if (el.importStatus) el.importStatus.textContent = "";
        }, 3000);
      };
      
      reader.onerror = () => {
        console.error("Failed to read JSON file");
        if (el.importStatus) el.importStatus.textContent = "Error reading JSON.";
        showToast("Failed to read JSON file.");
        e.target.value = '';
      };
      
      reader.readAsText(file);
    });
  }

  // Toolbar Setlist dropdown event listener
  if (el.toolbarSetlistSelect) {
    el.toolbarSetlistSelect.addEventListener('change', (e) => {
      const setlistId = e.target.value;
      if (setlistId) {
        state.activeSetlistId = setlistId;
        const setlist = state.setlists.find(s => s.id === setlistId);
        if (setlist && setlist.songs.length > 0) {
          state.activeSetlistSongIndex = 0;
          const item = setlist.songs[0];
          const song = state.songs.find(s => s.id === item.songId);
          if (song) {
            state.currentSongId = song.id;
            localStorage.setItem('lastViewedSongId', song.id);
            state.transposeOffset = item.transposeOffset || 0;
            el.transposeVal.textContent = (state.transposeOffset > 0 ? '+' : '') + state.transposeOffset;
          }
        } else {
          state.activeSetlistSongIndex = null;
        }
        state.activeTab = 'setlists';
      } else {
        state.activeSetlistId = null;
        state.activeSetlistSongIndex = null;
      }
      renderSidebar();
      renderActiveSong();

      // Close settings bottom sheet if open
      if (el.toolbarActions) {
        el.toolbarActions.classList.remove('active');
        el.bottomSheetBackdrop.classList.remove('active');
      }
    });
  }

  // Setlist feature event listeners
  if (el.tabSongsBtn) {
    el.tabSongsBtn.addEventListener('click', () => {
      state.activeTab = 'songs';
      state.activeSetlistSongIndex = null;
      renderSidebar();
      renderActiveSong();
    });
  }

  if (el.tabSetlistsBtn) {
    el.tabSetlistsBtn.addEventListener('click', () => {
      state.activeTab = 'setlists';
      renderSidebar();
      renderActiveSong();
    });
  }

  let newSetlistSelectedUids = new Set();

  if (el.newSetlistBtn) {
    el.newSetlistBtn.addEventListener('click', () => {
      const modal = document.getElementById('new-setlist-modal');
      const shareGroup = document.getElementById('new-setlist-share-group');
      const nameInput = document.getElementById('new-setlist-name');
      const usersSection = document.getElementById('new-setlist-users-section');
      const userSearch = document.getElementById('new-setlist-user-search');
      const usersList = document.getElementById('new-setlist-users-list');

      newSetlistSelectedUids = new Set();
      if (nameInput) nameInput.value = '';
      if (userSearch) userSearch.value = '';
      if (usersSection) usersSection.style.display = 'none';

      const radios = document.querySelectorAll('input[name="new-setlist-share-mode"]');
      radios.forEach(r => { r.checked = r.value === 'private'; });

      if (state.currentUser && !state.currentUser.isAnonymous) {
        if (shareGroup) shareGroup.style.display = 'flex';
        if (usersList) renderUserPickerList(usersList, '', newSetlistSelectedUids);
      } else {
        if (shareGroup) shareGroup.style.display = 'none';
      }
      if (modal) {
        modal.classList.add('active');
        if (nameInput) nameInput.focus();
      }
    });
  }

  document.querySelectorAll('input[name="new-setlist-share-mode"]').forEach(radio => {
    radio.addEventListener('change', (e) => {
      const usersSection = document.getElementById('new-setlist-users-section');
      if (usersSection) {
        usersSection.style.display = e.target.value === 'specific' ? 'flex' : 'none';
      }
    });
  });

  const newSetlistUserSearch = document.getElementById('new-setlist-user-search');
  if (newSetlistUserSearch) {
    newSetlistUserSearch.addEventListener('input', (e) => {
      const usersList = document.getElementById('new-setlist-users-list');
      renderUserPickerList(usersList, e.target.value, newSetlistSelectedUids);
    });
  }

  const closeNewSetlist = () => {
    const modal = document.getElementById('new-setlist-modal');
    if (modal) modal.classList.remove('active');
  };
  
  const closeBtn = document.getElementById('close-new-setlist-modal-btn');
  if (closeBtn) closeBtn.addEventListener('click', closeNewSetlist);
  
  const cancelBtn = document.getElementById('cancel-new-setlist-modal-btn');
  if (cancelBtn) cancelBtn.addEventListener('click', closeNewSetlist);
  
  const createBtn = document.getElementById('create-new-setlist-btn');
  if (createBtn) {
    createBtn.addEventListener('click', async () => {
      const nameInput = document.getElementById('new-setlist-name');
      const checkedRadio = document.querySelector('input[name="new-setlist-share-mode"]:checked');
      const shareMode = checkedRadio ? checkedRadio.value : 'private';
      const name = nameInput ? nameInput.value.trim() : '';
      if (!name) return;

      if (shareMode === 'specific' && newSetlistSelectedUids.size === 0) {
        showToast('Select at least one user, or choose Private.');
        return;
      }

      const newSetlist = {
        id: 'setlist_' + Date.now(),
        name: name,
        songs: [],
        isShared: shareMode === 'public',
        sharedWith: shareMode === 'specific' ? Array.from(newSetlistSelectedUids) : []
      };

      try {
        if (state.currentUser && !state.currentUser.isAnonymous) {
          await dbPutSetlist(db, newSetlist);
          // Snapshot listener will populate state.setlists, preventing duplication
        } else {
          await dbPutSetlist(db, newSetlist);
          state.setlists.push(newSetlist);
        }
        state.activeSetlistId = newSetlist.id;
        state.activeSetlistSongIndex = null;
        state.activeTab = 'setlists';

        showToast("Setlist created.");
        renderToolbarSetlistSelect();
        renderSidebar();
        closeNewSetlist();
      } catch (e) {
        console.error(e);
        showToast("Failed to create setlist.");
      }
    });
  }

  // Jamming Modal Controls
  if (el.dashboardJammingBtn) {
    el.dashboardJammingBtn.addEventListener('click', () => {
      const modal = document.getElementById('jamming-modal');
      if (modal) modal.classList.add('active');
    });
  }

  const closeJammingModal = () => {
    const modal = document.getElementById('jamming-modal');
    if (modal) modal.classList.remove('active');
  };

  const closeJammingBtn = document.getElementById('close-jamming-modal-btn');
  if (closeJammingBtn) closeJammingBtn.addEventListener('click', closeJammingModal);
  
  const cancelJammingBtn = document.getElementById('cancel-jamming-modal-btn');
  if (cancelJammingBtn) cancelJammingBtn.addEventListener('click', closeJammingModal);

  const generateJammingBtn = document.getElementById('generate-jamming-btn');
  if (generateJammingBtn) {
    generateJammingBtn.addEventListener('click', async () => {
      const langSelect = document.getElementById('jamming-language');
      const countInput = document.getElementById('jamming-count');
      const lang = langSelect ? langSelect.value : 'all';
      let count = countInput ? parseInt(countInput.value, 10) : 20;
      if (isNaN(count) || count < 1) count = 20;

      let available = [];
      if (state.songs && Array.isArray(state.songs)) {
        available = state.songs.filter(s => {
          if (lang === 'hebrew') return s.isRTL === true;
          if (lang === 'english') return s.isRTL === false;
          return true; // all
        });
      }

      // Weighted random sampling without replacement (A-Res algorithm).
      // Each song gets ONE key, assigned before the sort. Generating the keys
      // inside the comparator instead made it non-transitive -- the same pair
      // could compare both ways -- which is undefined behaviour for sort() and
      // threw away the favourites weighting it was supposed to apply.
      const selected = available
        .map(song => {
          const weight = (state.favorites && state.favorites.includes(song.id)) ? 4 : 1;
          return { song, sortKey: Math.pow(Math.random(), 1 / weight) };
        })
        .sort((a, b) => b.sortKey - a.sortKey) // descending order of keys
        .slice(0, count)
        .map(entry => ({ songId: entry.song.id }));

      const now = new Date();
      const dateStr = now.toLocaleDateString();
      const newSetlist = {
        id: 'setlist_' + Date.now(),
        name: `Jam Session - ${dateStr}`,
        songs: selected,
        isShared: false,
        sharedWith: []
      };

      try {
        if (state.currentUser && !state.currentUser.isAnonymous) {
          await dbPutSetlist(db, newSetlist);
        } else {
          await dbPutSetlist(db, newSetlist);
          state.setlists.push(newSetlist);
        }
        state.activeSetlistId = newSetlist.id;
        state.activeSetlistSongIndex = null;
        state.activeTab = 'setlists';

        showToast("Jamming Setlist created.");
        renderToolbarSetlistSelect();
        renderSidebar();
        closeJammingModal();
      } catch (e) {
        console.error(e);
        showToast("Failed to create setlist.");
      }
    });
  }

  if (el.setlistBackBtn) {
    el.setlistBackBtn.addEventListener('click', () => {
      state.activeSetlistId = null;
      state.activeSetlistSongIndex = null;
      renderSidebar();
      renderActiveSong();
    });
  }

  if (el.setlistNameInput) {
    el.setlistNameInput.addEventListener('change', async (e) => {
      const newName = e.target.value.trim();
      if (!newName) return;

      const setlist = state.setlists.find(s => s.id === state.activeSetlistId);
      if (setlist) {
        setlist.name = newName;
        try {
          await dbPutSetlist(db, setlist);
          renderActiveSong(); // update gig header title
          renderToolbarSetlistSelect();
        } catch (err) {
          console.error(err);
        }
      }
    });
  }

  if (setlistShareBtn) {
    setlistShareBtn.addEventListener('click', () => {
      if (state.activeSetlistId) {
        openShareSetlistModal(state.activeSetlistId);
      }
    });
  }

  document.querySelectorAll('input[name="share-setlist-mode"]').forEach(radio => {
    radio.addEventListener('change', (e) => {
      updateShareModalModeUI(e.target.value);
    });
  });

  const shareSetlistUserSearch = document.getElementById('share-setlist-user-search');
  if (shareSetlistUserSearch) {
    shareSetlistUserSearch.addEventListener('input', (e) => {
      const usersList = document.getElementById('share-setlist-users-list');
      renderUserPickerList(usersList, e.target.value, shareModalSelectedUids);
    });
  }

  const closeShareSetlistBtn = document.getElementById('close-share-setlist-modal-btn');
  if (closeShareSetlistBtn) closeShareSetlistBtn.addEventListener('click', closeShareSetlistModal);

  const cancelShareSetlistBtn = document.getElementById('cancel-share-setlist-modal-btn');
  if (cancelShareSetlistBtn) cancelShareSetlistBtn.addEventListener('click', closeShareSetlistModal);

  const saveShareSetlistBtn = document.getElementById('save-share-setlist-btn');
  if (saveShareSetlistBtn) saveShareSetlistBtn.addEventListener('click', saveShareSetlistModal);

  if (el.setlistDeleteBtn) {
    el.setlistDeleteBtn.addEventListener('click', async () => {
      const setlist = state.setlists.find(s => s.id === state.activeSetlistId);
      if (!setlist) return;

      if (confirm(`Are you sure you want to delete the setlist "${setlist.name}" permanently?`)) {
        try {
          await dbDeleteSetlist(db, setlist.id);
          state.setlists = state.setlists.filter(s => s.id !== setlist.id);
          state.activeSetlistId = null;
          state.activeSetlistSongIndex = null;

          showToast("Setlist deleted.");
          renderToolbarSetlistSelect();
          renderSidebar();
          renderActiveSong();
        } catch (e) {
          console.error(e);
          showToast("Failed to delete setlist.");
        }
      }
    });
  }

  if (el.setlistAddSongSearch) {
    el.setlistAddSongSearch.addEventListener('input', (e) => {
      renderSetlistAddSongDropdown(e.target.value);
    });

    el.setlistAddSongSearch.addEventListener('focus', () => {
      renderSetlistAddSongDropdown(el.setlistAddSongSearch.value);
    });

    el.setlistAddSongSearch.addEventListener('keydown', (e) => {
      const dropdown = el.setlistAddSongDropdown;
      if (!dropdown) return;
      const items = dropdown.querySelectorAll('.search-dropdown-item');
      if (items.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        state.setlistSearchIndex = (state.setlistSearchIndex + 1) % items.length;
        updateSetlistDropdownHighlight(items);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        state.setlistSearchIndex = (state.setlistSearchIndex - 1 + items.length) % items.length;
        updateSetlistDropdownHighlight(items);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (state.setlistSearchIndex >= 0 && state.setlistSearchIndex < state.setlistSearchSongs.length) {
          const selectedSong = state.setlistSearchSongs[state.setlistSearchIndex];
          addSongToActiveSetlist(selectedSong.id);
        } else if (state.setlistSearchSongs.length > 0) {
          // Default to first result if none highlighted
          addSongToActiveSetlist(state.setlistSearchSongs[0].id);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        dropdown.style.display = 'none';
        el.setlistAddSongSearch.blur();
      }
    });
  }

  // Setlist Export (specific active setlist)
  if (el.setlistExportBtn) {
    el.setlistExportBtn.addEventListener('click', () => {
      const setlist = state.setlists.find(s => s.id === state.activeSetlistId);
      exportSetlistToFile(setlist);
    });
  }

  // Setlist Import Trigger (inside active setlist editor or main list)
  if (el.mainImportSetlistBtn) {
    el.mainImportSetlistBtn.addEventListener('click', () => {
      el.setlistsImportFile.click();
    });
  }

  if (el.setlistImportBtn && el.setlistsImportFile) {
    el.setlistImportBtn.addEventListener('click', () => {
      el.setlistsImportFile.click();
    });
  }

  // Metronome Event Listeners
  if (el.metroToggleBtn) {
    el.metroToggleBtn.addEventListener('click', () => {
      if (state.metroMode === 'off') {
        state.metroMode = 'visual';
        el.metroToggleBtn.textContent = '👁️';
        el.metroToggleBtn.title = "Metronome: Visual Only (Click to switch to Audible)";
      } else if (state.metroMode === 'visual') {
        state.metroMode = 'audio';
        el.metroToggleBtn.textContent = '🔊';
        el.metroToggleBtn.title = "Metronome: Audio + Visual (Click to turn Off)";
        if (typeof ensureMetroAudioContext === 'function') ensureMetroAudioContext();
      } else {
        state.metroMode = 'off';
        el.metroToggleBtn.textContent = '🔇';
        el.metroToggleBtn.title = "Metronome: Off (Click to turn On)";
      }
      updateMetronomeTimer();
    });
  }

  if (el.metroBpmDecBtn) {
    el.metroBpmDecBtn.addEventListener('click', () => {
      changeBpm(-1);
    });
  }

  if (el.metroBpmIncBtn) {
    el.metroBpmIncBtn.addEventListener('click', () => {
      changeBpm(1);
    });
  }

  if (el.metroBeatsSelect) {
    el.metroBeatsSelect.addEventListener('change', (e) => {
      state.metroBeats = parseInt(e.target.value) || 4;
      if (state.metroIntervalId) {
        updateMetronomeTimer();
      }
    });
  }

  if (el.setlistsImportFile) {
    el.setlistsImportFile.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = async (evt) => {
        try {
          const imported = JSON.parse(evt.target.result);

          // Support importing either a setlist JSON or a song / song-list JSON.
          const isSongItem = (item) =>
            item && typeof item === 'object' && typeof item.title === 'string' &&
            (typeof item.rawText === 'string' || typeof item.text === 'string');

          let setlistItem = null;
          if (Array.isArray(imported)) {
            if (imported.length > 0 && imported[0] && imported[0].name && Array.isArray(imported[0].songs)) {
              setlistItem = imported[0];
            }
          } else if (imported && typeof imported === 'object' && imported.name && Array.isArray(imported.songs)) {
            setlistItem = imported;
          }

          if (!setlistItem) {
            const songItems = Array.isArray(imported) ? imported.filter(isSongItem) : (isSongItem(imported) ? [imported] : []);
            if (songItems.length > 0) {
              let importedCount = 0;
              let lastSong = null;
              for (const item of songItems) {
                const title = item.title || 'Untitled';
                const rawText = item.rawText ?? item.text ?? '';
                const id = item.id || ('custom_' + Date.now() + '_' + Math.floor(Math.random() * 1000));
                const key = normalizeKeyForSelect(item.key) || (typeof item.key === 'string' ? item.key.trim() : '');
                const parsedBpm = Number(item.bpm);
                const isRTL = item.isRTL !== undefined
                  ? !!item.isRTL
                  : /[\u0590-\u05FF\u0600-\u06FF]/.test(rawText) || /[\u0590-\u05FF\u0600-\u06FF]/.test(title);
                const song = {
                  ...item,
                  id,
                  title,
                  artist: item.artist || '',
                  key,
                  isRTL,
                  rawText
                };
                if (Number.isFinite(parsedBpm) && parsedBpm > 0) {
                  song.bpm = Math.round(parsedBpm);
                } else {
                  delete song.bpm;
                }
                const result = await persistSong(song);
                if (!result.ok) {
                  showToast(result.reason === 'cloud-error' ? "Failed to save song to cloud." : "Guests cannot save songs.");
                  el.setlistsImportFile.value = '';
                  return;
                }
                importedCount++;
                lastSong = song;
              }
              if (lastSong) {
                state.currentSongId = lastSong.id;
                localStorage.setItem('lastViewedSongId', lastSong.id);
                state.activeTab = 'songs';
                renderSidebar();
                renderSongList();
                renderActiveSong();
                showToast(importedCount === 1 ? `Imported song "${lastSong.title}".` : `Imported ${importedCount} songs.`);
              }
              el.setlistsImportFile.value = '';
              return;
            }

            showToast("No valid setlist or song found in file.");
            el.setlistsImportFile.value = '';
            return;
          }

          // Check if we are actively viewing/editing a setlist in the sidebar
          const isEditing = state.activeTab === 'setlists' && state.activeSetlistId && el.setlistEditor && el.setlistEditor.style.display === 'flex';
          const activeSetlist = isEditing ? state.setlists.find(s => s.id === state.activeSetlistId) : null;

          const importAsNewSetlist = async (item) => {
            const newSetlist = JSON.parse(JSON.stringify(item));
            newSetlist.id = 'setlist_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
            // An exported setlist carries its original ownerId. Keeping it made
            // the import land in the cloud owned by someone else, so the importer
            // could not rename, reorder or delete their own copy. Dropping it lets
            // dbPutSetlist stamp the current user as the owner.
            delete newSetlist.ownerId;
            newSetlist.isShared = false;
            newSetlist.sharedWith = [];

            // Check for name collision
            let baseName = newSetlist.name;
            let nameCollision = state.setlists.some(s => s.name === baseName);
            if (nameCollision) {
              newSetlist.name = baseName + ' (Copy)';
            }

            state.setlists.push(newSetlist);
            await dbPutSetlist(db, newSetlist);
            state.activeSetlistId = newSetlist.id;
            state.activeSetlistSongIndex = null;
            state.activeTab = 'setlists';
            showToast(`Imported "${newSetlist.name}" as new setlist.`);
            renderToolbarSetlistSelect();
            renderSidebar();
            renderActiveSong();
          };

          if (activeSetlist) {
            if (confirm(`Do you want to overwrite the current setlist "${activeSetlist.name}" with the imported songs? (Cancel to import as a new setlist)`)) {
              // Overwrite current setlist
              activeSetlist.name = setlistItem.name;
              activeSetlist.songs = setlistItem.songs;
              await dbPutSetlist(db, activeSetlist);
              showToast(`Setlist "${activeSetlist.name}" overwritten.`);
              state.activeTab = 'setlists';
              renderToolbarSetlistSelect();
              renderSetlistEditor();
              renderSidebar();
              renderActiveSong();
            } else {
              // Import as a new setlist
              await importAsNewSetlist(setlistItem);
            }
          } else {
            // Import directly as a new setlist without confirmation
            await importAsNewSetlist(setlistItem);
          }
        } catch (err) {
          console.error(err);
          showToast("Failed to parse setlist file.");
        }
        el.setlistsImportFile.value = '';
      };
      reader.readAsText(file);
    });
  }

  bindMusicXMLEditorEvents();
}

/**
 * Client-side Word (.docx) layout and media parser.
 * Reads the zip structure using JSZip, parses XML, and converts to formatted song lyrics/chords text.
 */

function renderSongList() {
  el.songList.innerHTML = '';

  if (state.filteredSongs.length === 0) {
    el.songList.innerHTML = '<div style="padding: 1.5rem; text-align: center; color: var(--text-secondary); font-size: 0.85rem;">No songs found.</div>';
    return;
  }

  state.filteredSongs.forEach(song => {
    const item = document.createElement('div');
    item.className = `song-item ${song.id === state.currentSongId ? 'active' : ''}`;

    // Create label tag for Language/RTL
    const langTag = song.isRTL ? '<span style="font-size: 0.7rem; background: var(--border-color); padding: 1px 4px; border-radius: 4px; color: var(--text-secondary);">עב</span>' : '';
    const keyLabel = song.key ? `<span style="font-family: 'JetBrains Mono', monospace; font-weight: bold;">${song.key}</span>` : '';

    let sortMetaHtml = '';
    if (state.songSortOrder === 'date') {
      const formattedDate = formatSongSortDate(getSongTimestamp(song));
      if (formattedDate) {
        sortMetaHtml = `<span class="song-meta-badge" title="Last edited / created: ${escapeHTML(formattedDate)}">${escapeHTML(formattedDate)}</span>`;
      }
    } else if (state.songSortOrder === 'user') {
      const userLabel = getSongUserLabel(song) || 'Unknown';
      sortMetaHtml = `<span class="song-meta-badge" title="${escapeHTML(userLabel)}">${escapeHTML(userLabel)}</span>`;
    }

    const isLoggedIn = state.currentUser && !state.currentUser.isAnonymous;
    const isFav = state.favorites && state.favorites.includes(song.id);
    const favIcon = isFav ? 'star' : 'star_border';
    const favColor = isFav ? '#ea580c' : 'var(--text-secondary)';
    const favHtml = isLoggedIn ? `<span class="material-symbols-outlined favorite-btn" data-id="${song.id}" style="color: ${favColor}; font-size: 1.1rem; cursor: pointer; margin-right: 0.4rem; flex-shrink: 0;" title="Toggle Favorite">${favIcon}</span>` : '';

    item.innerHTML = `
      <div style="display: flex; align-items: center; margin-bottom: 2px;">
        ${favHtml}
        <span class="song-title" style="flex: 1; word-break: break-word;">${escapeHTML(song.title)}</span>
        <button type="button" class="add-to-setlist-btn" data-id="${song.id}" title="Add to Setlist" aria-label="Add to Setlist">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" style="display: block;">
            <path d="M14 10H3v2h11v-2zm0-4H3v2h11V6zm4 8v-4h-2v4h-4v2h4v4h2v-4h4v-2h-4zM3 16h7v-2H3v2z"/>
          </svg>
        </button>
      </div>
      <div class="song-details" style="margin-left: 1.5rem;">
        <span>${escapeHTML(song.artist)}</span>
        <div style="display: flex; gap: 0.4rem; align-items: center;">
          ${sortMetaHtml}
          ${langTag}
          ${keyLabel}
        </div>
      </div>
    `;

    const addToSetlistBtn = item.querySelector('.add-to-setlist-btn');
    if (addToSetlistBtn) {
      addToSetlistBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof openAddToSetlistModal === 'function') {
          openAddToSetlistModal(song.id);
        }
      });
    }

    const favBtn = item.querySelector('.favorite-btn');
    if (favBtn) {
      favBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = favBtn.getAttribute('data-id');
        let newFavs = [...state.favorites];
        if (newFavs.includes(id)) {
          newFavs = newFavs.filter(fid => fid !== id);
        } else {
          newFavs.push(id);
        }
        
        state.favorites = newFavs;
        sortSongs();
        renderSongList();

        if (state.currentUser && !state.currentUser.isAnonymous) {
          try {
            await dbFirestore.collection('users').doc(state.currentUser.uid).set({ favorites: newFavs }, { merge: true });
          } catch (err) {
            console.error("Failed to save favorites to cloud", err);
          }
        }
      });
    }

    item.addEventListener('click', () => {
      state.currentSongId = song.id;
      localStorage.setItem('lastViewedSongId', song.id);

      // Reset transpose on song change
      state.transposeOffset = 0;
      el.transposeVal.textContent = '0';

      // Clear active setlist song context
      state.activeSetlistSongIndex = null;

      // Stop scroll on song change
      if (state.isScrolling) {
        toggleAutoScroll();
      }

      renderSongList();
      renderActiveSong();

      // Hide mobile sidebar
      el.sidebar.classList.remove('active');

      // Scroll song view back to top
      el.songViewport.scrollTop = 0;
    });

    el.songList.appendChild(item);
  });
}

// Format chord line HTML without escaping to preserve generated spans

function triggerHTMLDownload(updatedSongs) {
  // Try to find the inlined script tag for defaultSongs
  const scripts = Array.from(document.querySelectorAll('script'));
  const songsScript = scripts.find(s => s.textContent && s.textContent.includes('window.defaultSongs'));
  
  if (songsScript) {
    // We are in standalone bundled HTML mode
    // Clone document element to avoid changing live DOM view permanently
    const clonedDoc = document.documentElement.cloneNode(true);
    
    // Find the songs script tag in the clone and update it
    const clonedScripts = Array.from(clonedDoc.querySelectorAll('script'));
    const clonedSongsScript = clonedScripts.find(s => s.textContent && s.textContent.includes('window.defaultSongs'));
    if (clonedSongsScript) {
      const newVersion = new Date().toISOString();
      clonedSongsScript.textContent = `window.defaultSongsVersion = '${newVersion}';\nwindow.defaultSongs = ${JSON.stringify(updatedSongs, null, 2)};`;
    }
    
    // Clean up any dynamic UI states in the clone so we don't download a dirty DOM
    const activeModals = clonedDoc.querySelectorAll('.modal-overlay.active');
    activeModals.forEach(m => m.classList.remove('active'));
    
    const activeSidebars = clonedDoc.querySelectorAll('.sidebar.active');
    activeSidebars.forEach(s => s.classList.remove('active'));
    
    const songDisplay = clonedDoc.querySelector('#song-display-area');
    if (songDisplay) songDisplay.innerHTML = '';
    
    // Grab the current filename from path or default to songbook.html
    let filename = 'songbook.html';
    const pathParts = window.location.pathname.split('/');
    const lastPart = pathParts[pathParts.length - 1];
    if (lastPart && lastPart.endsWith('.html')) {
      filename = lastPart;
    }
    
    const fullHtml = "<!DOCTYPE html>\n" + clonedDoc.outerHTML;
    downloadTextFile(filename, fullHtml);
    showToast(`Saved. Downloaded updated ${filename}`);
  } else {
    // We are running index.html directly with external songs-data.js script
    const newVersion = new Date().toISOString();
    const jsContent = `window.defaultSongsVersion = '${newVersion}';\nwindow.defaultSongs = ${JSON.stringify(updatedSongs, null, 2)};`;
    downloadTextFile('songs-data.js', jsContent);
    showToast("Saved. Downloaded updated songs-data.js");
  }
}

window.addEventListener('DOMContentLoaded', init);
