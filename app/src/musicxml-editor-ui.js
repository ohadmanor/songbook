/**
 * musicxml-editor-ui.js
 * Three-tab MusicXML score editor (Notation, Chords & Lyrics, Raw XML).
 */

// MusicXML score editor, opened from an attachment chip. It works on a copy of
// the attachment's XML: nothing reaches state.editorMusicXMLs until "Save to
// song", and the song itself is persisted by the Save Song button as before.
// { index, name, xml, savedXml, editable, previewTimer, tab, selection,
//   history, future, notation }
let musicxmlEditor = null;

// Undo depth. Snapshots are whole XML strings: a 400KB score at 50 deep is
// ~20MB in the worst case, which is the price of an undo that cannot drift.
const MUSICXML_HISTORY_MAX = 50;

function musicxmlEditorEl(id) {
  return document.getElementById(`musicxml-editor-${id}`);
}

async function openMusicXMLEditor(idx) {
  const fileInfo = state.editorMusicXMLs && state.editorMusicXMLs[idx];
  const modal = musicxmlEditorEl('modal');
  if (!fileInfo || !modal || !window.MusicXMLTools) return;

  let xml;
  try {
    xml = (await window.MusicXMLTools.decodeAttachment(fileInfo.data)).xml;
  } catch (e) {
    console.error("Could not open MusicXML attachment:", e);
    showToast("This attachment is not readable MusicXML.");
    return;
  }

  musicxmlEditor = {
    index: idx, name: fileInfo.name, xml: xml, savedXml: xml,
    editable: null, previewTimer: 0,
    tab: 'notation',
    selection: null,                 // { kind: 'note'|'harmony'|'measure', locator }
    history: [], future: [],
    notation: { osmd: null, container: null, index: null, indexXml: null,
                report: null, reportXml: null, drag: null }
  };
  const title = musicxmlEditorEl('title');
  if (title) title.textContent = fileInfo.name;
  // Notation first: editing the notes is what the editor is for; the other two
  // tabs read the same working XML, so nothing is lost by starting here.
  setMusicXMLEditorTab('notation', { defer: true });
  refreshMusicXMLEditorViews();
  updateMusicXMLNotationControls();

  // Visible before the score renders, or OSMD lays out into a zero-width box.
  modal.classList.add('active');
  renderMusicXMLEditorPreview(true);

  const panel = musicxmlEditorEl('notation-panel');
  if (panel) panel.focus();
}

function closeMusicXMLEditor(options = {}) {
  if (!musicxmlEditor) return;
  // Text typed into the XML tab and not applied yet is an unsaved change too,
  // even though the working copy has not moved.
  const dirty = musicxmlEditor.xml !== musicxmlEditor.savedXml || musicxmlEditorPendingXml() !== null;
  if (!options.force && dirty && !confirm("Discard unsaved changes to this score?")) {
    return;
  }
  clearTimeout(musicxmlEditor.previewTimer);
  musicxmlEditor = null;

  const modal = musicxmlEditorEl('modal');
  if (modal) {
    modal.classList.remove('active');
    modal.classList.remove('musicxml-notation-active');
  }

  // Drop the preview's OSMD instance now rather than at the next song render.
  const preview = musicxmlEditorEl('preview');
  if (preview) preview.innerHTML = '';
  disposeDetachedMusicXMLRenders();
}

// All three tabs read and write the one working XML, and they share the one
// rendered score above them -- switching tabs never re-parses anything.
function setMusicXMLEditorTab(tab, options = {}) {
  // Leaving the XML tab promotes what was typed there into the working copy,
  // the way the Chords & Lyrics inputs apply on blur. XML that does not parse
  // stays in the textarea with its error showing rather than being dropped.
  if (musicxmlEditor && musicxmlEditor.tab === 'xml' && tab !== 'xml' && !options.defer &&
      musicxmlEditorPendingXml() !== null) {
    applyMusicXMLEditorXml();
  }
  ['notation', 'chords', 'xml'].forEach((name) => {
    const btn = musicxmlEditorEl(`tab-${name}`);
    const panel = musicxmlEditorEl(`${name}-panel`);
    if (btn) btn.classList.toggle('active', name === tab);
    if (panel) panel.style.display = name === tab ? 'flex' : 'none';
  });
  // The score grows to fill the modal while notation is being edited.
  const modal = musicxmlEditorEl('modal');
  if (modal) modal.classList.toggle('musicxml-notation-active', tab === 'notation');

  if (!musicxmlEditor) return;
  musicxmlEditor.tab = tab;
  if (options.defer) return;

  if (tab === 'chords' && musicxmlEditor.listsStale) {
    buildMusicXMLEditorLists();
    musicxmlEditor.listsStale = false;
  }
  if (tab === 'xml') {
    const textarea = musicxmlEditorEl('xml-textarea');
    // Only re-seed it when nothing is pending: a draft the user could not
    // apply (because it does not parse yet) must survive a trip to another tab.
    if (textarea && musicxmlEditorPendingXml() === null) textarea.value = musicxmlEditor.xml;
  }
  if (tab === 'notation') {
    const panel = musicxmlEditorEl('notation-panel');
    if (panel) panel.focus();
    updateMusicXMLNotationControls();
  }
  // The preview box changes size with the tab, so the overlay has to follow.
  refreshMusicXMLNotationOverlay();
}

// What is sitting in the XML tab's textarea but has not been applied to the
// working copy yet, or null when the two agree. The textarea is the one editor
// surface the user types into freely, so this is what makes Close prompt and
// what Save applies before it writes.
function musicxmlEditorPendingXml() {
  if (!musicxmlEditor) return null;
  const textarea = musicxmlEditorEl('xml-textarea');
  if (!textarea) return null;
  return textarea.value === musicxmlEditor.xml ? null : textarea.value;
}

// Rebuilds the Chords & Lyrics lists and the XML textarea from the working XML.
function refreshMusicXMLEditorViews() {
  if (!musicxmlEditor) return;
  const textarea = musicxmlEditorEl('xml-textarea');
  if (textarea) textarea.value = musicxmlEditor.xml;
  const errorEl = musicxmlEditorEl('xml-error');
  if (errorEl) errorEl.textContent = '';
  buildMusicXMLEditorLists();
}

