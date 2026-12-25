/**
 * Self-checking unit tests for YouTube playback controls in app/src/youtube-player.js.
 *
 *   node app/test/youtube-player.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ytJsPath = path.join(__dirname, '..', 'src', 'youtube-player.js');
const ytSource = fs.readFileSync(ytJsPath, 'utf8');

function makeElement(id, extra = {}) {
  const listeners = {};
  const styleProps = {};
  return {
    id,
    textContent: '',
    value: '0',
    max: '0',
    disabled: false,
    checked: false,
    hidden: false,
    dataset: {},
    classList: {
      _set: new Set(),
      toggle(cls, force) {
        if (force === undefined) {
          if (this._set.has(cls)) this._set.delete(cls);
          else this._set.add(cls);
        } else if (force) {
          this._set.add(cls);
        } else {
          this._set.delete(cls);
        }
      },
      contains(cls) { return this._set.has(cls); }
    },
    style: {
      setProperty(k, v) { styleProps[k] = v; },
      getPropertyValue(k) { return styleProps[k] || ''; }
    },
    setAttribute() {},
    addEventListener(type, fn) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    dispatch(type) {
      (listeners[type] || []).forEach(fn => fn({ target: this }));
    },
    ...extra
  };
}

const elements = {
  'yt-playpause-btn': makeElement('yt-playpause-btn'),
  'yt-restart-btn': makeElement('yt-restart-btn'),
  'yt-rewind-btn': makeElement('yt-rewind-btn'),
  'yt-forward-btn': makeElement('yt-forward-btn'),
  'yt-seek-bar': makeElement('yt-seek-bar'),
  'yt-time-readout': makeElement('yt-time-readout'),
  'yt-duration-readout': makeElement('yt-duration-readout'),
  'yt-speed-btn': makeElement('yt-speed-btn'),
  'yt-expand-btn': makeElement('yt-expand-btn'),
  'yt-close-btn': makeElement('yt-close-btn'),
  'yt-sync-scroll': makeElement('yt-sync-scroll'),
  'yt-iframe-target': makeElement('yt-iframe-target'),
  'yt-dock-title': makeElement('yt-dock-title'),
  'yt-dock-status': makeElement('yt-dock-status'),
  'yt-key-badge': makeElement('yt-key-badge'),
  'yt-key-note': makeElement('yt-key-note'),
  'youtube-player-dock': makeElement('youtube-player-dock')
};

const songViewport = { scrollTop: 420 };

let mockCurrentTime = 50;
let mockDuration = 180;
let mockPlayerState = 1; // PLAYING
const calls = [];

const mockYTPlayer = {
  getCurrentTime: () => mockCurrentTime,
  getDuration: () => mockDuration,
  getPlayerState: () => mockPlayerState,
  seekTo: (sec, allowSeekAhead) => {
    calls.push(['seekTo', sec, allowSeekAhead]);
    mockCurrentTime = sec;
  },
  playVideo: () => {
    calls.push(['playVideo']);
    mockPlayerState = 1;
  },
  pauseVideo: () => {
    calls.push(['pauseVideo']);
    mockPlayerState = 2;
  },
  setPlaybackRate: (r) => calls.push(['setPlaybackRate', r]),
  loadVideoById: (opts) => calls.push(['loadVideoById', opts]),
  cueVideoById: (opts) => calls.push(['cueVideoById', opts])
};

let capturedOnReady = null;
let capturedOnStateChange = null;

const sandbox = {
  console,
  Date,
  Math,
  Number,
  String,
  Boolean,
  Array,
  Object,
  RegExp,
  URL,
  parseInt,
  setInterval: () => 1,
  clearInterval: () => {},
  setTimeout: (fn) => fn(),
  navigator: { onLine: true },
  window: {
    location: { protocol: 'https:', origin: 'https://example.com' },
    addEventListener: () => {},
    YT: {
      PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 },
      Player: function(_id, cfg) {
        capturedOnReady = cfg.events.onReady;
        capturedOnStateChange = cfg.events.onStateChange;
        return mockYTPlayer;
      }
    }
  },
  document: {
    getElementById: (id) => elements[id] || null,
    createElement: () => ({}),
    head: { appendChild: () => {} }
  },
  el: {
    youtubeDock: elements['youtube-player-dock'],
    songViewport
  },
  state: {
    youtubeDockOpen: false,
    youtubeDockMode: 'mini',
    youtubeActiveSongId: null,
    transposeOffset: 0,
    isScrolling: false,
    scrollAccumulator: 420,
    lastSetScrollTop: 420
  },
  showToast: () => {}
};

vm.runInNewContext(ytSource, sandbox, { filename: 'youtube-player.js' });

let failures = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`}`);
  if (!ok) failures++;
}

async function run() {
  sandbox.initYouTubeDockListeners();
  sandbox.openYouTubeDock({ id: 's1', title: 'Test Song', youtubeUrl: 'https://youtu.be/dQw4w9WgXcQ?t=15' }, false);
  await Promise.resolve();
  capturedOnReady({ target: mockYTPlayer });

  // 1. Duration & seek bar initialized on ready
  check('duration readout populated on ready', elements['yt-duration-readout'].textContent, '03:00');
  check('seek bar max populated on ready', elements['yt-seek-bar'].max, '180');
  check('seek bar enabled on ready', elements['yt-seek-bar'].disabled, false);

  // 2. Rewind 10s
  calls.length = 0;
  mockCurrentTime = 50;
  elements['yt-rewind-btn'].dispatch('click');
  check('rewind seeks back 10 seconds', calls, [['seekTo', 40, true]]);
  check('rewind updates time readout immediately', elements['yt-time-readout'].textContent, '00:40');

  // 3. Rewind clamps at 0
  calls.length = 0;
  mockCurrentTime = 4;
  elements['yt-rewind-btn'].dispatch('click');
  check('rewind clamps at 0 seconds', calls, [['seekTo', 0, true]]);

  // 4. Forward 10s
  calls.length = 0;
  mockCurrentTime = 50;
  elements['yt-forward-btn'].dispatch('click');
  check('forward seeks ahead 10 seconds', calls, [['seekTo', 60, true]]);
  check('forward updates time readout immediately', elements['yt-time-readout'].textContent, '01:00');

  // 5. Forward clamps at duration
  calls.length = 0;
  mockCurrentTime = 175;
  elements['yt-forward-btn'].dispatch('click');
  check('forward clamps at video duration', calls, [['seekTo', 180, true]]);

  // 6. Start Over respects song startSeconds (?t=15) and resets scroll when sync enabled
  calls.length = 0;
  mockCurrentTime = 95;
  mockPlayerState = 0; // ENDED
  elements['yt-sync-scroll'].checked = true;
  songViewport.scrollTop = 420;
  elements['yt-restart-btn'].dispatch('click');
  check('start over seeks to startSeconds and plays when ended', calls, [['seekTo', 15, true], ['playVideo']]);
  check('start over resets song scroll when sync auto-scroll is enabled', songViewport.scrollTop, 0);

  // 7. Seek bar drag & release
  calls.length = 0;
  elements['yt-seek-bar'].value = '120';
  elements['yt-seek-bar'].dispatch('input');
  check('seek bar input previews time without calling seekTo yet', [elements['yt-time-readout'].textContent, calls.length], ['02:00', 0]);
  elements['yt-seek-bar'].dispatch('change');
  check('seek bar change seeks to selected timestamp', calls, [['seekTo', 120, true]]);

  if (failures > 0) {
    console.error(`\n${failures} test(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll youtube-player tests passed.');
}

run();
