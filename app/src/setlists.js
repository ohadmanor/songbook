/**
 * setlists.js
 * Setlist sidebar, drag-and-drop reordering, dashboard view, and JSON export.
 */

function resolveSetlistItemTitle(item) {
  if (!item) return '';
  if (item.title !== undefined) return item.title;
  const song = state.songs.find(s => s.id === item.songId);
  return song ? song.title : '';
}

function canEditSetlist(setlist) {
  if (!setlist) return false;
  if (state.currentUser && !state.currentUser.isAnonymous) {
    return !setlist.ownerId || setlist.ownerId === state.currentUser.uid;
  }
  return !setlist.ownerId;
}

function isSetlistOwner(setlist) {
  return Boolean(state.currentUser && !state.currentUser.isAnonymous && setlist && setlist.ownerId === state.currentUser.uid);
}

function getSetlistShareMode(setlist) {
  if (!setlist) return 'private';
  if (setlist.isShared) return 'public';
  if (Array.isArray(setlist.sharedWith) && setlist.sharedWith.length > 0) return 'specific';
  return 'private';
}

function isSetlistShared(setlist) {
  return getSetlistShareMode(setlist) !== 'private';
}

function getSetlistShareIconSvg(mode) {
  if (mode === 'public') {
    return `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="12" cy="12" r="10"></circle>
        <line x1="2" y1="12" x2="22" y2="12"></line>
        <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path>
      </svg>
    `;
  }
  if (mode === 'specific') {
    return `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path>
        <circle cx="9" cy="7" r="4"></circle>
        <path d="M23 21v-2a4 4 0 0 0-3-3.87"></path>
        <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
      </svg>
    `;
  }
  return `
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
      <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
    </svg>
  `;
}

function getSetlistShareTitle(setlist, isOwner) {
  if (!isOwner) return 'Shared with you';
  const mode = getSetlistShareMode(setlist);
  if (mode === 'public') return 'Public (All Users) - Click to manage sharing';
  if (mode === 'specific') {
    const n = setlist.sharedWith.length;
    return `Shared with ${n} user${n === 1 ? '' : 's'} - Click to manage sharing`;
  }
  return 'Private - Click to manage sharing';
}

function renderUserPickerList(listEl, query, selectedUids) {
  if (!listEl) return;
  const currentUid = state.currentUser ? state.currentUser.uid : null;
  const normalizedQuery = (query || '').trim().toLowerCase();

  const candidates = (state.knownUsers || []).filter(u => {
    if (!u || !u.uid || u.uid === currentUid) return false;
    if (!normalizedQuery) return true;
    const name = (u.displayName || '').toLowerCase();
    const email = (u.email || '').toLowerCase();
    return name.includes(normalizedQuery) || email.includes(normalizedQuery);
  });

  listEl.innerHTML = '';

  if (candidates.length === 0) {
    const emptyMsg = (state.knownUsers || []).filter(u => u && u.uid !== currentUid).length === 0
      ? 'No other logged-in users found yet. Users appear here after they sign in to the app.'
      : 'No users match your search.';
    listEl.innerHTML = `<div style="padding: 0.75rem; text-align: center; font-size: 0.8rem; color: var(--text-secondary);">${emptyMsg}</div>`;
    return;
  }

  candidates.forEach(user => {
    const label = document.createElement('label');
    label.className = 'share-user-item';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = user.uid;
    checkbox.checked = selectedUids.has(user.uid);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) {
        selectedUids.add(user.uid);
      } else {
        selectedUids.delete(user.uid);
      }
    });

    const displayName = user.displayName || user.email || 'User';
    const initial = displayName.charAt(0).toUpperCase();
    const avatarHtml = user.photoURL
      ? `<img class="share-user-avatar" src="${escapeHTML(user.photoURL)}" alt="">`
      : `<div class="share-user-avatar">${escapeHTML(initial)}</div>`;

    const infoDiv = document.createElement('div');
    infoDiv.className = 'share-user-info';
    infoDiv.innerHTML = `
      <span class="share-user-name">${escapeHTML(displayName)}</span>
      ${user.email ? `<span class="share-user-email">${escapeHTML(user.email)}</span>` : ''}
    `;

    label.appendChild(checkbox);
    label.insertAdjacentHTML('beforeend', avatarHtml);
    label.appendChild(infoDiv);
    listEl.appendChild(label);
  });
}

let shareModalSetlistId = null;
let shareModalSelectedUids = new Set();

function updateShareModalModeUI(mode) {
  const hintEl = document.getElementById('share-setlist-mode-hint');
  const usersSection = document.getElementById('share-setlist-users-section');
  if (hintEl) {
    if (mode === 'private') {
      hintEl.textContent = 'Only you can view and edit this setlist.';
    } else if (mode === 'specific') {
      hintEl.textContent = 'Only the selected users below can view this setlist.';
    } else {
      hintEl.textContent = 'All signed-in users can view this setlist.';
    }
  }
  if (usersSection) {
    usersSection.style.display = mode === 'specific' ? 'flex' : 'none';
  }
}

