/**
 * db.js
 * IndexedDB storage helpers for songs, setlists, and pre-restore backups.
 */

const DB_NAME = 'SongbookDB';
const DB_VERSION = 3;
const STORE_NAME = 'songs';
const SETLIST_STORE_NAME = 'setlists';

function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);

    request.onupgradeneeded = (event) => {
      const dbInstance = event.target.result;
      if (!dbInstance.objectStoreNames.contains(STORE_NAME)) {
        dbInstance.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
      if (!dbInstance.objectStoreNames.contains(SETLIST_STORE_NAME)) {
        dbInstance.createObjectStore(SETLIST_STORE_NAME, { keyPath: 'id' });
      }
      if (!dbInstance.objectStoreNames.contains('pre_restore')) {
        dbInstance.createObjectStore('pre_restore', { keyPath: 'id' });
      }
    };
  });
}

function dbGetAllSetlists(dbInstance) {
  return new Promise((resolve, reject) => {
    if (!dbInstance) {
      resolve([]);
      return;
    }
    const transaction = dbInstance.transaction(SETLIST_STORE_NAME, 'readonly');
    const store = transaction.objectStore(SETLIST_STORE_NAME);
    const request = store.getAll();

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function dbPutSetlist(dbInstance, setlist) {
  if (state.currentUser && !state.currentUser.isAnonymous && typeof dbFirestore !== 'undefined' && dbFirestore) {
    if (setlist.ownerId === undefined) setlist.ownerId = state.currentUser.uid;
    if (setlist.isShared === undefined) setlist.isShared = false;
    if (!Array.isArray(setlist.sharedWith)) setlist.sharedWith = [];
    await dbFirestore.collection('setlists').doc(setlist.id).set(setlist);
  } else {
    return new Promise((resolve, reject) => {
      if (!dbInstance) { resolve(); return; }
      const transaction = dbInstance.transaction(SETLIST_STORE_NAME, 'readwrite');
      const store = transaction.objectStore(SETLIST_STORE_NAME);
      const request = store.put(setlist);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }
}

async function dbDeleteSetlist(dbInstance, id) {
  if (state.currentUser && !state.currentUser.isAnonymous && typeof dbFirestore !== 'undefined' && dbFirestore) {
    await dbFirestore.collection('setlists').doc(id).delete();
  } else {
    return new Promise((resolve, reject) => {
      if (!dbInstance) { resolve(); return; }
      const transaction = dbInstance.transaction(SETLIST_STORE_NAME, 'readwrite');
      const store = transaction.objectStore(SETLIST_STORE_NAME);
      const request = store.delete(id);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }
}

function dbGetAllSongs(dbInstance) {
  return new Promise((resolve, reject) => {
    const transaction = dbInstance.transaction(STORE_NAME, 'readonly');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.getAll();

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function dbPutSongs(dbInstance, songsList) {
  return new Promise((resolve, reject) => {
    const transaction = dbInstance.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);

    songsList.forEach(song => store.put(song));

    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

function dbPutSong(dbInstance, song) {
  return new Promise((resolve, reject) => {
    const transaction = dbInstance.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.put(song);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

function dbDeleteSong(dbInstance, id) {
  return new Promise((resolve, reject) => {
    const transaction = dbInstance.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.delete(id);

    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