function buildMusicXMLEditorLists() {
  const chordList = musicxmlEditorEl('chord-list');
  const lyricList = musicxmlEditorEl('lyric-list');
  if (!musicxmlEditor || !chordList || !lyricList) return;
  chordList.innerHTML = '';
  lyricList.innerHTML = '';

  let editable;
  try {
    editable = window.MusicXMLTools.extractEditable(musicxmlEditor.xml);
  } catch (e) {
    console.error("Could not read chords and lyrics:", e);
    editable = { chords: [], lyrics: [] };
  }
  musicxmlEditor.editable = editable;

  // Plain DOM throughout: the values come from the XML and never touch innerHTML.
  const makeInput = (item, kind, index) => {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'form-control musicxml-editor-input';
    input.value = item.text;
    input.dataset.kind = kind;
    input.dataset.index = String(index);
    input.dataset.original = item.text;
    input.spellcheck = false;
    input.title = kind === 'chord' ? 'Chord symbol (empty removes it)' : 'Syllable (empty removes it)';
    input.addEventListener('change', () => applyMusicXMLEditorEdits());
    return input;
  };
  const makeMeasureLabel = (measure) => {
    const label = document.createElement('span');
    label.className = 'musicxml-editor-measure';
    label.textContent = `m.${measure}`;
    return label;
  };
  const makeEmptyNote = (text) => {
    const note = document.createElement('div');
    note.className = 'musicxml-editor-empty';
    note.textContent = text;
    return note;
  };

  if (editable.chords.length === 0) chordList.appendChild(makeEmptyNote('No chord symbols in this score.'));
  editable.chords.forEach((chord, index) => {
    const row = document.createElement('div');
    row.className = 'musicxml-editor-row';
    row.appendChild(makeMeasureLabel(chord.measure));
    row.appendChild(makeInput(chord, 'chord', index));
    chordList.appendChild(row);
  });

  // Lyrics: one input per syllable, grouped by measure
  if (editable.lyrics.length === 0) lyricList.appendChild(makeEmptyNote('No lyrics in this score.'));
  let group = null;
  let groupKey = null;
  editable.lyrics.forEach((lyric, index) => {
    const key = `${lyric.part}|${lyric.measure}`;
    if (!group || key !== groupKey) {
      groupKey = key;
      const row = document.createElement('div');
      row.className = 'musicxml-editor-row';
      row.appendChild(makeMeasureLabel(lyric.measure));
      group = document.createElement('div');
      group.className = 'musicxml-editor-syllables';
      row.appendChild(group);
      lyricList.appendChild(row);
    }
    group.appendChild(makeInput(lyric, 'lyric', index));
  });
}

// Writes every changed input into the working XML and refreshes the preview.
// Ids are document-order positions, so after a removal the lists are rebuilt;
// otherwise the inputs are refreshed in place so focus and tab order survive.
function applyMusicXMLEditorEdits() {
  if (!musicxmlEditor || !musicxmlEditor.editable) return;
  const panel = musicxmlEditorEl('chords-panel');
  if (!panel) return;
  const inputs = Array.from(panel.querySelectorAll('input[data-index]'));
  const edits = { chords: [], lyrics: [] };
  let removed = false;

  inputs.forEach((input) => {
    if (input.value === input.dataset.original) return;
    const isChord = input.dataset.kind === 'chord';
    const source = isChord ? musicxmlEditor.editable.chords : musicxmlEditor.editable.lyrics;
    const item = source[parseInt(input.dataset.index, 10)];
    if (!item) return;
    const text = input.value.trim();
    if (!text) removed = true;
    (isChord ? edits.chords : edits.lyrics).push({ id: item.id, text });
  });
  if (edits.chords.length === 0 && edits.lyrics.length === 0) return;

  const snapshot = musicxmlEditor.xml;
  try {
    musicxmlEditor.xml = window.MusicXMLTools.applyEdits(musicxmlEditor.xml, edits);
  } catch (e) {
    console.error("Applying score edits failed:", e);
    showToast("Could not apply those edits.");
    return;
  }

  // Chords & Lyrics edits share the notation tab's undo stack.
  if (musicxmlEditor.xml !== snapshot) pushMusicXMLEditorHistory(snapshot);

  const textarea = musicxmlEditorEl('xml-textarea');
  if (textarea) textarea.value = musicxmlEditor.xml;

  if (removed) {
    buildMusicXMLEditorLists();
  } else {
    // Show what was actually written (e.g. a normalized chord spelling).
    const editable = window.MusicXMLTools.extractEditable(musicxmlEditor.xml);
    musicxmlEditor.editable = editable;
    inputs.forEach((input) => {
      const source = input.dataset.kind === 'chord' ? editable.chords : editable.lyrics;
      const item = source[parseInt(input.dataset.index, 10)];
      if (!item) return;
      input.value = item.text;
      input.dataset.original = item.text;
    });
  }
  renderMusicXMLEditorPreview();
}

// Apply XML: validate first; a broken document never replaces the working copy.
function applyMusicXMLEditorXml() {
  if (!musicxmlEditor) return false;
  const textarea = musicxmlEditorEl('xml-textarea');
  const errorEl = musicxmlEditorEl('xml-error');
  if (!textarea) return false;

  const result = window.MusicXMLTools.validate(textarea.value);
  if (!result.ok) {
    if (errorEl) errorEl.textContent = result.error || 'Invalid XML';
    return false;
  }
  if (errorEl) errorEl.textContent = '';
  if (textarea.value !== musicxmlEditor.xml) pushMusicXMLEditorHistory(musicxmlEditor.xml);
  musicxmlEditor.xml = textarea.value;
  invalidateMusicXMLNotationCaches();
  buildMusicXMLEditorLists();
  musicxmlEditor.listsStale = false;
  renderMusicXMLEditorPreview();
  return true;
}

// Debounced: tabbing through inputs would otherwise re-parse the score on
// every change. A fresh container each time: the old one leaves the DOM and
// the render sweep disposes its OSMD instance, so re-renders never leak.
function renderMusicXMLEditorPreview(immediate) {
  if (!musicxmlEditor) return;
  clearTimeout(musicxmlEditor.previewTimer);
  const run = () => {
    const host = musicxmlEditorEl('preview');
    if (!musicxmlEditor || !host) return;
    // The container is rebuilt every render, so both axes are carried over by
    // hand: an edit must not jump the score back to bar 1.
    const scrollTop = host.scrollTop;
    const previous = musicxmlEditor.notation.container;
    const scrollLeft = previous && previous.isConnected ? previous.scrollLeft : 0;
    musicxmlEditor.notation.osmd = null;
    host.innerHTML = '';
    const container = document.createElement('div');
    container.className = 'song-musicxml-container';
    host.appendChild(container);

    // A sibling of the canvas OSMD draws into, so a render never wipes it:
    // the notation tab paints its selection and bar warnings here.
    const overlay = document.createElement('div');
    overlay.className = 'musicxml-notation-overlay';
    overlay.id = 'musicxml-editor-notation-overlay';
    container.appendChild(overlay);

    // Raw XML rather than a data: URL. Re-encoding a large score to base64 was
    // the slowest part of an arrow-key edit, and the transposed-XML cache is
    // useless here because every edit is a new key. The prolog is guaranteed so
    // OSMD can never mistake a short document for a URL to fetch.
    let xml = musicxmlEditor.xml;
    if (!/^\s*<\?xml/.test(xml)) xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + xml;

    if (!window.pendingMusicXMLRenders) {
      window.pendingMusicXMLRenders = [];
    }
    window.pendingMusicXMLRenders.push({
      container: container,
      data: xml,
      transpose: 0,
      onRendered: (osmd) => {
        if (!musicxmlEditor) return;
        musicxmlEditor.notation.osmd = osmd;
        musicxmlEditor.notation.container = container;
        host.scrollTop = scrollTop;
        container.scrollLeft = scrollLeft;
        refreshMusicXMLNotationOverlay();
      }
    });
    renderPendingMusicXMLs();
  };
  if (immediate) {
    run();
  } else {
    musicxmlEditor.previewTimer = setTimeout(run, 250);
  }
}

