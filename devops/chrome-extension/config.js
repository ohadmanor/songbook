/**
 * Pages allowed to drive the key shifter from inside their YouTube player.
 *
 * The extension's content script runs in every YouTube embed on the web; in any
 * embed whose parent page is not listed here, youtube-pitch-frame.js stays
 * silent and changes nothing. Entries are exact origins, or 'scheme://host:*'
 * for any port.
 */
self.__songbookPitchAllowedParents = [
  'https://songbookchordsandlyrics.web.app',
  'https://songbookchordsandlyrics.firebaseapp.com',
  // Local development (devops/tools/server.py serves on 8080).
  'http://localhost:*',
  'http://127.0.0.1:*'
];