function openShareSetlistModal(setlistId) {
  const setlist = state.setlists.find(s => s.id === setlistId);
  if (!setlist || !isSetlistOwner(setlist)) return;

  shareModalSetlistId = setlistId;
  shareModalSelectedUids = new Set(Array.isArray(setlist.sharedWith) ? setlist.sharedWith : []);

  const modal = document.getElementById('share-setlist-modal');
  const subtitle = document.getElementById('share-setlist-subtitle');
  const searchInput = document.getElementById('share-setlist-user-search');
  const usersList = document.getElementById('share-setlist-users-list');

  if (subtitle) subtitle.textContent = setlist.name;
  if (searchInput) searchInput.value = '';

  const mode = getSetlistShareMode(setlist);
  const radios = document.querySelectorAll('input[name="share-setlist-mode"]');
  radios.forEach(r => {
    r.checked = r.value === mode;
  });

  updateShareModalModeUI(mode);
  renderUserPickerList(usersList, '', shareModalSelectedUids);

  if (modal) modal.classList.add('active');
}

function closeShareSetlistModal() {
  const modal = document.getElementById('share-setlist-modal');
  if (modal) modal.classList.remove('active');
  shareModalSetlistId = null;
}

async function saveShareSetlistModal() {
  const setlist = state.setlists.find(s => s.id === shareModalSetlistId);
  if (!setlist) {
    closeShareSetlistModal();
    return;
  }

  const checkedRadio = document.querySelector('input[name="share-setlist-mode"]:checked');
  const mode = checkedRadio ? checkedRadio.value : 'private';

  if (mode === 'specific' && shareModalSelectedUids.size === 0) {
    showToast('Select at least one user, or choose Private.');
    return;
  }

  setlist.isShared = mode === 'public';
  setlist.sharedWith = mode === 'specific' ? Array.from(shareModalSelectedUids) : [];

  try {
    await dbPutSetlist(db, setlist);
    closeShareSetlistModal();
    renderSetlistsList();
    if (state.activeSetlistId === setlist.id) {
      renderSetlistEditor();
    }
    renderSetlistsDashboard();
    if (mode === 'public') {
      showToast('Setlist shared with all users.');
    } else if (mode === 'specific') {
      const n = setlist.sharedWith.length;
      showToast(`Setlist shared with ${n} user${n === 1 ? '' : 's'}.`);
    } else {
      showToast('Setlist set to private.');
    }
  } catch (err) {
    console.error(err);
    showToast('Failed to update sharing settings.');
  }
}

function exportSetlistToFile(setlist) {
  if (!setlist) {
    showToast("No setlist to export.");
    return;
  }

  const jsonContent = JSON.stringify(setlist, null, 2);
  const safeName = setlist.name.replace(/[^a-zA-Z0-9\u0590-\u05FF]/g, '_').toLowerCase();
  const filename = `setlist_${safeName}.json`;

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
    showToast(`Setlist "${setlist.name}" exported.`);
  }
}

function renderToolbarSetlistSelect() {
  if (!el.toolbarSetlistSelect) return;
  el.toolbarSetlistSelect.innerHTML = '<option value="">None</option>';
  state.setlists.forEach(setlist => {
    const opt = document.createElement('option');
    opt.value = setlist.id;
    opt.textContent = setlist.name;
    el.toolbarSetlistSelect.appendChild(opt);
  });
  if (state.activeSetlistId && state.setlists.some(s => s.id === state.activeSetlistId)) {
    el.toolbarSetlistSelect.value = state.activeSetlistId;
  } else {
    el.toolbarSetlistSelect.value = '';
  }
}

function updateSongCount() {
  if (el.tabSongsBtn) {
    el.tabSongsBtn.textContent = `Songs (${state.songs.length})`;
  }
}

function renderSidebar() {
  updateSongCount();
  if (el.toolbarSetlistSelect) {
    el.toolbarSetlistSelect.value = state.activeSetlistId || '';
  }
  if (state.activeTab === 'songs') {
    el.tabSongsBtn.classList.add('active');
    el.tabSetlistsBtn.classList.remove('active');

    el.searchContainer.style.display = 'block';
    el.songList.style.display = 'block';
    el.songsFooter.style.display = 'flex';

    el.setlistList.style.display = 'none';
    el.setlistEditor.style.display = 'none';
    el.setlistsFooter.style.display = 'none';
  } else {
    el.tabSongsBtn.classList.remove('active');
    el.tabSetlistsBtn.classList.add('active');

    el.searchContainer.style.display = 'none';
    el.songList.style.display = 'none';
    el.songsFooter.style.display = 'none';

    if (state.activeSetlistId) {
      el.setlistList.style.display = 'none';
      el.setlistsFooter.style.display = 'none';
      el.setlistEditor.style.display = 'flex';
      renderSetlistEditor();
    } else {
      el.setlistList.style.display = 'block';
      el.setlistsFooter.style.display = 'flex';
      el.setlistEditor.style.display = 'none';
      renderSetlistsList();
      showView('setlists-dashboard-view');
      renderSetlistsDashboard();
    }
  }
}