// ==========================================
// NOTATION EDITING
//
// The Notation tab edits the score directly: click a note or a chord symbol to
// select it, then act on it from the keyboard or the toolbar. Every operation
// goes through window.MusicXMLEdit, which is pure -- XML in, new XML out -- so
// the working copy is replaced wholesale and the score is re-rendered. Nothing
// mutates OSMD's SVG: the selection is an overlay div beside it, because OSMD
// wipes its canvas on every render.
// ==========================================

function pushMusicXMLEditorHistory(xmlSnapshot, selectionSnapshot) {
  if (!musicxmlEditor) return;
  musicxmlEditor.history.push({
    xml: xmlSnapshot === undefined ? musicxmlEditor.xml : xmlSnapshot,
    selection: selectionSnapshot === undefined ? musicxmlEditor.selection : selectionSnapshot
  });
  if (musicxmlEditor.history.length > MUSICXML_HISTORY_MAX) musicxmlEditor.history.shift();
  musicxmlEditor.future.length = 0;
  updateMusicXMLNotationControls();
}

function invalidateMusicXMLNotationCaches() {
  if (!musicxmlEditor) return;
  musicxmlEditor.notation.index = null;
  musicxmlEditor.notation.indexXml = null;
  musicxmlEditor.notation.report = null;
  musicxmlEditor.notation.reportXml = null;
}

// The score index is rebuilt only when the working XML actually changed: a
// click, an overlay refresh and a status update would otherwise each re-walk
// the whole document.
function musicxmlNotationIndex() {
  if (!musicxmlEditor || !window.MusicXMLEdit) return null;
  const n = musicxmlEditor.notation;
  if (n.index && n.indexXml === musicxmlEditor.xml) return n.index;
  try {
    n.index = window.MusicXMLEdit.buildScoreIndex(musicxmlEditor.xml);
  } catch (e) {
    console.error("Could not index the score:", e);
    n.index = null;
  }
  n.indexXml = musicxmlEditor.xml;
  return n.index;
}

function musicxmlNotationReport() {
  if (!musicxmlEditor || !window.MusicXMLEdit) return [];
  const n = musicxmlEditor.notation;
  if (n.report && n.reportXml === musicxmlEditor.xml) return n.report;
  try {
    n.report = window.MusicXMLEdit.measureDurationReport(musicxmlEditor.xml);
  } catch (e) {
    n.report = [];
  }
  n.reportXml = musicxmlEditor.xml;
  return n.report;
}

// Two locators point at the same thing. Onsets are compared with a tolerance
// because they travel through OSMD as whole-note fractions.
function musicxmlLocatorsMatch(a, b) {
  if (!a || !b) return false;
  const aKind = a.kind || 'note', bKind = b.kind || 'note';
  if (aKind !== bKind) return false;
  if (String(a.partId) !== String(b.partId)) return false;
  if (Number(a.measureNumber) !== Number(b.measureNumber)) return false;
  if (aKind === 'measure') return true;
  if (aKind === 'harmony') {
    if (a.harmonyIndex !== null && a.harmonyIndex !== undefined &&
        b.harmonyIndex !== null && b.harmonyIndex !== undefined) {
      return a.harmonyIndex === b.harmonyIndex;
    }
    return Math.abs((a.onsetWhole || 0) - (b.onsetWhole || 0)) < 1e-6;
  }
  if (Math.abs((a.onsetWhole || 0) - (b.onsetWhole || 0)) > 1e-6) return false;
  if (String(a.voice || '1') !== String(b.voice || '1')) return false;
  return (a.chordIndex || 0) === (b.chordIndex || 0) && (a.graceIndex || 0) === (b.graceIndex || 0);
}

// The drawn rect for the current selection. After an edit the exact note may be
// gone (a delete, a bar re-cut), so within the same bar the nearest onset wins
// and becomes the selection -- the cursor lands somewhere real instead of
// disappearing.
function musicxmlNotationSelectionRect() {
  if (!musicxmlEditor || !musicxmlEditor.notation.osmd || !window.MusicXMLEdit) return null;
  const sel = musicxmlEditor.selection;
  if (!sel) return null;
  const osmd = musicxmlEditor.notation.osmd;
  const index = musicxmlNotationIndex();
  const kind = sel.kind === 'harmony' ? 'harmony' : (sel.kind === 'measure' ? 'measure' : 'note');
  let rects;
  try {
    rects = window.MusicXMLEdit.hitRects(osmd, kind, index);
  } catch (e) {
    return null;
  }
  let exact = null, near = null, bestGap = Infinity;
  rects.forEach((r) => {
    if (!r.locator) return;
    if (!exact && musicxmlLocatorsMatch(sel.locator, r.locator)) { exact = r; return; }
    if (kind !== 'note') return;
    if (String(r.locator.partId) !== String(sel.locator.partId)) return;
    if (Number(r.locator.measureNumber) !== Number(sel.locator.measureNumber)) return;
    const gap = Math.abs((r.locator.onsetWhole || 0) - (sel.locator.onsetWhole || 0));
    if (gap < bestGap) { bestGap = gap; near = r; }
  });
  if (exact) return exact;
  if (near) {
    musicxmlEditor.selection = { kind: 'note', locator: near.locator };
    return near;
  }
  return null;
}

// Places an absolutely positioned box inside the score container. The container
// is the horizontally scrolling element and is position: relative, so children
// scroll with the notation instead of floating over it.
function musicxmlNotationPlace(el, rect, container) {
  const cr = container.getBoundingClientRect();
  el.style.left = (rect.left - cr.left - container.clientLeft + container.scrollLeft) + 'px';
  el.style.top = (rect.top - cr.top - container.clientTop + container.scrollTop) + 'px';
  el.style.width = Math.max(4, rect.width) + 'px';
  el.style.height = Math.max(4, rect.height) + 'px';
}

