/**
 * sync.js
 * Firebase Auth (Web + Android Native Google Sign-In bridge) and Firestore realtime sync.
 */

let unsubscribeSongs = null;
let unsubscribeSetlists = null;
let unsubscribeFavorites = null;
let unsubscribeUsers = null;

// Bump this value whenever all signed-in users should be forced to sign in again.
const AUTH_SESSION_VERSION = '2026-12-19-1';
const AUTH_SESSION_VERSION_KEY = 'authSessionVersion';
let pendingInteractiveLogin = false;

function initAuthAndSync() {
  if (typeof firebase !== 'undefined') {
    try {
      firebase.auth().onAuthStateChanged((user) => {
        if (user) {
          if (!user.isAnonymous) {
            if (pendingInteractiveLogin) {
              pendingInteractiveLogin = false;
              localStorage.setItem(AUTH_SESSION_VERSION_KEY, AUTH_SESSION_VERSION);
            } else if (localStorage.getItem(AUTH_SESSION_VERSION_KEY) !== AUTH_SESSION_VERSION) {
              localStorage.setItem(AUTH_SESSION_VERSION_KEY, AUTH_SESSION_VERSION);
              firebase.auth().signOut().catch(console.error);
              if (typeof AndroidApp !== 'undefined' && AndroidApp.signOut) {
                AndroidApp.signOut();
              }
              if (typeof showToast === 'function') {
                showToast("Session reset — please sign in again.");
              }
              return;
            }
          }

          state.currentUser = user;
          if (!user.isAnonymous) {
            userInfo.style.display = 'flex';
            userName.textContent = user.displayName || 'User';
            userAvatar.src = user.photoURL || '';
            loginBtn.style.display = 'none';
            logoutBtn.style.display = 'none';
            if (el.newSongBtn) el.newSongBtn.style.display = 'block';
            if (el.newSetlistBtn) el.newSetlistBtn.style.display = 'block';
            if (el.dashboardNewSetlistBtn) el.dashboardNewSetlistBtn.style.display = 'flex';
            if (el.dashboardImportSetlistBtn) el.dashboardImportSetlistBtn.style.display = 'flex';
            if (el.dashboardJammingBtn) el.dashboardJammingBtn.style.display = 'flex';
            if (el.exportDbBtn) el.exportDbBtn.style.display = '';
            if (el.restoreBackupBtn) el.restoreBackupBtn.style.display = '';
            if (dbFirestore) {
              dbFirestore.collection('user_profiles').doc(user.uid).set({
                uid: user.uid,
                displayName: user.displayName || '',
                email: user.email || '',
                photoURL: user.photoURL || '',
                lastLoginAt: firebase.firestore.FieldValue.serverTimestamp()
              }, { merge: true }).catch(err => console.warn("Failed to update user profile:", err));
            }
          } else {
            userInfo.style.display = 'none';
            loginBtn.style.display = 'flex';
            logoutBtn.style.display = 'none';
            if (el.newSongBtn) el.newSongBtn.style.display = 'none';
            if (el.newSetlistBtn) el.newSetlistBtn.style.display = 'none';
            if (el.dashboardNewSetlistBtn) el.dashboardNewSetlistBtn.style.display = 'none';
            if (el.dashboardImportSetlistBtn) el.dashboardImportSetlistBtn.style.display = 'none';
            if (el.dashboardJammingBtn) el.dashboardJammingBtn.style.display = 'none';
            if (el.exportDbBtn) el.exportDbBtn.style.display = 'none';
            if (el.restoreBackupBtn) el.restoreBackupBtn.style.display = 'none';
          }
          startRealtimeSync();
        } else {
          firebase.auth().signInAnonymously().catch((err) => {
            console.warn("Firebase anonymous sign-in failed (standard in local file:/// WebView environments):", err);
          });
        }
      });
    } catch (e) {
      console.warn("Firebase Auth error: ", e);
    }
  }

  if (loginBtn) {
    loginBtn.addEventListener('click', () => {
      pendingInteractiveLogin = true;
      if (typeof AndroidApp !== 'undefined' && AndroidApp.startGoogleSignIn) {
        AndroidApp.startGoogleSignIn();
      } else if (typeof firebase !== 'undefined' && firebase.auth) {
        const provider = new firebase.auth.GoogleAuthProvider();
        firebase.auth().signInWithPopup(provider).catch((err) => {
          pendingInteractiveLogin = false;
          console.error(err);
        });
      } else {
        pendingInteractiveLogin = false;
        alert("Authentication is currently unavailable.");
      }
    });
  }

  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
      if (typeof firebase !== 'undefined' && firebase.auth) {
        firebase.auth().signOut();
      }
      if (typeof AndroidApp !== 'undefined' && AndroidApp.signOut) {
        AndroidApp.signOut();
      }
    });
  }

  if (userInfo) {
    userInfo.addEventListener('click', () => {
      if (confirm("Do you want to sign out?")) {
        if (typeof firebase !== 'undefined' && firebase.auth) {
          firebase.auth().signOut();
        }
        if (typeof AndroidApp !== 'undefined' && AndroidApp.signOut) {
          AndroidApp.signOut();
        }
      }
    });
  }

  window.handleNativeGoogleLogin = function(idToken) {
    pendingInteractiveLogin = true;
    if (typeof firebase !== 'undefined' && firebase.auth) {
      const credential = firebase.auth.GoogleAuthProvider.credential(idToken);
      firebase.auth().signInWithCredential(credential).catch(err => {
        pendingInteractiveLogin = false;
        console.error("Firebase Auth failed with native token:", err);
        if (typeof AndroidApp !== 'undefined' && AndroidApp.showToast) {
          AndroidApp.showToast("Login Failed: " + err.message);
        } else {
          alert("Login Failed: " + err.message);
        }
      });
    } else {
      pendingInteractiveLogin = false;
      if (typeof AndroidApp !== 'undefined' && AndroidApp.showToast) {
        AndroidApp.showToast("Login Failed: Firebase is not initialized");
      }
    }
  };
}