function renderSetlistsList() {
  el.setlistList.innerHTML = '';

  if (state.setlists.length === 0) {
    el.setlistList.innerHTML = `
      <div style="padding: 1.5rem; text-align: center; color: var(--text-secondary); font-size: 0.85rem;">
        No setlists created yet. Click "Create Setlist" below to start!
      </div>
    `;
    return;
  }

  state.setlists.forEach(setlist => {
    const item = document.createElement('div');
    item.className = 'song-item';
    item.style.display = 'flex';
    item.style.flexDirection = 'row';
    item.style.alignItems = 'center';
    item.style.justifyContent = 'space-between';
    item.style.gap = '0.5rem';

    const count = setlist.songs.length;
    const countLabel = count === 1 ? '1 song' : `${count} songs`;
    const isOwner = isSetlistOwner(setlist);
    const canDelete = canEditSetlist(setlist);
    const shareMode = getSetlistShareMode(setlist);
    const shareBadgeHtml = !isOwner && shareMode !== 'private'
      ? `<span style="font-size: 0.7rem; color: var(--accent-color); font-weight: 600;">${shareMode === 'public' ? 'Public' : 'Shared'}</span>`
      : '';

    item.innerHTML = `
      <div style="flex: 1; min-width: 0;">
        <span class="song-title" style="display: block; margin-bottom: 0.25rem;">${escapeHTML(setlist.name)}</span>
        <div class="song-details">
          <span>${countLabel}</span>
          ${shareBadgeHtml}
        </div>
      </div>
      <div style="display: flex; gap: 0.2rem; align-items: center; flex-shrink: 0;">
        ${isOwner ? `
        <button class="toggle-privacy-btn" title="${getSetlistShareTitle(setlist, isOwner)}" style="color: ${shareMode !== 'private' ? 'var(--accent-color)' : 'var(--text-secondary)'}; border: none; background: transparent; width: 28px; height: 28px; padding: 0; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: color 0.2s, transform 0.15s ease; border-radius: 4px;">
          ${getSetlistShareIconSvg(shareMode)}
        </button>
        ` : ''}
        <button class="export-setlist-btn" title="Export Setlist" style="color: var(--text-secondary); border: none; background: transparent; width: 28px; height: 28px; padding: 0; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: color 0.2s, transform 0.15s ease; border-radius: 4px;">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
        </button>
        ${canDelete ? `<button class="remove-setlist-btn" title="Delete Setlist" style="color: #ef4444; border: none; background: transparent; font-size: 1.2rem; width: 28px; height: 28px; padding: 0; cursor: pointer; display: flex; align-items: center; justify-content: center; transition: color 0.2s, transform 0.15s ease; border-radius: 4px;">×</button>` : ''}
      </div>
    `;

    item.addEventListener('click', () => {
      state.activeSetlistId = setlist.id;
      state.activeSetlistSongIndex = null;
      renderSidebar();
    });

    const exportBtn = item.querySelector('.export-setlist-btn');
    exportBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      exportSetlistToFile(setlist);
    });

    const privacyBtn = item.querySelector('.toggle-privacy-btn');
    if (privacyBtn) {
      privacyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openShareSetlistModal(setlist.id);
      });
    }

    const deleteBtn = item.querySelector('.remove-setlist-btn');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm(`Are you sure you want to delete the setlist "${setlist.name}" permanently?`)) {
        try {
          await dbDeleteSetlist(db, setlist.id);
          state.setlists = state.setlists.filter(s => s.id !== setlist.id);
          if (state.activeSetlistId === setlist.id) {
            state.activeSetlistId = null;
            state.activeSetlistSongIndex = null;
          }
          showToast("Setlist deleted.");
          renderToolbarSetlistSelect();
          renderSidebar();
          renderActiveSong();
        } catch (err) {
          console.error(err);
          showToast("Failed to delete setlist.");
        }
      }
      });
    }

    el.setlistList.appendChild(item);
  });
}

