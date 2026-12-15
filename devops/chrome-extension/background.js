/**
 * Service worker of the Songbook Key Shift extension.
 *
 * Content scripts only reach pages that load after the extension is added. So
 * that someone who adds it from the app's own link hears the next key change
 * without reloading, a fresh install also starts the helper in the YouTube
 * players of Songbook tabs that are already open; the helper announces itself
 * and the app sends it the current key.
 *
 * Updates skip this: the previous version's helper keeps running in open
 * players (it needs nothing from the extension), and the new one takes over on
 * the next page load.
 */
'use strict';

const contentScript = chrome.runtime.getManifest().content_scripts[0];

// App tabs are the host permissions that are not YouTube players.
function appTabPatterns() {
  const players = new Set(contentScript.matches);
  return (chrome.runtime.getManifest().host_permissions || []).filter((p) => !players.has(p));
}

// Enough of Chrome's match-pattern rules for the patterns in manifest.json:
// a scheme, an exact host (any port), and a path where '*' matches anything.
function matchesPattern(href, pattern) {
  const parts = /^(https?):\/\/([^/]+)(\/.*)$/.exec(pattern);
  let url;
  try {
    url = new URL(href);
  } catch (e) {
    return false;
  }
  if (!parts || url.protocol !== parts[1] + ':' || url.hostname !== parts[2]) return false;
  const path = parts[3].split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp('^' + path + '$').test(url.pathname + url.search);
}

async function startInTab(tabId) {
  // Find the player frames first, so the helper runs only where its content
  // script would have run.
  const frames = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => location.href
  });
  const frameIds = frames
    .filter((f) => contentScript.matches.some((p) => matchesPattern(f.result, p)))
    .map((f) => f.frameId);
  if (frameIds.length) {
    await chrome.scripting.executeScript({ target: { tabId, frameIds }, files: contentScript.js });
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason !== chrome.runtime.OnInstalledReason.INSTALL) return;
  const tabs = await chrome.tabs.query({ url: appTabPatterns() });
  await Promise.all(tabs.map((tab) => {
    // A discarded tab reloads when it is next shown, and gets the content script then.
    if (tab.discarded) return null;
    // A tab closed or navigating meanwhile gets the content script on its next load.
    return startInTab(tab.id).catch(() => {});
  }));
});
