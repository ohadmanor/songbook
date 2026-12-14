/**
 * musicxml-renderer.js
 * OSMD engraving registry, ResizeObserver re-layout, memoized transposition,
 * and MusicXML attachment export.
 */

const activeMusicXMLRenders = [];

function disposeDetachedMusicXMLRenders() {
  for (let i = activeMusicXMLRenders.length - 1; i >= 0; i--) {
    const entry = activeMusicXMLRenders[i];
    if (entry.container.isConnected) continue;

    clearTimeout(entry.timer);
    try { entry.observer.disconnect(); } catch (e) { /* already gone */ }
    try { entry.osmd.clear(); } catch (e) { /* already cleared */ }
    activeMusicXMLRenders.splice(i, 1);
  }
}

const transposedMusicXMLCache = new Map();
const TRANSPOSED_MUSICXML_CACHE_MAX = 12;

async function getRenderableMusicXML(dataUrl, semitones) {
  const key = `${semitones}\u0000${dataUrl}`;
  if (transposedMusicXMLCache.has(key)) return transposedMusicXMLCache.get(key);

  let xml = (await window.MusicXMLTools.decodeAttachment(dataUrl)).xml;
  if (semitones) xml = window.MusicXMLTools.transpose(xml, semitones);
  if (!/^\s*<\?xml/.test(xml)) xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + xml;

  if (transposedMusicXMLCache.size >= TRANSPOSED_MUSICXML_CACHE_MAX) {
    transposedMusicXMLCache.delete(transposedMusicXMLCache.keys().next().value);
  }
  transposedMusicXMLCache.set(key, xml);
  return xml;
}

async function exportMusicXMLAttachment(dataUrl, baseName) {
  try {
    const { bytes, wasCompressed } = await window.MusicXMLTools.decodeAttachment(dataUrl);
    const name = String(baseName || '')
      .replace(/\.(mxl|musicxml|xml)$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '_')
      .trim() || 'score';
    const blob = new Blob([bytes], {
      type: wasCompressed ? 'application/vnd.recordare.musicxml' : 'application/vnd.recordare.musicxml+xml'
    });
    downloadBlob(`${name}.${wasCompressed ? 'mxl' : 'musicxml'}`, blob);
  } catch (e) {
    console.error("MusicXML export failed:", e);
    showToast("Could not export this MusicXML attachment.");
  }
}

function buildMusicXMLExportButton(dataUrl, baseName) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'musicxml-export-btn';
  btn.title = 'Export MusicXML';
  const icon = document.createElement('span');
  icon.className = 'material-symbols-outlined';
  icon.textContent = 'download';
  btn.appendChild(icon);
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    exportMusicXMLAttachment(dataUrl, baseName);
  });
  return btn;
}

async function renderPendingMusicXMLs() {
  disposeDetachedMusicXMLRenders();

  if (!window.pendingMusicXMLRenders || window.pendingMusicXMLRenders.length === 0) return;

  const items = window.pendingMusicXMLRenders;
  window.pendingMusicXMLRenders = [];

  for (const item of items) {
    try {
      if (!window.opensheetmusicdisplay) {
        console.error("OSMD library not loaded.");
        continue;
      }

      const canvas = document.createElement('div');
      canvas.className = 'song-musicxml-canvas';
      item.container.appendChild(canvas);

      const osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay(canvas, {
        autoResize: false,
        backend: "svg",
        drawTitle: false,
        drawSubtitle: false,
        drawComposer: false,
        drawLyricist: false,
        drawPartNames: false,
        drawPartAbbreviations: false,
        alignRests: 1
      });

      if (osmd.rules) {
        osmd.rules.PageTopMargin = 0.5;
        osmd.rules.PageBottomMargin = 0.5;
        osmd.rules.PageLeftMargin = 0.5;
        osmd.rules.PageRightMargin = 0.5;
        osmd.rules.AutoGenerateMultipleRestMeasuresFromRestMeasures = false;
        osmd.rules.RenderMultipleRestMeasures = false;
      }

      let loadData = item.data;
      if (typeof loadData === 'string' && loadData.startsWith("data:")) {
        loadData = await getRenderableMusicXML(loadData, item.transpose || 0);
      }

      await osmd.load(loadData);
      osmd.render();

      if (item.exportName) {
        item.container.classList.add('has-export');
        item.container.appendChild(buildMusicXMLExportButton(item.data, item.exportName));
      }

      const entry = {
        container: item.container,
        osmd: osmd,
        observer: null,
        timer: 0,
        lastWidth: item.container.clientWidth,
        onRendered: typeof item.onRendered === 'function' ? item.onRendered : null
      };
      entry.observer = new ResizeObserver(() => {
        const width = entry.container.clientWidth;
        if (!width || width === entry.lastWidth || !entry.container.isConnected) return;
        entry.lastWidth = width;

        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          try {
            entry.osmd.render();
            if (entry.onRendered) entry.onRendered(entry.osmd, entry.container);
          } catch (err) {
            console.error("MusicXML re-layout failed:", err);
          }
        }, 150);
      });
      entry.observer.observe(entry.container);
      activeMusicXMLRenders.push(entry);

      if (entry.onRendered) {
        try {
          entry.onRendered(osmd, item.container);
        } catch (err) {
          console.error("MusicXML render callback failed:", err);
        }
      }
    } catch (e) {
      console.error("Failed to render MusicXML:", e);
      item.container.innerHTML = '<div style="color:red; padding: 10px;">Failed to render MusicXML</div>';
    }
  }
}