function renderSetlistEditor() {
  const setlist = state.setlists.find(s => s.id === state.activeSetlistId);
  if (!setlist) return;

  const isOwner = isSetlistOwner(setlist);
  const shareMode = getSetlistShareMode(setlist);

  el.setlistNameInput.value = setlist.name;
  el.setlistNameInput.disabled = !isOwner;
  if (setlistShareBtn) {
    if (shareMode === 'public') {
      setlistShareBtn.textContent = 'Public';
      setlistShareBtn.style.color = 'var(--accent-color)';
      setlistShareBtn.style.borderColor = 'var(--accent-color)';
    } else if (shareMode === 'specific') {
      setlistShareBtn.textContent = `Shared (${setlist.sharedWith.length})`;
      setlistShareBtn.style.color = 'var(--accent-color)';
      setlistShareBtn.style.borderColor = 'var(--accent-color)';
    } else {
      setlistShareBtn.textContent = 'Share';
      setlistShareBtn.style.color = '';
      setlistShareBtn.style.borderColor = '';
    }
    setlistShareBtn.title = getSetlistShareTitle(setlist, isOwner);
  }
  if (shareSetlistGroup) {
    shareSetlistGroup.style.display = isOwner ? 'flex' : 'none';
  }

  if (el.setlistAddSongSearch) {
    el.setlistAddSongSearch.value = '';
    el.setlistAddSongSearch.disabled = !isOwner;
    el.setlistAddSongSearch.placeholder = isOwner ? "Search song to add..." : "View only";
  }
  if (el.setlistAddSongDropdown) {
    el.setlistAddSongDropdown.innerHTML = '';
    el.setlistAddSongDropdown.style.display = 'none';
  }
  state.setlistSearchIndex = -1;
  state.setlistSearchSongs = [];

  el.setlistSongsContainer.innerHTML = '';

  if (setlist.songs.length === 0) {
    el.setlistSongsContainer.innerHTML = `
      <div style="padding: 1.5rem; text-align: center; color: var(--text-secondary); font-size: 0.85rem;">
        No songs in this setlist yet. Select a song above to add it!
      </div>
    `;
    return;
  }

  setlist.songs.forEach((item, index) => {
    const song = state.songs.find(s => s.id === item.songId);
    if (!song) return;

    const mergedSong = {
      ...song,
      title: item.title !== undefined ? item.title : song.title,
      artist: item.artist !== undefined ? item.artist : song.artist,
      key: item.key !== undefined ? item.key : song.key,
      isRTL: item.isRTL !== undefined ? item.isRTL : song.isRTL,
      remarks: item.remarks || ''
    };

    const row = document.createElement('div');
    row.className = 'setlist-song-row';
    row.dataset.setlistIndex = String(index);

    let displayKey = 'Orig';
    if (mergedSong.key) {
      const transposed = window.Transposer.transposeChord(mergedSong.key, item.transposeOffset || 0, state.preferFlats);
      displayKey = cleanChordNameForDisplay(transposed);
    }

    const isRtlStyle = mergedSong.isRTL ? 'dir="rtl" style="text-align: right;"' : '';

    const remarksBadge = mergedSong.remarks ? `
      <div style="font-size: 0.7rem; color: var(--accent-color); font-style: italic; margin-top: 0.15rem; display: flex; align-items: center; gap: 0.2rem;">
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
        </svg>
        <span>${escapeHTML(mergedSong.remarks.length > 25 ? mergedSong.remarks.substring(0, 25) + '...' : mergedSong.remarks)}</span>
      </div>
    ` : '';

    const dragHandleHtml = isOwner ? `
      <span class="setlist-drag-handle" title="Drag to reorder" aria-label="Drag to reorder">
        <svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true">
          <circle cx="3.5" cy="3" r="1.25"/><circle cx="8.5" cy="3" r="1.25"/>
          <circle cx="3.5" cy="8" r="1.25"/><circle cx="8.5" cy="8" r="1.25"/>
          <circle cx="3.5" cy="13" r="1.25"/><circle cx="8.5" cy="13" r="1.25"/>
        </svg>
      </span>
    ` : '';

    row.innerHTML = `
      ${dragHandleHtml}
      <div class="setlist-song-info" ${isRtlStyle}>
        <div class="setlist-song-title">${escapeHTML(mergedSong.title)}</div>
        <div class="setlist-song-artist">${escapeHTML(mergedSong.artist)}</div>
        ${remarksBadge}
      </div>
      <div class="setlist-song-controls">
        <span class="setlist-song-key-badge">${displayKey}</span>
        ${isOwner ? `
        <button class="setlist-row-btn remove-song-btn" title="Remove" style="color: #ef4444;">×</button>
        ` : ''}
      </div>
    `;

    row.querySelector('.setlist-song-info').addEventListener('click', () => {
      state.currentSongId = song.id;
      localStorage.setItem('lastViewedSongId', song.id);

      state.activeSetlistSongIndex = index;
      state.transposeOffset = item.transposeOffset || 0;
      el.transposeVal.textContent = (state.transposeOffset > 0 ? '+' : '') + state.transposeOffset;

      if (state.isScrolling) toggleAutoScroll();

      renderSongList();
      renderActiveSong();

      el.sidebar.classList.remove('active');
      el.songViewport.scrollTop = 0;
    });

    const dragHandle = row.querySelector('.setlist-drag-handle');
    if (dragHandle) {
      initSetlistRowDrag(dragHandle, row, setlist);
    }

    const removeBtn = row.querySelector('.remove-song-btn');
    if (removeBtn) {
      removeBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        setlist.songs.splice(index, 1);

        try {
          await dbPutSetlist(db, setlist);
        } catch (err) { console.error(err); }

        if (state.activeSetlistId === setlist.id) {
          if (state.activeSetlistSongIndex === index) {
            state.activeSetlistSongIndex = null;
          } else if (state.activeSetlistSongIndex > index) {
            state.activeSetlistSongIndex--;
          }
        }

        renderSetlistEditor();
        renderActiveSong();
      });
    }

    el.setlistSongsContainer.appendChild(row);
  });
}

