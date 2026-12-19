/**
 * state.js
 * Firebase configuration, global application state, safeStorage, DOM element cache,
 * and shared UI/formatting utilities.
 */

const firebaseConfig = {
  apiKey: "AIzaSyDaEId8GIcA958I3EYRTomdfFDkTyXU-Co",
  authDomain: "songbookchordsandlyrics.firebaseapp.com",
  projectId: "songbookchordsandlyrics",
  storageBucket: "songbookchordsandlyrics.firebasestorage.app",
  messagingSenderId: "821402914518",
  appId: "1:821402914518:web:9344781fdb4d8d2a0dc377",
  measurementId: "G-ZF1D9MSS3H"
};

let dbFirestore = null;
if (typeof firebase !== 'undefined') {
  const _origWarn = console.warn.bind(console);
  console.warn = function(...args) {
    const msg = typeof args[0] === 'string' ? args[0] : (args[1] && typeof args[1] === 'string' ? args[1] : '');
    if (msg.includes('enableIndexedDbPersistence() will be deprecated')) return;
    _origWarn.apply(console, args);
  };

  firebase.initializeApp(firebaseConfig);
  dbFirestore = firebase.firestore();
  dbFirestore.enablePersistence().catch((err) => {
    if (err.code !== 'failed-precondition' && err.code !== 'unimplemented') {
      console.warn("Firestore persistence error:", err);
    }
  });
}

let state = {
  currentUser: null,
  songs: [],
  filteredSongs: [],
  favorites: [],
  songSortOrder: 'name-en-he',
  currentSongId: null,
  transposeOffset: 0,
  fontSize: 1.0,
  scrollSpeed: 5,
  isScrolling: false,
  scrollAccumulator: 0,
  lastSetScrollTop: 0,
  preferFlats: false,
  theme: 'light',
  wakeLock: null,
  activeTooltipChord: null,
  instrument: 'guitar',
  hoveredChordElement: null,

  setlists: [],
  knownUsers: [],
  activeTab: 'songs',
  activeSetlistId: null,
  activeSetlistSongIndex: null,
  setlistSearchIndex: -1,
  setlistSearchSongs: [],

  metroBpm: 120,
  metroBeats: 4,
  metroMode: 'off',
  metroBeatCounter: 0,
  metroIntervalId: null,
  isFullscreen: false,

  youtubeActiveSongId: null,
  youtubeDockOpen: false,
  youtubeDockMode: 'mini'
};

const safeStorage = {
  getItem(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (e) {
      console.warn("Storage access denied:", e);
      return null;
    }
  },
  setItem(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (e) {
      console.warn("Storage write denied:", e);
    }
  },
  removeItem(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (e) {
      console.warn("Storage remove denied:", e);
    }
  }
};
const localStorage = safeStorage;

let db = null;