function startRealtimeSync() {
  if (!dbFirestore || !state.currentUser) return;
  const uid = state.currentUser.uid;

  if (unsubscribeSongs) unsubscribeSongs();
  unsubscribeSongs = dbFirestore.collection('songs').onSnapshot((snapshot) => {
    let songs = [];
    let deletedCloudSongIds = new Set();
    snapshot.forEach(doc => {
      const data = doc.data();
      if (data.deleted) {
        deletedCloudSongIds.add(data.id);
      } else {
        songs.push(data);
      }
    });

    let defaultSongs = window.defaultSongs || [];
    let deletedSongIds = [];
    try {
      deletedSongIds = JSON.parse(localStorage.getItem('deletedSongIds') || '[]');
    } catch (e) {}
    defaultSongs = defaultSongs.filter(s => !deletedSongIds.includes(s.id) && !deletedCloudSongIds.has(s.id));

    const merged = new Map();
    defaultSongs.forEach(s => merged.set(s.id, s));
    songs.forEach(s => merged.set(s.id, s));

    state.songs = Array.from(merged.values());
    state.filteredSongs = [...state.songs];
    sortSongs();

    if (state.currentSongId && !state.songs.some(s => s.id === state.currentSongId)) {
      state.currentSongId = state.songs.length > 0 ? state.songs[0].id : null;
      if (state.currentSongId) {
        localStorage.setItem('lastViewedSongId', state.currentSongId);
      } else {
        localStorage.removeItem('lastViewedSongId');
      }
    } else if (!state.currentSongId && state.songs.length > 0) {
      const lastViewedId = localStorage.getItem('lastViewedSongId');
      const exists = state.songs.some(s => s.id === lastViewedId);
      state.currentSongId = exists ? lastViewedId : state.songs[0].id;
    }

    renderSongList();
    renderActiveSong();
  });

  if (unsubscribeSetlists) unsubscribeSetlists();
  if (unsubscribeUsers) unsubscribeUsers();

  if (state.currentUser.isAnonymous) {
    state.favorites = [];
    state.knownUsers = [];
    dbGetAllSetlists(db).then(setlists => {
      state.setlists = setlists || [];
      renderToolbarSetlistSelect();
      renderSidebar();
    });
  } else {
    if (unsubscribeFavorites) unsubscribeFavorites();
    unsubscribeFavorites = dbFirestore.collection('users').doc(uid).onSnapshot(doc => {
      state.favorites = doc.data()?.favorites || [];
      sortSongs();
      renderSongList();
    }, (err) => console.error("Favorites sync error:", err));

    unsubscribeUsers = dbFirestore.collection('user_profiles').onSnapshot(snap => {
      const users = [];
      snap.forEach(doc => {
        const data = doc.data();
        if (data && data.uid) users.push(data);
      });
      users.sort((a, b) => {
        const nameA = (a.displayName || a.email || '').toLowerCase();
        const nameB = (b.displayName || b.email || '').toLowerCase();
        return nameA.localeCompare(nameB);
      });
      state.knownUsers = users;
      if (state.songSortOrder === 'user') {
        sortSongs();
        renderSongList();
      }
      const shareModal = document.getElementById('share-setlist-modal');
      if (shareModal && shareModal.classList.contains('active') && typeof renderUserPickerList === 'function') {
        const usersList = document.getElementById('share-setlist-users-list');
        const searchInput = document.getElementById('share-setlist-user-search');
        renderUserPickerList(usersList, searchInput ? searchInput.value : '', shareModalSelectedUids);
      }
    }, (err) => console.error("User profiles sync error:", err));

    const setlistsRef = dbFirestore.collection('setlists');

    let ownedSetlists = [];
    let sharedSetlists = [];
    let sharedWithMeSetlists = [];

    const updateState = () => {
      const map = new Map();
      ownedSetlists.forEach(s => map.set(s.id, s));
      sharedSetlists.forEach(s => map.set(s.id, s));
      sharedWithMeSetlists.forEach(s => map.set(s.id, s));
      state.setlists = Array.from(map.values());
      renderToolbarSetlistSelect();
      renderSidebar();
    };

    const unsubOwned = setlistsRef.where('ownerId', '==', uid).onSnapshot((snap) => {
      ownedSetlists = [];
      snap.forEach(doc => ownedSetlists.push(doc.data()));
      updateState();
    }, (err) => console.error("Owned setlists sync error:", err));

    const unsubShared = setlistsRef.where('isShared', '==', true).onSnapshot((snap) => {
      sharedSetlists = [];
      snap.forEach(doc => sharedSetlists.push(doc.data()));
      updateState();
    }, (err) => console.error("Shared setlists sync error:", err));

    const unsubSharedWithMe = setlistsRef.where('sharedWith', 'array-contains', uid).onSnapshot((snap) => {
      sharedWithMeSetlists = [];
      snap.forEach(doc => sharedWithMeSetlists.push(doc.data()));
      updateState();
    }, (err) => console.error("Shared-with-me setlists sync error:", err));

    unsubscribeSetlists = () => {
      unsubOwned();
      unsubShared();
      unsubSharedWithMe();
    };
  }
}