function initSetlistRowDrag(handle, row, setlist) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const container = el.setlistSongsContainer;
    if (!container) return;

    const initialRows = Array.from(container.querySelectorAll('.setlist-song-row'));
    const initialIndices = initialRows.map(r => Number(r.dataset.setlistIndex));
    if (initialRows.length < 2) return;

    let lastClientY = e.clientY;
    let currentOffsetY = 0;

    row.classList.add('dragging');
    row.style.transition = 'none';
    row.style.transform = 'translate3d(0, 0, 0) scale(1.02)';
    container.classList.add('setlist-songs-dragging');

    const animateSiblingSwap = (siblings, moveFn) => {
      const beforeTops = new Map();
      siblings.forEach(s => beforeTops.set(s, s.getBoundingClientRect().top));
      const rowBeforeTop = row.getBoundingClientRect().top;

      moveFn();

      const rowAfterTop = row.getBoundingClientRect().top;
      currentOffsetY -= (rowAfterTop - rowBeforeTop);

      siblings.forEach(s => {
        s.style.transition = 'none';
        s.style.transform = '';
      });
      siblings.forEach(s => {
        const afterTop = s.getBoundingClientRect().top;
        const delta = beforeTops.get(s) - afterTop;
        if (Math.abs(delta) > 0.5) {
          s.style.transform = `translate3d(0, ${delta}px, 0)`;
        }
      });

      requestAnimationFrame(() => {
        siblings.forEach(s => {
          if (s.style.transform) {
            s.style.transition = 'transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)';
            s.style.transform = '';
          }
        });
      });
    };

    const onPointerMove = (moveEvent) => {
      moveEvent.preventDefault();
      const clientY = moveEvent.clientY;
      currentOffsetY += (clientY - lastClientY);
      lastClientY = clientY;

      const containerRect = container.getBoundingClientRect();
      const edgeThreshold = 28;
      const prevScrollTop = container.scrollTop;
      if (clientY < containerRect.top + edgeThreshold) {
        container.scrollTop -= 8;
      } else if (clientY > containerRect.bottom - edgeThreshold) {
        container.scrollTop += 8;
      }
      currentOffsetY += (container.scrollTop - prevScrollTop);

      const siblings = Array.from(container.querySelectorAll('.setlist-song-row:not(.dragging)'));
      const nextSibling = siblings.find((sibling) => {
        const rect = sibling.getBoundingClientRect();
        return clientY < rect.top + rect.height / 2;
      });

      if (nextSibling) {
        if (row.nextElementSibling !== nextSibling) {
          animateSiblingSwap(siblings, () => container.insertBefore(row, nextSibling));
        }
      } else if (container.lastElementChild !== row) {
        animateSiblingSwap(siblings, () => container.appendChild(row));
      }

      row.style.transform = `translate3d(0, ${currentOffsetY}px, 0) scale(1.02)`;
    };

    const onPointerEnd = async () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);

      row.style.transition = 'transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1), box-shadow 160ms ease';
      row.style.transform = 'translate3d(0, 0, 0) scale(1)';

      await new Promise(resolve => setTimeout(resolve, 165));

      row.classList.remove('dragging');
      row.style.transition = '';
      row.style.transform = '';
      container.classList.remove('setlist-songs-dragging');
      container.querySelectorAll('.setlist-song-row').forEach(r => {
        r.style.transition = '';
        r.style.transform = '';
      });

      const finalRows = Array.from(container.querySelectorAll('.setlist-song-row'));
      const newOrderIndices = finalRows.map(r => Number(r.dataset.setlistIndex));
      const orderChanged = newOrderIndices.some((origIdx, pos) => origIdx !== initialIndices[pos]);
      if (!orderChanged) return;

      const originalSongs = setlist.songs.slice();
      initialIndices.forEach((targetSlot, pos) => {
        setlist.songs[targetSlot] = originalSongs[newOrderIndices[pos]];
      });

      if (state.activeSetlistId === setlist.id && state.activeSetlistSongIndex !== null) {
        const movedPos = newOrderIndices.indexOf(state.activeSetlistSongIndex);
        if (movedPos !== -1) {
          state.activeSetlistSongIndex = initialIndices[movedPos];
        }
      }

      try {
        await dbPutSetlist(db, setlist);
      } catch (err) {
        console.error(err);
      }

      renderSetlistEditor();
      renderActiveSong();
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
  });
}

function navigateToSetlistSong(index) {
  const setlist = state.setlists.find(s => s.id === state.activeSetlistId);
  if (!setlist || index < 0 || index >= setlist.songs.length) return;

  const item = setlist.songs[index];
  const song = state.songs.find(s => s.id === item.songId);
  if (!song) return;

  state.currentSongId = song.id;
  localStorage.setItem('lastViewedSongId', song.id);

  state.activeSetlistSongIndex = index;
  state.transposeOffset = item.transposeOffset || 0;
  el.transposeVal.textContent = (state.transposeOffset > 0 ? '+' : '') + state.transposeOffset;

  if (state.isScrolling) toggleAutoScroll();

  renderSongList();
  renderActiveSong();

  el.songViewport.scrollTop = 0;
}

async function saveSetlistTransposeOffset() {
  if (state.activeSetlistId && state.activeSetlistSongIndex !== null) {
    const setlist = state.setlists.find(s => s.id === state.activeSetlistId);
    if (setlist && setlist.songs[state.activeSetlistSongIndex]) {
      setlist.songs[state.activeSetlistSongIndex].transposeOffset = state.transposeOffset;
      try {
        await dbPutSetlist(db, setlist);
        renderSetlistEditor();
      } catch (err) {
        console.error("Failed to save setlist transpose offset:", err);
      }
    }
  }
}

