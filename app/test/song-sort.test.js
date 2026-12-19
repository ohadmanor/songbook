/**
 * Self-checking unit tests for song list sorting in app/src/main.js.
 *
 *   node app/test/song-sort.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const mainJsPath = path.join(__dirname, '..', 'src', 'main.js');
const mainSource = fs.readFileSync(mainJsPath, 'utf8');

const sandbox = {
  console,
  Date,
  Math,
  Number,
  String,
  Boolean,
  Array,
  Object,
  Map,
  Set,
  RegExp,
  JSON,
  parseInt,
  parseFloat,
  isNaN,
  window: { addEventListener: () => {} },
  document: { addEventListener: () => {}, getElementById: () => null, querySelector: () => null },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  el: {},
  state: {
    songs: [],
    filteredSongs: [],
    favorites: [],
    songSortOrder: 'name-en-he',
    currentUser: null,
    knownUsers: []
  }
};

vm.runInNewContext(mainSource, sandbox, { filename: 'main.js' });

let failures = 0;

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`}`);
  if (!ok) failures++;
}

function runSort(order, songs, opts = {}) {
  sandbox.state.songs = songs.map(s => ({ ...s }));
  sandbox.state.filteredSongs = songs.map(s => ({ ...s }));
  sandbox.state.favorites = opts.favorites || [];
  sandbox.state.currentUser = opts.currentUser || null;
  sandbox.state.knownUsers = opts.knownUsers || [];
  sandbox.state.songSortOrder = order;
  sandbox.sortSongs();
  return sandbox.state.songs.map(s => s.id);
}

// 1. Name: EN first, HE last
{
  const songs = [
    { id: 'he2', title: 'שלום', isRTL: true },
    { id: 'en2', title: 'Yesterday', isRTL: false },
    { id: 'he1', title: 'אהבה', isRTL: true },
    { id: 'en1', title: 'Across The Universe', isRTL: false },
    { id: 'num_he', title: '1984', isRTL: true },
    { id: 'num_en', title: '1979', isRTL: false }
  ];
  check(
    'name-en-he places English before Hebrew alphabetically',
    runSort('name-en-he', songs),
    ['num_en', 'en1', 'en2', 'num_he', 'he1', 'he2']
  );
}

// 2. Name: HE first, EN last
{
  const songs = [
    { id: 'en1', title: 'Across The Universe', isRTL: false },
    { id: 'he2', title: 'שלום', isRTL: true },
    { id: 'en2', title: 'Yesterday', isRTL: false },
    { id: 'he1', title: 'אהבה', isRTL: true },
    { id: 'mixed_he', title: '123 בוקר', isRTL: true }
  ];
  check(
    'name-he-en places Hebrew before English alphabetically',
    runSort('name-he-en', songs),
    ['mixed_he', 'he1', 'he2', 'en1', 'en2']
  );
}

// 3. Date of last edit / create (newest first)
{
  const songs = [
    { id: 'legacy_b', title: 'Beta', isRTL: false },
    { id: 'legacy_a', title: 'Alpha', isRTL: false },
    { id: 'custom_1700000000000', title: 'From ID', isRTL: false },
    { id: 'created_only', title: 'Created Only', createdAt: 1710000000000, isRTL: false },
    { id: 'edited_newest', title: 'Edited Newest', createdAt: 1690000000000, updatedAt: 1720000000000, isRTL: false },
    { id: 'firestore_ts', title: 'Firestore TS', updatedAt: { toMillis: () => 1715000000000 }, isRTL: false }
  ];
  check(
    'date sorts newest first using updatedAt > createdAt > custom_<ms> > undated',
    runSort('date', songs),
    ['edited_newest', 'firestore_ts', 'created_only', 'custom_1700000000000', 'legacy_a', 'legacy_b']
  );
}

// 4. By user
{
  const songs = [
    { id: 's_none', title: 'Orphan Song', isRTL: false },
    { id: 's_bob2', title: 'Zebra', ownerId: 'u_bob', isRTL: false },
    { id: 's_alice', title: 'Wonderwall', ownerId: 'u_alice', isRTL: false },
    { id: 's_bob1', title: 'Alpha', ownerId: 'u_bob', isRTL: false },
    { id: 's_denorm', title: 'Charlie Song', ownerId: 'u_charlie', ownerName: 'Charlie', isRTL: false },
    { id: 's_self', title: 'My Song', ownerId: 'u_me', isRTL: false }
  ];
  check(
    'user resolves names via currentUser, knownUsers, ownerName, and places unowned last',
    runSort('user', songs, {
      currentUser: { uid: 'u_me', isAnonymous: false, displayName: 'Aaron' },
      knownUsers: [
        { uid: 'u_alice', displayName: 'Alice' },
        { uid: 'u_bob', displayName: 'Bob' }
      ]
    }),
    ['s_self', 's_alice', 's_bob1', 's_bob2', 's_denorm', 's_none']
  );
}

// 5. Favorites do not override selected sort order
{
  const songs = [
    { id: 'a', title: 'Alpha', updatedAt: 2000, isRTL: false },
    { id: 'b', title: 'שיר', updatedAt: 1000, isRTL: true }
  ];
  check(
    'favorites do not override date sort order',
    runSort('date', songs, { favorites: ['b'] }),
    ['a', 'b']
  );
  check(
    'favorites do not override name-en-he sort order',
    runSort('name-en-he', songs, { favorites: ['b'] }),
    ['a', 'b']
  );
}

if (failures > 0) {
  console.error(`\n${failures} test(s) failed.`);
  process.exit(1);
}
console.log('\nAll song-sort tests passed.');
