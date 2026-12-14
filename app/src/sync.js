/**
 * sync.js
 * Firebase Auth (Web + Android Native Google Sign-In bridge) and Firestore realtime sync.
 */

let unsubscribeSongs = null;
let unsubscribeSetlists = null;
let unsubscribeFavorites = null;

function initAuthAndSync() {
  if (typeof firebase !== 'undefined') {
    try {
      firebase.auth().onAuthStateChanged((user) => {
        if (user) {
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
      if (typeof AndroidApp !== 'undefined' && AndroidApp.startGoogleSignIn) {
        AndroidApp.startGoogleSignIn();
      } else if (typeof firebase !== 'undefined' && firebase.auth) {
        const provider = new firebase.auth.GoogleAuthProvider();
        firebase.auth().signInWithPopup(provider).catch(console.error);
      } else {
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
    if (typeof firebase !== 'undefined' && firebase.auth) {
      const credential = firebase.auth.GoogleAuthProvider.credential(idToken);
      firebase.auth().signInWithCredential(credential).catch(err => {
        console.error("Firebase Auth failed with native token:", err);
        if (typeof AndroidApp !== 'undefined' && AndroidApp.showToast) {
          AndroidApp.showToast("Login Failed: " + err.message);
        } else {
          alert("Login Failed: " + err.message);
        }
      });
    } else {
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

  if (state.currentUser.isAnonymous) {
    state.favorites = [];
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

    const setlistsRef = dbFirestore.collection('setlists');

    let ownedSetlists = [];
    let sharedSetlists = [];

    const updateState = () => {
      const map = new Map();
      ownedSetlists.forEach(s => map.set(s.id, s));
      sharedSetlists.forEach(s => map.set(s.id, s));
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

    unsubscribeSetlists = () => {
      unsubOwned();
      unsubShared();
    };
  }
}