function renderSetlistAddSongDropdown(query = '') {
  if (!el.setlistAddSongDropdown) return;
  el.setlistAddSongDropdown.innerHTML = '';

  const cleanQuery = query.toLowerCase().trim();
  state.setlistSearchSongs = state.songs.filter(song => {
    if (!cleanQuery) return true;
    return (
      String(song.title || '').toLowerCase().includes(cleanQuery) ||
      String(song.artist || '').toLowerCase().includes(cleanQuery) ||
      String(song.key || '').toLowerCase().includes(cleanQuery)
    );
  });

  state.setlistSearchIndex = -1;

  if (state.setlistSearchSongs.length === 0) {
    el.setlistAddSongDropdown.innerHTML = `
      <div style="padding: 0.6rem 0.8rem; text-align: center; color: var(--text-secondary); font-size: 0.8rem;">
        No songs found.
      </div>
    `;
  } else {
    state.setlistSearchSongs.forEach((song, index) => {
      const item = document.createElement('div');
      item.className = 'search-dropdown-item';
      item.dataset.index = index;

      item.innerHTML = `
        <div class="title">${escapeHTML(song.title)}</div>
        <div class="artist">${escapeHTML(song.artist)}</div>
      `;

      item.addEventListener('click', () => {
        addSongToActiveSetlist(song.id);
      });
      el.setlistAddSongDropdown.appendChild(item);
    });
  }

  el.setlistAddSongDropdown.style.display = 'block';
}

function updateSetlistDropdownHighlight(items) {
  items.forEach((item, index) => {
    if (index === state.setlistSearchIndex) {
      item.classList.add('highlighted');
      item.scrollIntoView({ block: 'nearest' });
    } else {
      item.classList.remove('highlighted');
    }
  });
}

async function addSongToSetlist(setlistId, songId, transposeOffset = 0) {
  const setlist = state.setlists.find(s => s.id === setlistId);
  if (!setlist || !canEditSetlist(setlist)) return false;

  if (!Array.isArray(setlist.songs)) {
    setlist.songs = [];
  }
  setlist.songs.push({ songId, transposeOffset });

  try {
    await dbPutSetlist(db, setlist);
    if (setlistId === state.activeSetlistId) {
      if (el.setlistAddSongSearch) el.setlistAddSongSearch.value = '';
      if (el.setlistAddSongDropdown) el.setlistAddSongDropdown.style.display = 'none';
      state.setlistSearchIndex = -1;
      state.setlistSearchSongs = [];
      renderSetlistEditor();
    }
    if (state.activeTab === 'setlists' && !state.activeSetlistId) {
      renderSetlistsList();
      renderSetlistsDashboard();
    }
    renderToolbarSetlistSelect();

    const song = state.songs.find(s => s.id === songId);
    const songLabel = song ? `"${song.title}"` : 'Song';
    showToast(`Added ${songLabel} to "${setlist.name}".`);
    return true;
  } catch (err) {
    setlist.songs.pop();
    console.error(err);
    showToast("Failed to add song.");
    return false;
  }
}

async function addSongToActiveSetlist(songId) {
  return addSongToSetlist(state.activeSetlistId, songId, 0);
}

let addToSetlistTargetSongId = null;
let addToSetlistTransposeOffset = 0;
let addToSetlistModalBound = false;

function getSelectedAddToSetlistTranspose() {
  const transposeCheckbox = document.getElementById('add-to-setlist-transpose-checkbox');
  if (addToSetlistTransposeOffset !== 0 && transposeCheckbox && transposeCheckbox.checked) {
    return addToSetlistTransposeOffset;
  }
  return 0;
}

function closeAddToSetlistModal() {
  const modal = document.getElementById('add-to-setlist-modal');
  if (modal) modal.classList.remove('active');
  addToSetlistTargetSongId = null;
  addToSetlistTransposeOffset = 0;
}

async function handleCreateAndAddSetlist() {
  const nameInput = document.getElementById('add-to-setlist-new-name');
  const name = nameInput ? nameInput.value.trim() : '';
  if (!name || !addToSetlistTargetSongId) return;

  const songId = addToSetlistTargetSongId;
  const transposeOffset = getSelectedAddToSetlistTranspose();
  const newSetlist = {
    id: 'setlist_' + Date.now(),
    name: name,
    songs: [{ songId, transposeOffset }],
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
    renderToolbarSetlistSelect();
    if (state.activeTab === 'setlists' && !state.activeSetlistId) {
      renderSetlistsList();
      renderSetlistsDashboard();
    }
    const song = state.songs.find(s => s.id === songId);
    const songLabel = song ? `"${song.title}"` : 'Song';
    showToast(`Created "${newSetlist.name}" and added ${songLabel}.`);
    closeAddToSetlistModal();
  } catch (err) {
    console.error(err);
    showToast("Failed to create setlist.");
  }
}

function ensureAddToSetlistModalBound() {
  if (addToSetlistModalBound) return;
  addToSetlistModalBound = true;

  const modal = document.getElementById('add-to-setlist-modal');
  const closeBtn = document.getElementById('close-add-to-setlist-modal-btn');
  const cancelBtn = document.getElementById('cancel-add-to-setlist-modal-btn');
  const createBtn = document.getElementById('add-to-setlist-create-btn');
  const newNameInput = document.getElementById('add-to-setlist-new-name');

  if (closeBtn) closeBtn.addEventListener('click', closeAddToSetlistModal);
  if (cancelBtn) cancelBtn.addEventListener('click', closeAddToSetlistModal);
  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeAddToSetlistModal();
    });
  }
  if (createBtn) {
    createBtn.addEventListener('click', handleCreateAndAddSetlist);
  }
  if (newNameInput) {
    newNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleCreateAndAddSetlist();
      }
    });
  }
}