const el = {
  sidebar: document.getElementById('sidebar'),
  songList: document.getElementById('song-list'),
  searchInput: document.getElementById('search-input'),
  songSortBtn: document.getElementById('song-sort-btn'),
  songSortPopup: document.getElementById('song-sort-popup'),
  toolbarSearchInput: document.getElementById('toolbar-search-input'),
  toolbarSearchDropdown: document.getElementById('toolbar-search-dropdown'),
  showSidebarBtn: document.getElementById('show-sidebar-btn'),
  hideSidebarBtn: document.getElementById('hide-sidebar-btn'),
  wakeLockBtn: document.getElementById('wake-lock-btn'),
  wakelockIndicator: document.getElementById('wakelock-indicator'),
  fontDecBtn: document.getElementById('font-dec-btn'),
  fontIncBtn: document.getElementById('font-inc-btn'),
  fontSizeVal: document.getElementById('font-size-val'),
  transposeDecBtn: document.getElementById('transpose-dec-btn'),
  transposeIncBtn: document.getElementById('transpose-inc-btn'),
  transposeVal: document.getElementById('transpose-val'),
  enharmonicToggleBtn: document.getElementById('enharmonic-toggle-btn'),
  scrollToggleBtn: document.getElementById('scroll-toggle-btn'),
  scrollSpeedDecBtn: document.getElementById('scroll-speed-dec-btn'),
  scrollSpeedIncBtn: document.getElementById('scroll-speed-inc-btn'),
  scrollSpeedVal: document.getElementById('scroll-speed-val'),
  instrumentSelect: document.getElementById('instrument-select'),
  themeSelect: document.getElementById('theme-select'),
  songViewport: document.getElementById('song-viewport'),
  songDisplayArea: document.getElementById('song-display-area'),
  chordTooltip: document.getElementById('chord-tooltip'),
  toastNotify: document.getElementById('toast-notify'),
  maximizeBtn: document.getElementById('maximize-btn'),
  restoreBtn: document.getElementById('restore-btn'),
  fullscreenControls: document.getElementById('fullscreen-controls'),
  fullscreenScrollToggleBtn: document.getElementById('fullscreen-scroll-toggle-btn'),
  fullscreenScrollSpeedDecBtn: document.getElementById('fullscreen-scroll-speed-dec-btn'),
  fullscreenScrollSpeedIncBtn: document.getElementById('fullscreen-scroll-speed-inc-btn'),
  fullscreenScrollSpeedVal: document.getElementById('fullscreen-scroll-speed-val'),

  tabSongsBtn: document.getElementById('tab-songs-btn'),
  tabSetlistsBtn: document.getElementById('tab-setlists-btn'),
  setlistList: document.getElementById('setlist-list'),
  setlistEditor: document.getElementById('setlist-editor'),
  setlistBackBtn: document.getElementById('setlist-back-btn'),
  setlistNameInput: document.getElementById('setlist-name-input'),
  setlistDeleteBtn: document.getElementById('setlist-delete-btn'),
  setlistAddSongSearch: document.getElementById('setlist-add-song-search'),
  setlistAddSongDropdown: document.getElementById('setlist-add-song-dropdown'),
  setlistSongsContainer: document.getElementById('setlist-songs-container'),
  songsFooter: document.getElementById('songs-footer'),
  setlistsFooter: document.getElementById('setlists-footer'),
  newSetlistBtn: document.getElementById('new-setlist-btn'),
  mainImportSetlistBtn: document.getElementById('main-import-setlist-btn'),
  setlistExportBtn: document.getElementById('setlist-export-btn'),
  setlistImportBtn: document.getElementById('setlist-import-btn'),
  setlistsImportFile: document.getElementById('setlists-import-file'),
  searchContainer: document.getElementById('search-container'),
  toolbarSetlistSelect: document.getElementById('toolbar-setlist-select'),

  metroLed: document.getElementById('metro-led'),
  metroToggleBtn: document.getElementById('metro-toggle-btn'),
  metroBpmDecBtn: document.getElementById('metro-bpm-dec-btn'),
  metroBpmVal: document.getElementById('metro-bpm-val'),
  metroBpmIncBtn: document.getElementById('metro-bpm-inc-btn'),
  metroBeatsSelect: document.getElementById('metro-beats-select'),

  newSongBtn: document.getElementById('new-song-btn'),
  songModal: document.getElementById('song-editor-view'),
  closeModalBtn: document.getElementById('close-modal-btn'),
  cancelModalBtn: document.getElementById('cancel-modal-btn'),
  saveSongBtn: document.getElementById('save-song-btn'),
  deleteSongBtn: document.getElementById('delete-song-btn'),
  deleteSongBtnText: document.getElementById('delete-song-btn-text'),
  modalTitle: document.getElementById('modal-title'),
  editSongId: document.getElementById('edit-song-id'),
  formTitle: document.getElementById('form-title'),
  formArtist: document.getElementById('form-artist'),
  formKey: document.getElementById('form-key'),
  formBpm: document.getElementById('form-bpm'),
  formRtl: document.getElementById('form-rtl'),
  formYoutubeUrl: document.getElementById('form-youtube-url'),
  youtubeUrlStatus: document.getElementById('youtube-url-status'),
  youtubeDock: document.getElementById('youtube-player-dock'),
  formText: document.getElementById('form-text'),
  remarksGroup: document.getElementById('remarks-group'),
  formRemarks: document.getElementById('form-remarks'),
  importDocxGroup: document.getElementById('import-docx-group'),
  formImportFile: document.getElementById('form-import-file'),
  formImportJson: document.getElementById('form-import-json'),
  importStatus: document.getElementById('import-status'),
  mainToolbar: document.getElementById('main-toolbar'),
  editorBackBtn: document.getElementById('editor-back-btn'),
  editorPreviewToggleBtn: document.getElementById('editor-preview-toggle-btn'),
  editorBoldBtn: document.getElementById('editor-format-bold-btn'),
  editorHighlightGreenBtn: document.getElementById('editor-format-green-btn'),
  editorHighlightBtn: document.getElementById('editor-format-yellow-btn'),
  saveSongBtnText: document.getElementById('save-song-btn-text'),
  editorPreviewDisplay: document.getElementById('editor-preview-display'),
  editorXmlInput: document.getElementById('editor-xml-input'),
  editorImportXmlBtn: document.getElementById('editor-import-xml-btn'),
  editorMediaPreviewContainer: document.getElementById('editor-media-preview-container'),
  exportDbBtn: document.getElementById('export-db-btn'),
  restoreBackupBtn: document.getElementById('restore-backup-btn'),
  restoreConfirmModal: document.getElementById('restore-confirm-modal'),
  closeRestoreModalBtn: document.getElementById('close-restore-modal-btn'),
  cancelRestoreModalBtn: document.getElementById('cancel-restore-modal-btn'),
  confirmRestoreBtn: document.getElementById('confirm-restore-btn'),
  restoreFileInput: document.getElementById('restore-file-input'),
  restoreFilename: document.getElementById('restore-filename'),
  restoreAddedCount: document.getElementById('restore-added-count'),
  restoreModifiedCount: document.getElementById('restore-modified-count'),
  restoreDeletedCount: document.getElementById('restore-deleted-count'),
  restoreChangelogDetails: document.getElementById('restore-changelog-details'),
  mobileSettingsBtn: document.getElementById('mobile-settings-btn'),
  closeSettingsBtn: document.getElementById('close-settings-btn'),
  toolbarActions: document.getElementById('toolbar-actions'),
  bottomSheetBackdrop: document.getElementById('bottom-sheet-backdrop'),
  dashboardNewSetlistBtn: document.getElementById('dashboard-new-setlist-btn'),
  dashboardJammingBtn: document.getElementById('dashboard-jamming-btn'),
  dashboardImportSetlistBtn: document.getElementById('dashboard-import-setlist-btn')
};