function refreshMusicXMLNotationOverlay() {
  if (!musicxmlEditor) return;
  const overlay = musicxmlEditorEl('notation-overlay');
  const container = musicxmlEditor.notation.container;
  if (!overlay || !container || !container.isConnected) return;
  overlay.textContent = '';
  const osmd = musicxmlEditor.notation.osmd;
  if (!osmd || !window.MusicXMLEdit) { updateMusicXMLNotationStatus(); return; }

  // A re-render moves everything: the cached hit rects are only valid until it.
  try { window.MusicXMLEdit.invalidateHitCache(osmd); } catch (e) { /* not cached yet */ }
  const index = musicxmlNotationIndex();

  // Bars that no longer add up get a marker, whatever caused it.
  const bad = new Set();
  musicxmlNotationReport().forEach((row) => { if (!row.ok) bad.add(row.partId + '|' + row.measureNumber); });
  if (bad.size) {
    let measures = [];
    try { measures = window.MusicXMLEdit.hitRects(osmd, 'measure', index); } catch (e) { measures = []; }
    measures.forEach((m) => {
      if (!m.locator || !bad.has(m.locator.partId + '|' + m.locator.measureNumber)) return;
      const badge = document.createElement('div');
      badge.className = 'musicxml-notation-warn';
      badge.textContent = '!';
      badge.title = `Bar ${m.locator.measureNumber} does not add up to its time signature`;
      musicxmlNotationPlace(badge, { left: m.rect.left + 2, top: m.rect.top + 2, width: 16, height: 16 }, container);
      overlay.appendChild(badge);
    });
  }

  const hit = musicxmlNotationSelectionRect();
  if (hit) {
    const box = document.createElement('div');
    const sel = musicxmlEditor.selection;
    box.className = 'musicxml-notation-select' +
      (sel.kind === 'harmony' ? ' is-harmony' : (sel.kind === 'measure' ? ' is-measure' : ''));
    musicxmlNotationPlace(box, hit.rect, container);
    overlay.appendChild(box);
  }
  updateMusicXMLNotationStatus();
  updateMusicXMLNotationControls();
}