function renderAddToSetlistOptions(songId) {
  const listEl = document.getElementById('add-to-setlist-options');
  if (!listEl) return;
  listEl.innerHTML = '';

  const editableSetlists = state.setlists.filter(canEditSetlist);
  if (editableSetlists.length === 0) {
    listEl.innerHTML = `
      <div style="padding: 1rem; text-align: center; color: var(--text-secondary); font-size: 0.85rem; border: 1px dashed var(--border-color); border-radius: 6px;">
        No editable setlists yet. Create one below to add this song.
      </div>
    `;
    return;
  }

  editableSetlists.forEach(setlist => {
    const songsArr = Array.isArray(setlist.songs) ? setlist.songs : [];
    const matchCount = songsArr.filter(item => item.songId === songId).length;
    const countLabel = songsArr.length === 1 ? '1 song' : `${songsArr.length} songs`;

    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'add-to-setlist-option';
    row.innerHTML = `
      <div class="add-to-setlist-option-info">
        <span class="add-to-setlist-option-name">${escapeHTML(setlist.name)}</span>
        <span class="add-to-setlist-option-count">${countLabel}</span>
      </div>
      <div class="add-to-setlist-option-right">
        ${matchCount > 0 ? `<span class="add-to-setlist-badge">${matchCount > 1 ? `In setlist (×${matchCount})` : 'In setlist'}</span>` : ''}
        <span class="material-symbols-outlined" style="font-size: 18px; color: var(--accent-color);">add</span>
      </div>
    `;

    row.addEventListener('click', async () => {
      const ok = await addSongToSetlist(setlist.id, songId, getSelectedAddToSetlistTranspose());
      if (ok) closeAddToSetlistModal();
    });

    listEl.appendChild(row);
  });
}

function openAddToSetlistModal(songId, options = {}) {
  const song = state.songs.find(s => s.id === songId);
  if (!song) return;

  ensureAddToSetlistModalBound();

  addToSetlistTargetSongId = songId;
  addToSetlistTransposeOffset = Number(options.transposeOffset) || 0;

  const songLabelEl = document.getElementById('add-to-setlist-song-label');
  if (songLabelEl) {
    songLabelEl.textContent = song.artist ? `${song.title} — ${song.artist}` : song.title;
  }

  const transposeRow = document.getElementById('add-to-setlist-transpose-row');
  const transposeCheckbox = document.getElementById('add-to-setlist-transpose-checkbox');
  const transposeLabel = document.getElementById('add-to-setlist-transpose-label');
  if (transposeRow && transposeCheckbox && transposeLabel) {
    if (addToSetlistTransposeOffset !== 0) {
      const sign = addToSetlistTransposeOffset > 0 ? '+' : '';
      transposeLabel.textContent = `Include current transpose (${sign}${addToSetlistTransposeOffset})`;
      transposeCheckbox.checked = true;
      transposeRow.style.display = 'flex';
    } else {
      transposeRow.style.display = 'none';
    }
  }

  const newNameInput = document.getElementById('add-to-setlist-new-name');
  if (newNameInput) newNameInput.value = '';

  renderAddToSetlistOptions(songId);

  const modal = document.getElementById('add-to-setlist-modal');
  if (modal) modal.classList.add('active');
}