const authContainer = document.querySelector('.auth-container');
const loginBtn = document.getElementById('login-btn');
const logoutBtn = document.getElementById('logout-btn');
const userInfo = document.getElementById('user-info');
const userName = document.getElementById('user-name');
const userAvatar = document.getElementById('user-avatar');
const shareSongGroup = document.getElementById('share-song-group');
const formShare = document.getElementById('form-share');
const shareSetlistGroup = document.getElementById('share-setlist-group');
const setlistShareBtn = document.getElementById('setlist-share-btn');

let scrollAnimationId = null;
let lastScrollTime = 0;

function showToast(message) {
  el.toastNotify.textContent = message;
  el.toastNotify.classList.add('active');
  setTimeout(() => el.toastNotify.classList.remove('active'), 2500);
}

function escapeHTML(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return hash.toString();
}

function downloadTextFile(filename, content) {
  downloadBlob(filename, new Blob([content], { type: 'text/plain;charset=utf-8' }));
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const downloadAnchor = document.createElement('a');
  downloadAnchor.setAttribute("href", url);
  downloadAnchor.setAttribute("download", filename);
  document.body.appendChild(downloadAnchor);
  downloadAnchor.click();
  downloadAnchor.remove();
  URL.revokeObjectURL(url);
}

function toggleFullscreen(enable) {
  state.isFullscreen = enable;
  const appContainer = document.querySelector('.app-container');
  if (enable) {
    appContainer.classList.add('fullscreen');
    const inSetlistMode = state.activeSetlistId && state.activeSetlistSongIndex !== null;
    if (el.fullscreenControls && !inSetlistMode) {
      el.fullscreenControls.style.display = 'flex';
    }
  } else {
    appContainer.classList.remove('fullscreen');
    if (el.fullscreenControls) el.fullscreenControls.style.display = 'none';
  }
}

function showView(viewId) {
  const views = {
    'song-viewport': document.getElementById('song-viewport'),
    'setlists-dashboard-view': document.getElementById('setlists-dashboard-view'),
    'song-editor-view': document.getElementById('song-editor-view')
  };

  for (const [id, element] of Object.entries(views)) {
    if (element) {
      element.style.display = id === viewId ? 'block' : 'none';
    }
  }

  if (el.mainToolbar) {
    el.mainToolbar.style.display = (viewId === 'song-viewport') ? 'flex' : 'none';
  }
  if (viewId !== 'song-viewport' && typeof closeYouTubeDock === 'function' && state.youtubeDockOpen) {
    closeYouTubeDock();
  }
}