function musicxmlNotationScrollSelectionIntoView() {
  const overlay = musicxmlEditorEl('notation-overlay');
  const box = overlay && overlay.querySelector('.musicxml-notation-select');
  if (box && box.scrollIntoView) box.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

const MUSICXML_ALTER_MARKS = { '-2': 'bb', '-1': 'b', '0': '', '1': '#', '2': '##' };

function musicxmlNotePitchName(rec) {
  if (!rec) return '';
  if (rec.isRest) return 'rest';
  if (!rec.step) return 'unpitched';
  const mark = MUSICXML_ALTER_MARKS[String(Math.round(rec.alter || 0))] || '';
  return rec.step + mark + (rec.octave === null || rec.octave === undefined ? '' : rec.octave);
}

function musicxmlNoteValueName(rec) {
  if (!rec || !rec.type) return '';
  const dots = rec.dots ? (rec.dots === 1 ? 'dotted ' : 'double-dotted ') : '';
  return dots + rec.type;
}

function musicxmlHarmonyLabel(rec) {
  if (!rec || !rec.el) return 'chord';
  const kindEl = rec.el.querySelector('kind');
  let suffix = '';
  if (kindEl) {
    const text = kindEl.getAttribute('text');
    if (text !== null && text !== undefined) suffix = text;
    else if (window.MusicXMLTools && window.MusicXMLTools.KIND_TO_SUFFIX) {
      suffix = window.MusicXMLTools.KIND_TO_SUFFIX[(kindEl.textContent || '').trim()] || '';
    }
  }
  let bass = '';
  const bassStep = rec.el.querySelector('bass > bass-step');
  if (bassStep) {
    const alterEl = rec.el.querySelector('bass > bass-alter');
    const alter = alterEl ? Math.round(parseFloat(alterEl.textContent) || 0) : 0;
    bass = '/' + (bassStep.textContent || '').trim() + (MUSICXML_ALTER_MARKS[String(alter)] || '');
  }
  return ((rec.root || '') + suffix + bass) || 'chord';
}

function musicxmlNotationBeat(rec) {
  if (!rec || !rec.divisions) return 1;
  const beat = (rec.onset || 0) / rec.divisions + 1;
  return Math.round(beat * 100) / 100;
}

function updateMusicXMLNotationStatus() {
  const statusEl = musicxmlEditorEl('notation-status');
  if (!statusEl || !musicxmlEditor) return;
  const sel = musicxmlEditor.selection;
  if (!sel) {
    statusEl.textContent = 'Click a note or a chord symbol to select it.';
    return;
  }
  const index = musicxmlNotationIndex();
  if (!index) { statusEl.textContent = ''; return; }

  if (sel.kind === 'harmony') {
    const rec = window.MusicXMLEdit.resolveHarmonyLocator(index, sel.locator);
    statusEl.textContent = rec
      ? `bar ${rec.measureNumber} chord: ${musicxmlHarmonyLabel(rec)}`
      : `bar ${sel.locator.measureNumber} chord (not in the score any more)`;
    return;
  }
  if (sel.kind === 'measure') {
    const m = window.MusicXMLEdit.findMeasure(index, sel.locator);
    statusEl.textContent = m ? `bar ${m.number}` : '';
    return;
  }
  const rec = window.MusicXMLEdit.resolveLocator(index, sel.locator);
  if (!rec) { statusEl.textContent = `bar ${sel.locator.measureNumber} (no note there any more)`; return; }
  const value = musicxmlNoteValueName(rec);
  statusEl.textContent = `bar ${rec.measureNumber}, beat ${musicxmlNotationBeat(rec)}, ` +
    musicxmlNotePitchName(rec) + (value ? ' ' + value : '');
}

function musicxmlNotationSelectedNoteLocator() {
  const sel = musicxmlEditor && musicxmlEditor.selection;
  return sel && sel.kind === 'note' ? sel.locator : null;
}

function musicxmlNotationSelectedNote() {
  const loc = musicxmlNotationSelectedNoteLocator();
  const index = loc ? musicxmlNotationIndex() : null;
  return index ? window.MusicXMLEdit.resolveLocator(index, loc) : null;
}

function musicxmlNotationSelectedHarmony() {
  const sel = musicxmlEditor && musicxmlEditor.selection;
  if (!sel || sel.kind !== 'harmony') return null;
  const index = musicxmlNotationIndex();
  return index ? window.MusicXMLEdit.resolveHarmonyLocator(index, sel.locator) : null;
}

function musicxmlNotationSelectedMeasureNumber() {
  const sel = musicxmlEditor && musicxmlEditor.selection;
  return sel && sel.locator && sel.locator.measureNumber !== null &&
         sel.locator.measureNumber !== undefined ? Number(sel.locator.measureNumber) : null;
}

// Every notation edit funnels through here: snapshot for undo, take the new XML
// only when the operation actually changed something, optionally re-point the
// selection, then re-render.
function musicxmlNotationApply(nextXml, reselect, options = {}) {
  if (!musicxmlEditor || typeof nextXml !== 'string') return false;
  if (nextXml === musicxmlEditor.xml) {
    if (!options.quiet) showToast("That edit does not apply to the selection.");
    return false;
  }
  pushMusicXMLEditorHistory();
  musicxmlEditor.xml = nextXml;
  invalidateMusicXMLNotationCaches();
  if (typeof reselect === 'function') {
    try { reselect(musicxmlNotationIndex()); } catch (e) { console.error("Re-selecting after a score edit failed:", e); }
  }
  afterMusicXMLWorkingXmlChanged(options.immediate);
  return true;
}

// The one place the working XML is published to the rest of the editor.
function afterMusicXMLWorkingXmlChanged(immediate) {
  if (!musicxmlEditor) return;
  const textarea = musicxmlEditorEl('xml-textarea');
  if (textarea && document.activeElement !== textarea) {
    // An edit made elsewhere supersedes XML text that never parsed, so the two
    // views cannot drift apart - but the user hears about it.
    if (textarea.value !== musicxmlEditor.xml) showToast("The XML you typed was replaced by this edit.");
    textarea.value = musicxmlEditor.xml;
  }
  const errorEl = musicxmlEditorEl('xml-error');
  if (errorEl) errorEl.textContent = '';
  if (musicxmlEditor.tab === 'chords') {
    buildMusicXMLEditorLists();
    musicxmlEditor.listsStale = false;
  } else {
    musicxmlEditor.listsStale = true;   // rebuilt when that tab is next shown
  }
  updateMusicXMLNotationControls();
  renderMusicXMLEditorPreview(immediate);
}

function musicxmlEditorUndo() {
  if (!musicxmlEditor || !musicxmlEditor.history.length) return;
  const prev = musicxmlEditor.history.pop();
  musicxmlEditor.future.push({ xml: musicxmlEditor.xml, selection: musicxmlEditor.selection });
  musicxmlEditor.xml = prev.xml;
  musicxmlEditor.selection = prev.selection;
  invalidateMusicXMLNotationCaches();
  afterMusicXMLWorkingXmlChanged();
}

function musicxmlEditorRedo() {
  if (!musicxmlEditor || !musicxmlEditor.future.length) return;
  const next = musicxmlEditor.future.pop();
  musicxmlEditor.history.push({ xml: musicxmlEditor.xml, selection: musicxmlEditor.selection });
  musicxmlEditor.xml = next.xml;
  musicxmlEditor.selection = next.selection;
  invalidateMusicXMLNotationCaches();
  afterMusicXMLWorkingXmlChanged();
}

// ---------- note operations ----------

function musicxmlNotationNoteOp(build) {
  const loc = musicxmlNotationSelectedNoteLocator();
  if (!loc) { showToast("Select a note first."); return false; }
  const rec = musicxmlNotationSelectedNote();
  if (!rec) { showToast("That note is no longer in the score."); return false; }
  const next = build(loc, rec);
  return next === null || next === undefined ? false : musicxmlNotationApply(next);
}

function musicxmlNotationNudgePitch(delta) {
  return musicxmlNotationNoteOp((loc) => window.MusicXMLEdit.nudgePitch(musicxmlEditor.xml, loc, delta));
}

function musicxmlNotationNudgeOctave(delta) {
  return musicxmlNotationNoteOp((loc) => window.MusicXMLEdit.nudgeOctave(musicxmlEditor.xml, loc, delta));
}

function musicxmlNotationSetDuration(type) {
  return musicxmlNotationNoteOp((loc, rec) =>
    window.MusicXMLEdit.setDuration(musicxmlEditor.xml, loc, { type: type, dots: rec.dots || 0 }));
}

function musicxmlNotationToggleDot() {
  return musicxmlNotationNoteOp((loc, rec) =>
    window.MusicXMLEdit.setDuration(musicxmlEditor.xml, loc, { type: rec.type || 'quarter', dots: rec.dots ? 0 : 1 }));
}

function musicxmlNotationSetAccidental(alter) {
  return musicxmlNotationNoteOp((loc) => window.MusicXMLEdit.setAccidental(musicxmlEditor.xml, loc, alter));
}

function musicxmlNotationToggleRest() {
  return musicxmlNotationNoteOp((loc, rec) => {
    // A rest cannot live inside a chord, so say why rather than leave the user
    // with the generic "that edit does not apply".
    const next = rec.el.nextElementSibling;
    const chorded = rec.isChordMember ||
      (!!next && next.localName === 'note' &&
       Array.from(next.children).some((c) => c.localName === 'chord'));
    if (chorded) {
      showToast("A chord note cannot become a rest. Delete it, or rest the whole chord.");
      return null;
    }
    return window.MusicXMLEdit.toggleRest(musicxmlEditor.xml, loc);
  });
}

function musicxmlNotationToggleTie() {
  return musicxmlNotationNoteOp((loc, rec) => {
    const tied = Array.from(rec.el.getElementsByTagName('tie'))
      .some((t) => t.getAttribute('type') === 'start');
    return window.MusicXMLEdit.setTie(musicxmlEditor.xml, loc, !tied);
  });
}

function musicxmlNotationDeleteNote() {
  return musicxmlNotationNoteOp((loc) => window.MusicXMLEdit.deleteNote(musicxmlEditor.xml, loc));
}

function musicxmlNotationInsertNote() {
  return musicxmlNotationNoteOp((loc, rec) => window.MusicXMLEdit.insertNote(musicxmlEditor.xml, loc, {
    where: 'after',
    type: rec.type || 'quarter',
    dots: rec.dots || 0,
    isRest: !!rec.isRest,
    step: rec.step || 'B',
    alter: rec.alter || 0,
    octave: rec.octave === null || rec.octave === undefined ? 4 : rec.octave
  }));
}

// Left/right move along what is actually DRAWN, which is the order the eye
// follows; notes inside a multi-measure rest have no glyph and are skipped.
function musicxmlNotationStepSelection(delta) {
  if (!musicxmlEditor || !musicxmlEditor.notation.osmd) return false;
  const index = musicxmlNotationIndex();
  let rects;
  try {
    rects = window.MusicXMLEdit.hitRects(musicxmlEditor.notation.osmd, 'note', index).filter((r) => r.locator);
  } catch (e) {
    return false;
  }
  if (!rects.length) return false;
  const sel = musicxmlEditor.selection;
  let at = -1;
  if (sel && sel.kind === 'note') {
    at = rects.findIndex((r) => musicxmlLocatorsMatch(sel.locator, r.locator));
  }
  const next = at < 0 ? (delta > 0 ? 0 : rects.length - 1)
                      : Math.min(rects.length - 1, Math.max(0, at + delta));
  musicxmlEditor.selection = { kind: 'note', locator: rects[next].locator };
  refreshMusicXMLNotationOverlay();
  musicxmlNotationScrollSelectionIntoView();
  return true;
}

// ---------- bar operations ----------

function musicxmlNotationTimeAt(index, measureRec) {
  const part = index && index.parts[measureRec.partIndex];
  if (!part) return { beats: 4, beatType: 4 };
  for (let i = measureRec.index; i >= 0; i--) {
    const t = part.measures[i].el.querySelector('attributes > time');
    if (!t) continue;
    const beats = t.querySelector('beats'), beatType = t.querySelector('beat-type');
    if (beats && beatType) {
      return { beats: parseInt(beats.textContent, 10) || 4, beatType: parseInt(beatType.textContent, 10) || 4 };
    }
  }
  return { beats: 4, beatType: 4 };
}

function musicxmlNotationInsertBar(where) {
  const number = musicxmlNotationSelectedMeasureNumber();
  if (number === null) { showToast("Select a note or a bar first."); return false; }
  const after = where === 'before' ? number - 1 : number;
  const sel = musicxmlEditor.selection;
  return musicxmlNotationApply(
    window.MusicXMLEdit.insertMeasure(musicxmlEditor.xml, { afterMeasureNumber: after }),
    () => {
      if (where !== 'before' || !sel) return;
      // Everything from the selected bar on moved up one number.
      const loc = Object.assign({}, sel.locator, {
        measureNumber: Number(sel.locator.measureNumber) + 1,
        measureIndex: typeof sel.locator.measureIndex === 'number' ? sel.locator.measureIndex + 1 : sel.locator.measureIndex
      });
      musicxmlEditor.selection = { kind: sel.kind, locator: loc };
    });
}

function musicxmlNotationDeleteBar() {
  const number = musicxmlNotationSelectedMeasureNumber();
  if (number === null) { showToast("Select a note or a bar first."); return false; }
  return musicxmlNotationApply(
    window.MusicXMLEdit.deleteMeasure(musicxmlEditor.xml, { measureNumber: number }),
    () => { musicxmlEditor.selection = null; });
}

function musicxmlNotationApplyTimeSignature() {
  const number = musicxmlNotationSelectedMeasureNumber();
  if (number === null) { showToast("Select a note or a bar first."); return false; }
  const beatsEl = musicxmlEditorEl('notation-beats');
  const beatTypeEl = musicxmlEditorEl('notation-beat-type');
  const beats = parseInt(beatsEl && beatsEl.value, 10);
  const beatType = parseInt(beatTypeEl && beatTypeEl.value, 10);
  if (!beats || !beatType) { showToast("Enter a time signature first."); return false; }
  const applied = musicxmlNotationApply(
    window.MusicXMLEdit.setTimeSignature(musicxmlEditor.xml, {
      measureNumber: number, beats: beats, beatType: beatType
    }));
  // The op writes <time> but never re-cuts the bars, so say so rather than
  // leaving the user to wonder about the warning markers that follow.
  if (applied) showToast("Time signature set. Bars are not re-cut; check the flagged bars.");
  return applied;
}

// ---------- chord symbol operations ----------

function musicxmlNotationHeadNotes(index, partIndex) {
  const part = index && index.parts[partIndex];
  if (!part) return [];
  return part.notes.filter((r) => !r.isChordMember && !r.isGrace);
}

// The <harmony> belongs to the note it precedes in document order.
function musicxmlNotationHarmonyAnchorIndex(heads, harmonyEl) {
  for (let i = 0; i < heads.length; i++) {
    if (harmonyEl.compareDocumentPosition(heads[i].el) & Node.DOCUMENT_POSITION_FOLLOWING) return i;
  }
  return heads.length;
}

// After a move, the harmony is the last one written before the target note.
function musicxmlNotationSelectHarmonyBefore(index, noteLocator) {
  const note = window.MusicXMLEdit.resolveLocator(index, noteLocator);
  if (!note) return;
  const measure = index.parts[note.partIndex].measures[note.measureIndex];
  let found = null;
  measure.harmonies.forEach((h) => {
    if (h.el.compareDocumentPosition(note.el) & Node.DOCUMENT_POSITION_FOLLOWING) found = h;
  });
  if (found) {
    musicxmlEditor.selection = { kind: 'harmony', locator: window.MusicXMLEdit.locatorFromHarmonyRecord(found) };
  }
}

function musicxmlNotationMoveHarmonyTo(noteLocator) {
  const sel = musicxmlEditor && musicxmlEditor.selection;
  if (!sel || sel.kind !== 'harmony' || !noteLocator) return false;
  return musicxmlNotationApply(
    window.MusicXMLEdit.moveHarmony(musicxmlEditor.xml, sel.locator, noteLocator),
    (index) => musicxmlNotationSelectHarmonyBefore(index, noteLocator));
}

function musicxmlNotationShiftHarmony(delta) {
  const rec = musicxmlNotationSelectedHarmony();
  if (!rec) { showToast("Select a chord symbol first."); return false; }
  const index = musicxmlNotationIndex();
  const heads = musicxmlNotationHeadNotes(index, rec.partIndex);
  const at = musicxmlNotationHarmonyAnchorIndex(heads, rec.el);
  const target = heads[at + delta];
  if (!target) { showToast(delta < 0 ? "Already on the first note." : "Already on the last note."); return false; }
  return musicxmlNotationMoveHarmonyTo(window.MusicXMLEdit.locatorFromNoteRecord(target));
}

// NOTE: there is no chord "nudge" control. MusicXMLEdit.nudgeHarmony writes a
// correct <harmony><offset>, but OSMD 1.8.8's readChordSymbol only reads
// <root>, <root-alter> and <kind>, so the symbol does not move by a pixel in
// the editor preview or in the song view. Repositioning a chord is Move
// left/right and dragging, both of which re-anchor the <harmony> to another
// note and therefore really do move it.

// The chord text in the input applies to the selected chord, or creates one on
// the selected note.
function musicxmlNotationApplyChordText(forceAdd) {
  const input = musicxmlEditorEl('notation-chord');
  const text = input ? input.value.trim() : '';
  const sel = musicxmlEditor && musicxmlEditor.selection;
  if (!sel) { showToast("Select a note or a chord symbol first."); return false; }

  if (sel.kind === 'harmony' && !forceAdd) {
    if (!text) return musicxmlNotationApply(window.MusicXMLEdit.removeHarmony(musicxmlEditor.xml, sel.locator),
                                            () => { musicxmlEditor.selection = null; });
    return musicxmlNotationApply(window.MusicXMLEdit.setHarmonyText(musicxmlEditor.xml, sel.locator, text));
  }
  const noteLocator = sel.kind === 'note' ? sel.locator : null;
  if (!noteLocator) { showToast("Select a note to hang the chord on."); return false; }
  if (!text) { showToast("Type a chord symbol first."); return false; }
  return musicxmlNotationApply(
    window.MusicXMLEdit.addHarmony(musicxmlEditor.xml, noteLocator, text),
    (index) => musicxmlNotationSelectHarmonyBefore(index, noteLocator));
}

function musicxmlNotationRemoveChord() {
  const sel = musicxmlEditor && musicxmlEditor.selection;
  if (!sel || sel.kind !== 'harmony') { showToast("Select a chord symbol first."); return false; }
  return musicxmlNotationApply(window.MusicXMLEdit.removeHarmony(musicxmlEditor.xml, sel.locator),
                               () => { musicxmlEditor.selection = null; });
}

// The chord before the selected note, used to pre-fill "Add chord".
function musicxmlNotationPreviousChordText(index, noteRec) {
  const part = index && index.parts[noteRec.partIndex];
  if (!part) return '';
  let best = null;
  part.harmonies.forEach((h) => {
    if (h.el.compareDocumentPosition(noteRec.el) & Node.DOCUMENT_POSITION_FOLLOWING) best = h;
  });
  return best ? musicxmlHarmonyLabel(best) : '';
}

function musicxmlNotationStartAddChord() {
  const rec = musicxmlNotationSelectedNote();
  const input = musicxmlEditorEl('notation-chord');
  if (!rec) {
    if (musicxmlEditor && musicxmlEditor.selection && musicxmlEditor.selection.kind === 'harmony') {
      if (input) input.focus();
      return false;
    }
    showToast("Select a note first.");
    return false;
  }
  if (input) {
    input.value = musicxmlNotationPreviousChordText(musicxmlNotationIndex(), rec);
    input.focus();
    input.select();
  }
  return true;
}

// ---------- controls ----------

function updateMusicXMLNotationControls() {
  if (!musicxmlEditor) return;
  const panel = musicxmlEditorEl('notation-panel');
  if (!panel) return;
  const sel = musicxmlEditor.selection;
  const isNote = !!sel && sel.kind === 'note';
  const isHarmony = !!sel && sel.kind === 'harmony';
  const hasBar = musicxmlNotationSelectedMeasureNumber() !== null;

  panel.querySelectorAll('[data-mxn-dur], [data-mxn-acc]').forEach((b) => { b.disabled = !isNote; });
  const noteActs = ['pitch-up', 'pitch-down', 'octave-up', 'octave-down', 'dot', 'rest', 'tie', 'insert', 'delete'];
  const chordActs = ['chord-left', 'chord-right', 'chord-remove'];
  panel.querySelectorAll('[data-mxn-act]').forEach((b) => {
    const act = b.dataset.mxnAct;
    if (noteActs.indexOf(act) >= 0) b.disabled = !isNote;
    else if (chordActs.indexOf(act) >= 0) b.disabled = !isHarmony;
    else if (act === 'chord-apply') b.disabled = !isNote && !isHarmony;
    else if (act === 'chord-add') b.disabled = !isNote;
    else if (act.indexOf('bar-') === 0 || act === 'time-apply') b.disabled = !hasBar;
    else if (act === 'undo') b.disabled = musicxmlEditor.history.length === 0;
    else if (act === 'redo') b.disabled = musicxmlEditor.future.length === 0;
  });

  const chordInput = musicxmlEditorEl('notation-chord');
  if (chordInput && document.activeElement !== chordInput) {
    const rec = isHarmony ? musicxmlNotationSelectedHarmony() : null;
    chordInput.value = rec ? musicxmlHarmonyLabel(rec) : '';
  }

  const beatsEl = musicxmlEditorEl('notation-beats');
  const beatTypeEl = musicxmlEditorEl('notation-beat-type');
  if (beatsEl && beatTypeEl && document.activeElement !== beatsEl && document.activeElement !== beatTypeEl) {
    const index = hasBar ? musicxmlNotationIndex() : null;
    const measure = index ? window.MusicXMLEdit.findMeasure(index, sel.locator) : null;
    const time = measure ? musicxmlNotationTimeAt(index, measure) : null;
    beatsEl.value = time ? time.beats : '';
    beatTypeEl.value = time ? time.beatType : '';
  }
}

// ---------- pointer + keyboard ----------

function onMusicXMLNotationPointerDown(e) {
  if (!musicxmlEditor || musicxmlEditor.tab !== 'notation') return;
  if (!musicxmlEditor.notation.osmd || !window.MusicXMLEdit) return;
  if (e.button !== undefined && e.button !== 0) return;

  // The browser moves focus to <body> as the default action of this very
  // event, so the panel is focused after that has happened.
  const panel = musicxmlEditorEl('notation-panel');
  if (panel) setTimeout(() => {
    if (musicxmlEditor && musicxmlEditor.tab === 'notation') panel.focus();
  }, 0);

  const index = musicxmlNotationIndex();
  let hit = null;
  try {
    hit = window.MusicXMLEdit.hitTest(musicxmlEditor.notation.osmd, e.clientX, e.clientY,
                                      { index: index, kinds: ['note', 'harmony', 'measure'] });
  } catch (err) {
    return;
  }
  if (!hit || !hit.locator) return;
  musicxmlEditor.selection = { kind: hit.kind, locator: hit.locator };
  refreshMusicXMLNotationOverlay();
  if (hit.kind === 'harmony') startMusicXMLHarmonyDrag(e);
}

// Dragging a chord symbol sideways re-attaches it to whatever note it is
// dropped on. The Move left/right buttons do the same thing accessibly.
function startMusicXMLHarmonyDrag(e) {
  const startX = e.clientX, startY = e.clientY;
  let moved = false;
  const overlay = musicxmlEditorEl('notation-overlay');

  const onMove = (ev) => {
    if (moved || Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 6) return;
    moved = true;
    if (overlay) overlay.classList.add('is-dragging');
  };
  const onUp = (ev) => {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    if (overlay) overlay.classList.remove('is-dragging');
    if (!moved || !musicxmlEditor || !musicxmlEditor.notation.osmd) return;
    let target = null;
    try {
      target = window.MusicXMLEdit.hitTest(musicxmlEditor.notation.osmd, ev.clientX, ev.clientY,
                                           { index: musicxmlNotationIndex(), kinds: ['note'] });
    } catch (err) {
      return;
    }
    if (target && target.locator) musicxmlNotationMoveHarmonyTo(target.locator);
  };
  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
}

const MUSICXML_DURATION_KEYS = { '1': 'whole', '2': 'half', '3': 'quarter', '4': 'eighth', '5': '16th' };

// Bound to the document rather than to the panel: clicking the score gives
// focus to <body>, and a shortcut that stopped working after every click would
// be worse than useless. The tab, the open modal and the event target between
// them decide whether this keystroke is ours.
function onMusicXMLNotationKeyDown(e) {
  if (!musicxmlEditor || musicxmlEditor.tab !== 'notation') return;
  if (e.key === 'Escape') return;              // the modal's own handler closes
  const modal = musicxmlEditorEl('modal');
  if (!modal || !modal.classList.contains('active')) return;
  const target = e.target;
  // Anywhere in the modal, or nowhere in particular. Never another field.
  if (target && target !== document.body && target !== document.documentElement &&
      !modal.contains(target)) return;
  const tag = target && target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

  if (e.ctrlKey || e.metaKey) {
    const key = (e.key || '').toLowerCase();
    if (key === 'z') { e.preventDefault(); if (e.shiftKey) musicxmlEditorRedo(); else musicxmlEditorUndo(); }
    else if (key === 'y') { e.preventDefault(); musicxmlEditorRedo(); }
    return;
  }
  if (e.altKey) return;

  let handled = true;
  switch (e.key) {
    case 'ArrowUp': e.shiftKey ? musicxmlNotationNudgeOctave(1) : musicxmlNotationNudgePitch(1); break;
    case 'ArrowDown': e.shiftKey ? musicxmlNotationNudgeOctave(-1) : musicxmlNotationNudgePitch(-1); break;
    case 'ArrowLeft': musicxmlNotationStepSelection(-1); break;
    case 'ArrowRight': musicxmlNotationStepSelection(1); break;
    case '.': musicxmlNotationToggleDot(); break;
    case '#': musicxmlNotationSetAccidental(1); break;
    case 'b': case 'B': musicxmlNotationSetAccidental(-1); break;
    case 'n': case 'N': musicxmlNotationSetAccidental(0); break;
    case 'r': case 'R': musicxmlNotationToggleRest(); break;
    case 't': case 'T': musicxmlNotationToggleTie(); break;
    case 'Delete': case 'Backspace': musicxmlNotationDeleteNote(); break;
    case 'Enter': musicxmlNotationInsertNote(); break;
    default:
      if (MUSICXML_DURATION_KEYS[e.key]) musicxmlNotationSetDuration(MUSICXML_DURATION_KEYS[e.key]);
      else handled = false;
  }
  if (handled) e.preventDefault();
}

function onMusicXMLNotationToolbarClick(e) {
  const btn = e.target && e.target.closest ? e.target.closest('[data-mxn-act], [data-mxn-dur], [data-mxn-acc]') : null;
  if (!btn || btn.disabled || !musicxmlEditor) return;
  e.preventDefault();

  if (btn.dataset.mxnDur) { musicxmlNotationSetDuration(btn.dataset.mxnDur); return; }
  if (btn.dataset.mxnAcc !== undefined && btn.dataset.mxnAcc !== null && btn.dataset.mxnAcc !== '') {
    musicxmlNotationSetAccidental(btn.dataset.mxnAcc === 'null' ? null : parseInt(btn.dataset.mxnAcc, 10));
    return;
  }
  switch (btn.dataset.mxnAct) {
    case 'pitch-up': musicxmlNotationNudgePitch(1); break;
    case 'pitch-down': musicxmlNotationNudgePitch(-1); break;
    case 'octave-up': musicxmlNotationNudgeOctave(1); break;
    case 'octave-down': musicxmlNotationNudgeOctave(-1); break;
    case 'dot': musicxmlNotationToggleDot(); break;
    case 'rest': musicxmlNotationToggleRest(); break;
    case 'tie': musicxmlNotationToggleTie(); break;
    case 'insert': musicxmlNotationInsertNote(); break;
    case 'delete': musicxmlNotationDeleteNote(); break;
    case 'undo': musicxmlEditorUndo(); break;
    case 'redo': musicxmlEditorRedo(); break;
    case 'bar-before': musicxmlNotationInsertBar('before'); break;
    case 'bar-after': musicxmlNotationInsertBar('after'); break;
    case 'bar-delete': musicxmlNotationDeleteBar(); break;
    case 'time-apply': musicxmlNotationApplyTimeSignature(); break;
    case 'chord-apply': musicxmlNotationApplyChordText(false); break;
    case 'chord-add': musicxmlNotationStartAddChord(); break;
    case 'chord-left': musicxmlNotationShiftHarmony(-1); break;
    case 'chord-right': musicxmlNotationShiftHarmony(1); break;
    case 'chord-remove': musicxmlNotationRemoveChord(); break;
    default: break;
  }
}

function saveMusicXMLEditor() {
  if (!musicxmlEditor) return;
  // Whatever is in the XML textarea is part of what the user is saving. Broken
  // XML stops the save instead of being dropped behind a success toast.
  if (musicxmlEditorPendingXml() !== null && !applyMusicXMLEditorXml()) {
    setMusicXMLEditorTab('xml');
    showToast("That XML does not parse, so the score was not saved.");
    return;
  }
  const fileInfo = state.editorMusicXMLs && state.editorMusicXMLs[musicxmlEditor.index];
  if (!fileInfo) {
    closeMusicXMLEditor({ force: true });
    return;
  }

  // Nothing was edited. Re-encoding anyway would throw away the user's own
  // bytes: a .mxl would come back as plain XML, five times the size, and the
  // export button would hand back a different file from the one they attached.
  if (musicxmlEditor.xml === musicxmlEditor.savedXml) {
    closeMusicXMLEditor({ force: true });
    showToast("No changes to this score.");
    return;
  }

  fileInfo.data = window.MusicXMLTools.encodeAttachment(musicxmlEditor.xml);
  delete fileInfo.wasCompressed; // plain XML from here on, even if it arrived as .mxl
  updateEditorMediaPreviews();

  // A showing song-editor preview must reflect the edited score too
  if (el.editorPreviewDisplay && el.editorPreviewDisplay.style.display !== 'none') {
    renderEditorPreview();
  }
  // Trigger input event to update preview/dirty state
  if (el.formText) el.formText.dispatchEvent(new Event('input', { bubbles: true }));

  closeMusicXMLEditor({ force: true });
  showToast("Score updated. Save the song to keep it.");
}

function bindMusicXMLEditorEvents() {
  const modal = musicxmlEditorEl('modal');
  if (!modal) return;
  const onClick = (id, handler) => {
    const btn = musicxmlEditorEl(id);
    if (btn) btn.addEventListener('click', handler);
  };
  onClick('close-btn', () => closeMusicXMLEditor());
  onClick('save-btn', () => saveMusicXMLEditor());
  onClick('tab-notation', () => setMusicXMLEditorTab('notation'));
  onClick('tab-chords', () => setMusicXMLEditorTab('chords'));
  onClick('tab-xml', () => setMusicXMLEditorTab('xml'));
  onClick('apply-btn', () => applyMusicXMLEditorEdits());
  onClick('apply-xml-btn', () => applyMusicXMLEditorXml());

  // Notation tab. The toolbar is one delegated listener so the buttons stay
  // declarative in the markup.
  const notationPanel = musicxmlEditorEl('notation-panel');
  if (notationPanel) notationPanel.addEventListener('click', onMusicXMLNotationToolbarClick);
  document.addEventListener('keydown', onMusicXMLNotationKeyDown);
  const preview = musicxmlEditorEl('preview');
  if (preview) preview.addEventListener('pointerdown', onMusicXMLNotationPointerDown);
  const chordInput = musicxmlEditorEl('notation-chord');
  if (chordInput) {
    chordInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      musicxmlNotationApplyChordText(false);
    });
  }
  // The score re-lays-out when the modal is resized, so the overlay follows it.
  window.addEventListener('resize', () => {
    if (musicxmlEditor && musicxmlEditor.tab === 'notation') refreshMusicXMLNotationOverlay();
  });

  // Escape closes, with the same unsaved-changes check as the Close button
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && musicxmlEditor && modal.classList.contains('active')) {
      closeMusicXMLEditor();
    }
  });
}