function renderSetlistsDashboard() {
  const gridContainer = document.getElementById('dashboard-setlists-grid');
  if (!gridContainer) return;

  gridContainer.innerHTML = '';

  const totalSetsEl = document.getElementById('stats-total-sets');
  const totalSongsEl = document.getElementById('stats-total-songs');
  const sharedSetsEl = document.getElementById('stats-shared-sets');

  if (totalSetsEl) totalSetsEl.textContent = state.setlists.length;
  if (totalSongsEl) totalSongsEl.textContent = state.songs.length;
  if (sharedSetsEl) {
    sharedSetsEl.textContent = state.setlists.filter(s => isSetlistShared(s)).length;
  }

  state.setlists.forEach(setlist => {
    const card = document.createElement('div');
    card.className = 'bento-card';

    let iconName = 'music_note';
    const nameLower = setlist.name.toLowerCase();
    if (nameLower.includes('acoustic') || nameLower.includes('solo') || nameLower.includes('unplugged') || nameLower.includes('mic')) {
      iconName = 'mic';
    } else if (nameLower.includes('wedding') || nameLower.includes('celebration') || nameLower.includes('party') || nameLower.includes('gig')) {
      iconName = 'celebration';
    } else if (nameLower.includes('jazz') || nameLower.includes('piano') || nameLower.includes('blues')) {
      iconName = 'piano';
    } else if (nameLower.includes('guitar') || nameLower.includes('rock')) {
      iconName = 'album';
    }

    let desc = 'Empty setlist. Add songs to get started.';
    if (setlist.songs && setlist.songs.length > 0) {
      desc = setlist.songs
        .slice(0, 3)
        .map(item => resolveSetlistItemTitle(item))
        .filter(Boolean)
        .join(', ');
      if (setlist.songs.length > 3) {
        desc += ` and ${setlist.songs.length - 3} more`;
      }
      if (!desc) desc = 'Songs in this setlist are no longer in your library.';
    }

    const isOwner = isSetlistOwner(setlist);
    const canDelete = canEditSetlist(setlist);
    const shareMode = getSetlistShareMode(setlist);

    let privacyBadge = '<span class="bento-card-badge private">Private</span>';
    if (!isOwner && shareMode !== 'private') {
      privacyBadge = `<span class="bento-card-badge shared">${shareMode === 'public' ? 'Public' : 'Shared with you'}</span>`;
    } else if (shareMode === 'public') {
      privacyBadge = '<span class="bento-card-badge">Public</span>';
    } else if (shareMode === 'specific') {
      privacyBadge = `<span class="bento-card-badge shared">Shared (${setlist.sharedWith.length})</span>`;
    }

    const shareActionIcon = shareMode === 'public' ? 'lock_open' : (shareMode === 'specific' ? 'share' : 'lock');
    const countLabel = setlist.songs.length === 1 ? '1 Song' : `${setlist.songs.length} Songs`;

    card.innerHTML = `
      <div class="bento-card-header">
        <div class="bento-card-icon">
          <span class="material-symbols-outlined">${iconName}</span>
        </div>
        ${privacyBadge}
      </div>
      <div class="bento-card-body">
        <h4 class="bento-card-title">${escapeHTML(setlist.name)}</h4>
        <p class="bento-card-desc">${escapeHTML(desc)}</p>
      </div>
      <div class="bento-card-footer">
        <div class="bento-card-meta">
          <span class="material-symbols-outlined">list_alt</span>
          <span>${countLabel}</span>
        </div>
        <div class="bento-card-actions">
          ${isOwner ? `
          <button class="bento-card-action-btn toggle-privacy" title="${getSetlistShareTitle(setlist, isOwner)}">
            <span class="material-symbols-outlined" style="font-size: 16px;">
              ${shareActionIcon}
            </span>
          </button>
          ` : ''}
          <button class="bento-card-action-btn export-setlist" title="Export Setlist">
            <span class="material-symbols-outlined" style="font-size: 16px;">download</span>
          </button>
          ${canDelete ? `
          <button class="bento-card-action-btn delete remove-setlist" title="Delete Setlist">
            <span class="material-symbols-outlined" style="font-size: 16px;">delete</span>
          </button>
          ` : ''}
        </div>
      </div>
    `;

    card.addEventListener('click', () => {
      state.activeSetlistId = setlist.id;
      state.activeSetlistSongIndex = null;
      state.activeTab = 'setlists';
      renderSidebar();

      if (setlist.songs && setlist.songs.length > 0) {
        const firstSong = setlist.songs[0];
        const libSong = state.songs.find(s => s.id === firstSong.songId);
        if (libSong) {
          state.currentSongId = libSong.id;
          state.activeSetlistSongIndex = 0;
          state.transposeOffset = firstSong.transposeOffset || 0;
          if (el.transposeVal) {
            const sign = state.transposeOffset > 0 ? '+' : '';
            el.transposeVal.textContent = `${sign}${state.transposeOffset}`;
          }
          renderSongList();
          renderActiveSong();
          showView('song-viewport');
        } else {
          showToast("Song not found in library.");
        }
      } else {
        renderSongList();
        renderActiveSong();
      }
    });

    const privacyBtn = card.querySelector('.toggle-privacy');
    if (privacyBtn) {
      privacyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openShareSetlistModal(setlist.id);
      });
    }

    const exportBtn = card.querySelector('.export-setlist');
    if (exportBtn) {
      exportBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        exportSetlistToFile(setlist);
      });
    }

    const deleteBtn = card.querySelector('.remove-setlist');
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (confirm(`Are you sure you want to delete the setlist "${setlist.name}" permanently?`)) {
          try {
            await dbDeleteSetlist(db, setlist.id);
            state.setlists = state.setlists.filter(s => s.id !== setlist.id);
            if (state.activeSetlistId === setlist.id) {
              state.activeSetlistId = null;
              state.activeSetlistSongIndex = null;
            }
            showToast("Setlist deleted.");
            renderToolbarSetlistSelect();
            renderSidebar();
            renderSetlistsDashboard();
          } catch (err) {
            console.error(err);
            showToast("Failed to delete setlist.");
          }
        }
      });
    }

    gridContainer.appendChild(card);
  });

  if (state.currentUser && !state.currentUser.isAnonymous) {
    const placeholder = document.createElement('div');
    placeholder.className = 'bento-card placeholder';
    placeholder.innerHTML = `
      <div class="bento-card-placeholder-icon">
        <span class="material-symbols-outlined" style="font-size: 24px;">add</span>
      </div>
      <span class="bento-card-placeholder-text">New Performance Set</span>
    `;
    placeholder.addEventListener('click', () => {
      if (el.newSetlistBtn) el.newSetlistBtn.click();
    });
    gridContainer.appendChild(placeholder);
  }
}
