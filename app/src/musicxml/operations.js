/**
 * operations.js
 * Pure MusicXML edit operations (note, measure, harmony) and public MusicXMLEdit API.
 */
(function () {
  'use strict';

  const {
    STEP_SEMITONES,
    ONSET_EPSILON,
    DEFAULT_TOLERANCE,
    childrenNamed,
    childNamed,
    textIn,
    numberIn,
    tidy,
    toDocument,
    semitoneOf,
    harmonyRootText,
    buildScoreIndex,
    locatorFromGraphicalNote,
    locatorFromNoteRecord,
    locatorFromHarmonyRecord,
    findPart,
    findMeasure,
    resolveLocator,
    resolveHarmonyLocator,
    hitTest,
    hitRects,
    invalidateHitCache,
    noteSvgElement,
    eachGraphicalNote,
    collectGraphicalNotes
  } = window.MusicXMLEditCore;

  const DUR_EPSILON = 1e-9;

  // ---------------------------------------------------------------------
  // Document in / string out
  // ---------------------------------------------------------------------

  function cloneDocument(xmlOrDoc) {
    if (typeof xmlOrDoc === 'string') return toDocument(xmlOrDoc);
    const src = toDocument(xmlOrDoc);
    const copy = src.cloneNode(true);
    if (src.__musicxmlDeclaration) copy.__musicxmlDeclaration = src.__musicxmlDeclaration;
    return copy;
  }

  function serializeDoc(doc) {
    if (window.MusicXMLTools && typeof window.MusicXMLTools.serialize === 'function') {
      return window.MusicXMLTools.serialize(doc);
    }
    let out = new XMLSerializer().serializeToString(doc);
    if (!/^\s*<\?xml/.test(out)) {
      out = (doc.__musicxmlDeclaration || '<?xml version="1.0" encoding="UTF-8"?>') + '\n' + out;
    }
    return out;
  }

  /** The unchanged input, for a locator that did not resolve. */
  function unchanged(xmlOrDoc) {
    return typeof xmlOrDoc === 'string' ? xmlOrDoc : serializeDoc(toDocument(xmlOrDoc));
  }

  // ---------------------------------------------------------------------
  // Whitespace-preserving DOM surgery
  // ---------------------------------------------------------------------

  const isBlankText = (node) => !!node && node.nodeType === 3 && !node.textContent.trim();

  /** The '\n      ' in front of an element, or null when the file is flat. */
  function whitespaceIndent(el) {
    const prev = el && el.previousSibling;
    if (!isBlankText(prev)) return null;
    const text = prev.textContent;
    const nl = text.lastIndexOf('\n');
    return nl < 0 ? null : text.slice(nl);
  }

  /** One indentation step, read off the file so new elements match it. */
  function detectIndentUnit(doc) {
    const note = doc.getElementsByTagName('note')[0] || doc.getElementsByTagName('measure')[0];
    if (note) {
      const outer = whitespaceIndent(note);
      const inner = note.firstElementChild ? whitespaceIndent(note.firstElementChild) : null;
      if (outer && inner && inner.length > outer.length) return inner.slice(outer.length);
    }
    return '  ';
  }

  function removeIndented(el) {
    if (!el || !el.parentNode) return;
    if (isBlankText(el.previousSibling)) el.previousSibling.remove();
    el.remove();
  }

  function insertBeforeIndented(ref, el) {
    const parent = ref.parentNode;
    const ws = isBlankText(ref.previousSibling) ? ref.previousSibling.cloneNode() : null;
    parent.insertBefore(el, ref);
    if (ws) parent.insertBefore(ws, ref);
  }

  function insertAfterIndented(ref, el) {
    const parent = ref.parentNode;
    const ws = isBlankText(ref.previousSibling) ? ref.previousSibling.cloneNode() : null;
    const next = ref.nextSibling;
    if (ws) parent.insertBefore(ws, next);
    parent.insertBefore(el, next);
  }

  function appendIndented(parent, el) {
    const last = parent.lastElementChild;
    if (last) return insertAfterIndented(last, el);
    parent.appendChild(el);
  }

  /** Inserts el at its schema position among parent's existing children. */
  function insertInOrder(parent, el, order) {
    const rank = order ? order.indexOf(el.localName) : -1;
    if (rank >= 0) {
      for (let c = parent.firstElementChild; c; c = c.nextElementSibling) {
        const r = order.indexOf(c.localName);
        if (r >= 0 && r > rank) return insertBeforeIndented(c, el);
      }
    }
    return appendIndented(parent, el);
  }

  /** `<tag>value</tag>` under parent; null removes it. */
  function setChild(parent, tag, value, order) {
    let el = childNamed(parent, tag);
    if (value === null || value === undefined) {
      if (el) removeIndented(el);
      return null;
    }
    if (!el) {
      el = parent.ownerDocument.createElement(tag);
      insertInOrder(parent, el, order);
    }
    el.textContent = String(value);
    return el;
  }

  function appendText(parent, tag, value) {
    const el = parent.ownerDocument.createElement(tag);
    el.textContent = String(value);
    parent.appendChild(el);
    return el;
  }

  /** Pretty-prints a freshly built element tree to match the file around it. */
  function indentTree(el, baseIndent, unit) {
    if (!baseIndent) return;
    const doc = el.ownerDocument;
    const kids = [];
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) kids.push(c);
    if (!kids.length) return;
    const inner = baseIndent + unit;
    kids.forEach(function (k) {
      el.insertBefore(doc.createTextNode(inner), k);
      indentTree(k, inner, unit);
    });
    el.appendChild(doc.createTextNode(baseIndent));
  }

  function childIndentOf(parentEl, unit) {
    const first = parentEl.firstElementChild;
    const ws = first ? whitespaceIndent(first) : null;
    if (ws) return ws;
    const own = whitespaceIndent(parentEl);
    return own ? own + unit : null;
  }

  /**
   * Places a new element next to refEl (or at the end of parentEl), matching
   * the way its neighbours are written: key-change.musicxml puts a whole
   * <note> on one line while machine_dance.musicxml gives every child its
   * own, and a new element in the other style would stick out of the diff.
   */
  function placeElement(parentEl, refEl, position, el, unit) {
    const indent = (refEl ? whitespaceIndent(refEl) : null) || childIndentOf(parentEl, unit);
    const neighbour = refEl || parentEl.firstElementChild;
    const flat = !!(neighbour && neighbour.firstElementChild && !whitespaceIndent(neighbour.firstElementChild));
    if (!flat) indentTree(el, indent, unit);
    if (refEl && position === 'before') insertBeforeIndented(refEl, el);
    else if (refEl) insertAfterIndented(refEl, el);
    else appendIndented(parentEl, el);
  }

  // ---------------------------------------------------------------------
  // Note-value arithmetic
  // ---------------------------------------------------------------------

  const dotFactor = (dots) => 2 - Math.pow(2, -(dots || 0));

  /** Divisions for a (type, dots) pair, or null for an unknown type. */
  function durationOfType(type, dots, divisions) {
    const q = TYPE_QUARTERS[type];
    if (!q) return null;
    return tidy(q * dotFactor(dots) * divisions);
  }

  /** The exact inverse, or null when no real note value matches. */
  function typeForDuration(duration, divisions) {
    const q = duration / divisions;
    for (let i = 0; i < NOTE_VALUES.length; i++) {
      if (Math.abs(NOTE_VALUES[i].quarters - q) < DUR_EPSILON) {
        return { type: NOTE_VALUES[i].type, dots: NOTE_VALUES[i].dots };
      }
    }
    return null;
  }

  /** Greedy longest-first decomposition of `rem` divisions into note values. */
  function splitDuration(rem, divisions) {
    const out = [];
    let left = rem;
    let guard = 0;
    while (left > DUR_EPSILON && guard++ < 64) {
      const q = left / divisions;
      let pick = null;
      for (let i = 0; i < NOTE_VALUES.length; i++) {
        if (NOTE_VALUES[i].quarters <= q + DUR_EPSILON) { pick = NOTE_VALUES[i]; break; }
      }
      if (!pick) break;
      const d = tidy(pick.quarters * divisions);
      out.push({ type: pick.type, dots: pick.dots, duration: d });
      left = tidy(left - d);
    }
    // Anything left is shorter than a 128th: keep the time, drop the glyph.
    if (left > DUR_EPSILON) out.push({ type: null, dots: 0, duration: tidy(left) });
    return out;
  }

  // ---------------------------------------------------------------------
  // Note element helpers
  // ---------------------------------------------------------------------

  /** Walks back to the notehead that owns a <chord/> member's onset. */
  function chordHeadElement(noteEl) {
    let el = noteEl;
    while (el && childNamed(el, 'chord')) {
      const prev = el.previousElementSibling;
      if (!prev || prev.localName !== 'note') break;
      el = prev;
    }
    return el;
  }

  /** [head, ...<chord/> members] in document order. */
  function chordMemberElements(headEl) {
    const out = [headEl];
    for (let el = headEl.nextElementSibling;
         el && el.localName === 'note' && childNamed(el, 'chord');
         el = el.nextElementSibling) {
      out.push(el);
    }
    return out;
  }

  /** <pitch> or <unpitched>, with the tag names each of them uses. */
  function pitchTarget(noteEl) {
    const pitch = childNamed(noteEl, 'pitch');
    if (pitch) return { el: pitch, step: 'step', alter: 'alter', octave: 'octave', order: PITCH_CHILD_ORDER };
    const unpitched = childNamed(noteEl, 'unpitched');
    if (unpitched) {
      return { el: unpitched, step: 'display-step', alter: null, octave: 'display-octave', order: DISPLAY_CHILD_ORDER };
    }
    return null;
  }

  function readPitchTarget(target) {
    if (!target) return null;
    const step = textIn(target.el, target.step);
    const octave = numberIn(target.el, target.octave, null);
    const alter = target.alter ? numberIn(target.el, target.alter, 0) : 0;
    if (!step || octave === null) return null;
    return { step: step.toUpperCase(), alter: alter, octave: octave };
  }

  function writePitchTarget(target, step, alter, octave) {
    setChild(target.el, target.step, step, target.order);
    if (target.alter) setChild(target.el, target.alter, alter ? String(alter) : null, target.order);
    setChild(target.el, target.octave, String(octave), target.order);
  }

  /** Keeps an existing <accidental> honest; `force` writes one that was absent. */
  function syncAccidental(noteEl, alter, force) {
    const existing = childNamed(noteEl, 'accidental');
    if (!force && !existing) return;
    const name = ALTER_TO_ACCIDENTAL[String(Math.round(alter || 0))];
    if (!name) {
      if (existing) removeIndented(existing);
      return;
    }
    setChild(noteEl, 'accidental', name, NOTE_CHILD_ORDER);
  }

  function setNoteType(noteEl, type, dots) {
    setChild(noteEl, 'type', type || null, NOTE_CHILD_ORDER);
    childrenNamed(noteEl, 'dot').forEach(removeIndented);
    for (let i = 0; i < (dots || 0); i++) {
      insertInOrder(noteEl, noteEl.ownerDocument.createElement('dot'), NOTE_CHILD_ORDER);
    }
  }

  function createNoteElement(doc, spec) {
    const note = doc.createElement('note');
    if (spec.isChordMember) note.appendChild(doc.createElement('chord'));
    if (spec.isRest) {
      const rest = doc.createElement('rest');
      if (spec.measureRest) rest.setAttribute('measure', 'yes');
      if (spec.displayStep) {
        appendText(rest, 'display-step', spec.displayStep);
        appendText(rest, 'display-octave', String(spec.displayOctave));
      }
      note.appendChild(rest);
    } else {
      const pitch = doc.createElement('pitch');
      appendText(pitch, 'step', spec.step || 'B');
      if (spec.alter) appendText(pitch, 'alter', String(spec.alter));
      appendText(pitch, 'octave', String(spec.octave === null || spec.octave === undefined ? 4 : spec.octave));
      note.appendChild(pitch);
    }
    appendText(note, 'duration', String(spec.duration));
    appendText(note, 'voice', String(spec.voice || '1'));
    if (spec.type) appendText(note, 'type', spec.type);
    for (let i = 0; i < (spec.dots || 0); i++) note.appendChild(doc.createElement('dot'));
    if (spec.staff) appendText(note, 'staff', String(spec.staff));
    return note;
  }

  // Toggling a note to a rest must not MOVE the rest on the staff, so the
  // pitch it came from is parked in an XML comment: legal anywhere, ignored
  // by every reader OSMD included, and it survives a save/load round trip.
  // (<rest><display-step> would remember it too, but OSMD 1.8.8 honours those
  // and draws the rest where the notehead was - measured at 72px / 87px /
  // 152px for a C6 / default / C3 rest on the same staff.)
  const PITCH_MEMO = /^\s*songbook-pitch:([A-G])\/(-?\d+)\/(-?\d+)\s*$/;

  function readPitchMemo(noteEl) {
    for (let n = noteEl.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 8) continue;
      const m = PITCH_MEMO.exec(n.data || '');
      if (m) return { node: n, step: m[1], alter: parseInt(m[2], 10), octave: parseInt(m[3], 10) };
    }
    return null;
  }

  function writePitchMemo(noteEl, ref, pitch) {
    const existing = readPitchMemo(noteEl);
    if (existing) removeIndented(existing.node);
    const memo = noteEl.ownerDocument.createComment(
      ' songbook-pitch:' + pitch.step + '/' + (pitch.alter || 0) + '/' + pitch.octave + ' ');
    insertBeforeIndented(ref, memo);
  }

  function addTie(noteEl, type) {
    const doc = noteEl.ownerDocument;
    const hasTie = childrenNamed(noteEl, 'tie').some(function (t) { return t.getAttribute('type') === type; });
    if (!hasTie) {
      const tie = doc.createElement('tie');
      tie.setAttribute('type', type);
      insertInOrder(noteEl, tie, NOTE_CHILD_ORDER);
    }
    const notations = childNamed(noteEl, 'notations');
    if (!notations) {
      const created = doc.createElement('notations');
      const tied = doc.createElement('tied');
      tied.setAttribute('type', type);
      created.appendChild(tied);
      insertInOrder(noteEl, created, NOTE_CHILD_ORDER);
      indentTree(created, whitespaceIndent(created), detectIndentUnit(doc));
      return;
    }
    const hasTied = childrenNamed(notations, 'tied').some(function (t) { return t.getAttribute('type') === type; });
    if (!hasTied) {
      const tied = doc.createElement('tied');
      tied.setAttribute('type', type);
      insertInOrder(notations, tied, NOTATIONS_CHILD_ORDER);
    }
  }

  function removeTie(noteEl, type) {
    childrenNamed(noteEl, 'tie').forEach(function (t) {
      if (t.getAttribute('type') === type) removeIndented(t);
    });
    const notations = childNamed(noteEl, 'notations');
    if (!notations) return;
    childrenNamed(notations, 'tied').forEach(function (t) {
      if (t.getAttribute('type') === type) removeIndented(t);
    });
    if (!notations.firstElementChild) removeIndented(notations);
  }

  const samePitch = (a, b) => !!a && !!b && !a.isRest && !b.isRest &&
    a.step === b.step && a.alter === b.alter && a.octave === b.octave;

  const eventKey = (r) => r.measureIndex + ':' + r.onsetWhole + ':' + r.graceIndex;

  /**
   * The matching notehead in the voice's very NEXT (direction 1) or PREVIOUS
   * (-1) event, across barlines. A chord ties member to member, so the whole
   * event is searched; anything else - a rest, a different pitch - means no
   * partner, because a tie may not skip over what the voice plays in between.
   */
  function tiePartner(index, rec, direction) {
    const part = index.parts[rec.partIndex];
    if (!part || !rec.step || rec.octave === null) return null;
    const at = part.notes.indexOf(rec);
    if (at < 0) return null;
    const here = eventKey(rec);
    let groupKey = null;
    const group = [];
    for (let i = at + direction; i >= 0 && i < part.notes.length; i += direction) {
      const other = part.notes[i];
      if (other.voice !== rec.voice || other.isGrace) continue;
      const key = eventKey(other);
      if (key === here) continue;
      if (groupKey === null) groupKey = key;
      else if (key !== groupKey) break;
      group.push(other);
    }
    for (let i = 0; i < group.length; i++) if (samePitch(rec, group[i])) return group[i];
    return null;
  }

  // ---------------------------------------------------------------------
  // Time signatures and bar balance
  // ---------------------------------------------------------------------

  function readTime(measureEl) {
    const attrs = childrenNamed(measureEl, 'attributes');
    for (let i = 0; i < attrs.length; i++) {
      const time = childNamed(attrs[i], 'time');
      if (!time) continue;
      if (childNamed(time, 'senza-misura')) return { senzaMisura: true };
      const beats = parseFloat(textIn(time, 'beats'));
      const beatType = parseFloat(textIn(time, 'beat-type'));
      if (isFinite(beats) && isFinite(beatType) && beatType > 0) {
        return { beats: beats, beatType: beatType };
      }
    }
    return null;
  }

  /** Time signature in force at a measure, walking back through the part. */
  function timeInForce(part, measureIndex) {
    for (let i = Math.min(measureIndex, part.measures.length - 1); i >= 0; i--) {
      const t = readTime(part.measures[i].el);
      if (t) return t;
    }
    return { beats: 4, beatType: 4 };
  }

  /** Nominal length of a bar in divisions; null for senza-misura. */
  function expectedDuration(time, divisions) {
    if (!time || time.senzaMisura) return null;
    return tidy(time.beats * (4 * divisions) / time.beatType);
  }

  function clefInForce(part, measureIndex, staff) {
    const want = String(staff || '1');
    for (let i = Math.min(measureIndex, part.measures.length - 1); i >= 0; i--) {
      const attrs = childrenNamed(part.measures[i].el, 'attributes');
      for (let a = attrs.length - 1; a >= 0; a--) {
        const clefs = childrenNamed(attrs[a], 'clef');
        for (let c = clefs.length - 1; c >= 0; c--) {
          const number = clefs[c].getAttribute('number');
          if (number === null || String(number) === want) return textIn(clefs[c], 'sign') || 'G';
        }
      }
    }
    return 'G';
  }

  /** Notes of one voice that occupy time in a measure (heads only). */
  function voiceNotesOf(measure, voice) {
    return measure.notes.filter(function (r) {
      return r.voice === String(voice) && !r.isChordMember && !r.isGrace;
    });
  }

  function voiceEndOf(measure, voice) {
    let end = 0;
    voiceNotesOf(measure, voice).forEach(function (r) {
      const e = r.onset + r.duration;
      if (e > end) end = e;
    });
    return tidy(end);
  }

  function padVoice(measure, voice, amount, divisions, unit) {
    const notes = voiceNotesOf(measure, voice);
    const doc = measure.el.ownerDocument;
    const last = notes.length ? notes[notes.length - 1] : null;
    const group = last ? chordMemberElements(last.el) : null;
    const staff = last ? textIn(last.el, 'staff') : null;
    let anchor = group ? group[group.length - 1] : null;
    splitDuration(amount, divisions).forEach(function (piece) {
      const note = createNoteElement(doc, {
        isRest: true, duration: piece.duration, voice: voice,
        type: piece.type, dots: piece.dots, staff: staff
      });
      placeElement(measure.el, anchor, 'after', note, unit);
      anchor = note;
    });
  }

  function trimVoice(measure, voice, excess, divisions, protectedEls) {
    const notes = voiceNotesOf(measure, voice);
    const keepOut = protectedEls || [];
    let left = excess;
    for (let i = notes.length - 1; i >= 0 && left > DUR_EPSILON; i--) {
      const rec = notes[i];
      if (keepOut.indexOf(rec.el) >= 0) continue;
      const group = chordMemberElements(rec.el);
      if (rec.duration <= left + DUR_EPSILON) {
        left = tidy(left - rec.duration);
        group.forEach(removeIndented);
        continue;
      }
      const keep = tidy(rec.duration - left);
      left = 0;
      const td = typeForDuration(keep, divisions);
      group.forEach(function (el) {
        setChild(el, 'duration', String(keep), NOTE_CHILD_ORDER);
        setNoteType(el, td ? td.type : null, td ? td.dots : 0);
      });
    }
    return left;
  }

  /**
   * Restores one voice of one measure to `target` divisions (see BAR DURATION
   * POLICY). Re-indexes first, because the mutation that called us moved
   * elements around.
   */
  function rebalanceVoice(doc, partIndex, measureIndex, voice, target, protectedEls) {
    if (!(target > 0)) return;
    const index = buildScoreIndex(doc);
    const part = index.parts[partIndex];
    const measure = part && part.measures[measureIndex];
    if (!measure) return;
    const divisions = measure.divisions || 1;
    const diff = tidy(target - voiceEndOf(measure, voice));
    if (Math.abs(diff) < DUR_EPSILON) return;
    const unit = detectIndentUnit(doc);
    if (diff > 0) padVoice(measure, voice, diff, divisions, unit);
    else trimVoice(measure, voice, -diff, divisions, protectedEls);
  }

  /**
   * [{ partId, measureNumber, voice, expected, actual, ok }] for every voice
   * of every measure, measured against the time signature in force.
   * `expected` is null (and `ok` true) for a senza-misura bar.
   */
  function measureDurationReport(xmlOrDoc) {
    const index = buildScoreIndex(xmlOrDoc);
    const rows = [];
    index.parts.forEach(function (part) {
      let time = { beats: 4, beatType: 4 };
      part.measures.forEach(function (measure) {
        const declared = readTime(measure.el);
        if (declared) time = declared;
        const divisions = measure.divisions || 1;
        const expected = expectedDuration(time, divisions);
        const voices = [];
        measure.notes.forEach(function (r) {
          if (r.isChordMember || r.isGrace) return;
          if (voices.indexOf(r.voice) < 0) voices.push(r.voice);
        });
        if (!voices.length) voices.push('1');
        voices.forEach(function (voice) {
          const actual = voiceEndOf(measure, voice);
          rows.push({
            partId: part.id, measureNumber: measure.number, voice: voice,
            expected: expected, actual: actual,
            ok: expected === null || Math.abs(actual - expected) < DUR_EPSILON
          });
        });
      });
    });
    return rows;
  }

  // ---------------------------------------------------------------------
  // Locator plumbing shared by every operation
  // ---------------------------------------------------------------------

  /** Accepts a locator or a record straight out of buildScoreIndex. */
  function asNoteLocator(x) {
    if (!x) return null;
    return (x.el && x.measureEl) ? locatorFromNoteRecord(x) : x;
  }

  function asHarmonyLocator(x) {
    if (!x) return null;
    return (x.el && x.harmonyIndex !== undefined && !x.measureEl) ? locatorFromHarmonyRecord(x) : x;
  }

  /**
   * Resolve, mutate, rebalance, serialize. `mutate(ctx)` returns false to
   * abort (leaving the input untouched) or an object:
   *   { rebalance: true, protect: [elements the rebalance must not trim] }
   */
  function editNote(xmlOrDoc, locator, mutate) {
    const loc = asNoteLocator(locator);
    if (!loc) return unchanged(xmlOrDoc);
    const doc = cloneDocument(xmlOrDoc);
    const index = buildScoreIndex(doc);
    const rec = resolveLocator(index, loc);
    if (!rec) return unchanged(xmlOrDoc);
    const part = index.parts[rec.partIndex];
    const measure = part.measures[rec.measureIndex];
    let before = voiceEndOf(measure, rec.voice);
    if (!before) {
      before = expectedDuration(timeInForce(part, rec.measureIndex), measure.divisions || 1) || 0;
    }
    const outcome = mutate({ doc: doc, index: index, rec: rec, measure: measure, unit: detectIndentUnit(doc) });
    if (outcome === false) return unchanged(xmlOrDoc);
    if (outcome && outcome.rebalance) {
      rebalanceVoice(doc, rec.partIndex, rec.measureIndex, rec.voice, before, outcome.protect || []);
    }
    return serializeDoc(doc);
  }

  // ---------------------------------------------------------------------
  // NOTE OPERATIONS
  // ---------------------------------------------------------------------

  /**
   * Writes <pitch><step>/<alter>/<octave>; <alter> disappears when it is 0.
   * A rest becomes a pitched note; an <unpitched> percussion note keeps its
   * <unpitched> wrapper and moves its display position instead.
   */
  function setPitch(xml, locator, pitch) {
    return editNote(xml, locator, function (ctx) {
      if (!pitch || !pitch.step) return false;
      const noteEl = ctx.rec.el;
      const target = pitchTarget(noteEl);
      const alter = Math.round(Number(pitch.alter) || 0);
      const octave = pitch.octave === null || pitch.octave === undefined
        ? ((target && readPitchTarget(target)) || { octave: 4 }).octave : Math.round(Number(pitch.octave));
      const step = String(pitch.step).toUpperCase();
      if (target) {
        const current = readPitchTarget(target);
        if (!current || current.step !== step || current.alter !== alter || current.octave !== octave) {
          dropTies(ctx.index, ctx.rec);
        }
        writePitchTarget(target, step, alter, octave);
        syncAccidental(noteEl, alter, false);
        return null;
      }
      const rest = childNamed(noteEl, 'rest');
      if (!rest) return false;
      const el = ctx.doc.createElement('pitch');
      appendText(el, 'step', step);
      if (alter) appendText(el, 'alter', String(alter));
      appendText(el, 'octave', String(octave));
      insertBeforeIndented(rest, el);
      indentTree(el, whitespaceIndent(el), ctx.unit);
      removeIndented(rest);
      const memo = readPitchMemo(noteEl);
      if (memo) removeIndented(memo.node);
      return null;
    });
  }

  /**
   * Moves a notehead N places up or down the staff, carrying the octave. The
   * accidental travels with it (C# up one step is D#); clear it afterwards
   * with setAccidental(xml, loc, null) when the key signature should govern.
   */
  function nudgePitch(xml, locator, deltaDiatonicSteps) {
    return editNote(xml, locator, function (ctx) {
      const delta = Math.round(Number(deltaDiatonicSteps) || 0);
      if (!delta) return false;
      const target = pitchTarget(ctx.rec.el);
      const current = readPitchTarget(target);
      if (!current) return false;
      const stepNames = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
      const total = stepNames.indexOf(current.step) + delta;
      const octave = current.octave + Math.floor(total / 7);
      if (octave < 0 || octave > 9) return false;
      dropTies(ctx.index, ctx.rec);
      writePitchTarget(target, stepNames[((total % 7) + 7) % 7], current.alter, octave);
      syncAccidental(ctx.rec.el, current.alter, false);
      return null;
    });
  }

  function nudgeOctave(xml, locator, deltaOctaves) {
    return editNote(xml, locator, function (ctx) {
      const delta = Math.round(Number(deltaOctaves) || 0);
      if (!delta) return false;
      const target = pitchTarget(ctx.rec.el);
      const current = readPitchTarget(target);
      if (!current) return false;
      const octave = current.octave + delta;
      if (octave < 0 || octave > 9) return false;
      dropTies(ctx.index, ctx.rec);
      writePitchTarget(target, current.step, current.alter, octave);
      return null;
    });
  }

  /**
   * -2..2 sets <alter> and writes the matching <accidental> so the glyph is
   * drawn even when the key signature already implies it. null clears both
   * and hands the note back to the key signature.
   */
  function setAccidental(xml, locator, alter) {
    return editNote(xml, locator, function (ctx) {
      const noteEl = ctx.rec.el;
      const target = pitchTarget(noteEl);
      if (!target || !target.alter) return false;
      const current = readPitchTarget(target);
      if (!current) return false;
      if (alter === null || alter === undefined) {
        if (current.alter) dropTies(ctx.index, ctx.rec);
        setChild(target.el, target.alter, null, target.order);
        const existing = childNamed(noteEl, 'accidental');
        if (existing) removeIndented(existing);
        return null;
      }
      const value = Math.max(-2, Math.min(2, Math.round(Number(alter) || 0)));
      if (value !== current.alter) dropTies(ctx.index, ctx.rec);
      setChild(target.el, target.alter, value ? String(value) : null, target.order);
      syncAccidental(noteEl, value, true);
      return null;
    });
  }

  /**
   * New <type>/<dot>s plus a <duration> recomputed from the part's
   * <divisions>. A chord moves as one: every member keeps the head's length.
   * The bar is then rebalanced around the edited note (BAR DURATION POLICY).
   */
  function setDuration(xml, locator, value) {
    return editNote(xml, locator, function (ctx) {
      const spec = value || {};
      const type = spec.type;
      const dots = Math.max(0, Math.round(Number(spec.dots) || 0));
      if (!type || !(type in TYPE_QUARTERS)) return false;
      const divisions = ctx.measure.divisions || 1;
      const head = chordHeadElement(ctx.rec.el);
      const group = chordMemberElements(head);
      const grace = !!childNamed(head, 'grace');
      const duration = durationOfType(type, dots, divisions);
      group.forEach(function (el) {
        setNoteType(el, type, dots);
        if (!grace) setChild(el, 'duration', String(Math.max(1, Math.round(duration))), NOTE_CHILD_ORDER);
      });
      return grace ? null : { rebalance: true, protect: group };
    });
  }

  /** Drops what a rest may not carry: accidentals, stems, ties, beams, lyrics. */
  function stripPitchOnlyChildren(noteEl) {
    ['accidental', 'stem', 'notehead', 'notehead-text', 'tie', 'beam', 'lyric'].forEach(function (tag) {
      childrenNamed(noteEl, tag).forEach(removeIndented);
    });
    const notations = childNamed(noteEl, 'notations');
    if (!notations) return;
    childrenNamed(notations, 'tied').forEach(removeIndented);
    if (!notations.firstElementChild) removeIndented(notations);
  }

  /**
   * Note <-> rest. Turning a note into a rest parks the pitch in a comment
   * (see PITCH_MEMO) so toggling back restores it without moving the drawn
   * rest. A rest that never was a note comes back on its own
   * <display-step>/<display-octave> when the file gave it one, else on the
   * middle line of the clef in force.
   */
  function toggleRest(xml, locator) {
    return editNote(xml, locator, function (ctx) {
      const noteEl = ctx.rec.el;
      const doc = ctx.doc;
      const rest = childNamed(noteEl, 'rest');
      if (rest) {
        const memo = readPitchMemo(noteEl);
        const displayStep = textIn(rest, 'display-step');
        const displayOctave = numberIn(rest, 'display-octave', null);
        let home = memo;
        if (!home && displayStep && displayOctave !== null) {
          home = { step: displayStep, alter: 0, octave: displayOctave };
        }
        if (!home) {
          const part = ctx.index.parts[ctx.rec.partIndex];
          home = CLEF_MIDDLE[clefInForce(part, ctx.rec.measureIndex, ctx.rec.staff)] || CLEF_MIDDLE.G;
        }
        const pitch = doc.createElement('pitch');
        appendText(pitch, 'step', home.step);
        if (home.alter) appendText(pitch, 'alter', String(home.alter));
        appendText(pitch, 'octave', String(home.octave));
        insertBeforeIndented(rest, pitch);
        indentTree(pitch, whitespaceIndent(pitch), ctx.unit);
        removeIndented(rest);
        if (memo) removeIndented(memo.node);
        return null;
      }
      // MusicXML has no rest inside a chord, and OSMD dies on one (it asks the
      // missing <pitch> for its half tone). A notehead that shares its onset
      // with others is removed with Delete, not turned into a rest.
      if (childNamed(noteEl, 'chord')) return false;
      if (chordMemberElements(noteEl).length > 1) return false;
      const target = pitchTarget(noteEl);
      if (!target) return false;
      const current = readPitchTarget(target);
      // A rest cannot be tied, so the partner's half goes with the pitch.
      dropTies(ctx.index, ctx.rec);
      const newRest = doc.createElement('rest');
      insertBeforeIndented(target.el, newRest);
      removeIndented(target.el);
      if (current) writePitchMemo(noteEl, newRest, current);
      stripPitchOnlyChildren(noteEl);
      return null;
    });
  }

  /** Drops the tie this note starts or stops, so no half-tie is left behind. */
  function unlinkTies(index, rec) {
    const hasStart = childrenNamed(rec.el, 'tie').some(function (t) { return t.getAttribute('type') === 'start'; });
    const hasStop = childrenNamed(rec.el, 'tie').some(function (t) { return t.getAttribute('type') === 'stop'; });
    if (hasStart) {
      const next = tiePartner(index, rec, 1);
      if (next) removeTie(next.el, 'stop');
    }
    if (hasStop) {
      const prev = tiePartner(index, rec, -1);
      if (prev) removeTie(prev.el, 'start');
    }
  }

  /**
   * Lets go of the tie this note is part of, both halves. A tie may only join
   * two IDENTICAL pitches (see tiePartner), so every edit that moves the
   * notehead - or takes the pitch away altogether - has to drop the tie rather
   * than leave one joining two different notes.
   */
  function dropTies(index, rec) {
    unlinkTies(index, rec);
    removeTie(rec.el, 'start');
    removeTie(rec.el, 'stop');
  }

  /**
   * Removes the <note>. A notehead that carries <chord/> members hands its
   * onset to the first of them instead of taking the whole chord with it.
   * The freed time is padded with rests (BAR DURATION POLICY).
   */
  function deleteNote(xml, locator) {
    return editNote(xml, locator, function (ctx) {
      const noteEl = ctx.rec.el;
      unlinkTies(ctx.index, ctx.rec);
      if (ctx.rec.isChordMember) {
        removeIndented(noteEl);
        return null;               // chord members occupy no extra time
      }
      const members = chordMemberElements(noteEl);
      if (members.length > 1) {
        const heir = members[1];
        const chordTag = childNamed(heir, 'chord');
        if (chordTag) removeIndented(chordTag);
        removeIndented(noteEl);
        return null;
      }
      const grace = ctx.rec.isGrace;
      removeIndented(noteEl);
      return grace ? null : { rebalance: true };
    });
  }

  /**
   * A new <note> before or after the located one, in the same voice and
   * staff. The bar is rebalanced afterwards with the new note protected, so
   * inserting pushes material out of the bar rather than undoing itself.
   */
  function insertNote(xml, locator, spec) {
    return editNote(xml, locator, function (ctx) {
      const options = spec || {};
      const where = options.where === 'before' ? 'before' : 'after';
      const type = options.type || ctx.rec.type || 'quarter';
      if (!(type in TYPE_QUARTERS)) return false;
      const dots = Math.max(0, Math.round(Number(options.dots) || 0));
      const divisions = ctx.measure.divisions || 1;
      const head = chordHeadElement(ctx.rec.el);
      const group = chordMemberElements(head);
      const ref = where === 'before' ? head : group[group.length - 1];
      const note = createNoteElement(ctx.doc, {
        isRest: !!options.isRest,
        step: options.step || 'B',
        alter: Math.round(Number(options.alter) || 0),
        octave: options.octave === null || options.octave === undefined ? 4 : Math.round(Number(options.octave)),
        duration: Math.max(1, Math.round(durationOfType(type, dots, divisions))),
        voice: ctx.rec.voice,
        type: type,
        dots: dots,
        staff: textIn(head, 'staff')
      });
      placeElement(ctx.measure.el, ref, where, note, ctx.unit);
      return { rebalance: true, protect: [note] };
    });
  }

  /**
   * Ties to the next note of the same pitch in the same voice - <tie> for
   * playback plus <tied> for the drawn slur. Turning it off also removes the
   * other end, so a tie never dangles.
   */
  function setTie(xml, locator, on) {
    return editNote(xml, locator, function (ctx) {
      const rec = ctx.rec;
      if (on) {
        if (rec.isRest || rec.isGrace) return false;
        const next = tiePartner(ctx.index, rec, 1);
        if (!next) return false;
        addTie(rec.el, 'start');
        addTie(next.el, 'stop');
        return null;
      }
      unlinkTies(ctx.index, rec);
      removeTie(rec.el, 'start');
      removeTie(rec.el, 'stop');
      return null;
    });
  }

  /** Another notehead at the same onset: a <note> carrying <chord/>. */
  function addChordMember(xml, locator, pitch) {
    return editNote(xml, locator, function (ctx) {
      if (!pitch || !pitch.step) return false;
      const head = chordHeadElement(ctx.rec.el);
      if (childNamed(head, 'rest')) return false;
      const group = chordMemberElements(head);
      const note = createNoteElement(ctx.doc, {
        isChordMember: true,
        step: String(pitch.step).toUpperCase(),
        alter: Math.round(Number(pitch.alter) || 0),
        octave: pitch.octave === null || pitch.octave === undefined ? 4 : Math.round(Number(pitch.octave)),
        duration: numberIn(head, 'duration', 0),
        voice: textIn(head, 'voice') || ctx.rec.voice,
        type: textIn(head, 'type'),
        dots: childrenNamed(head, 'dot').length,
        staff: textIn(head, 'staff')
      });
      placeElement(ctx.measure.el, group[group.length - 1], 'after', note, ctx.unit);
      return null;                 // chord members add no time
    });
  }

  /**
   * Takes one notehead out of a chord. Pointing at the head promotes the
   * next member so the chord keeps its onset and duration.
   */
  function removeChordMember(xml, locator) {
    return editNote(xml, locator, function (ctx) {
      const noteEl = ctx.rec.el;
      // The notehead leaves the score, so any tie it was half of goes with it -
      // the same reason deleteNote unlinks first.
      unlinkTies(ctx.index, ctx.rec);
      if (ctx.rec.isChordMember) {
        removeIndented(noteEl);
        return null;
      }
      const members = chordMemberElements(noteEl);
      if (members.length < 2) return false;   // not part of a chord
      const heir = members[1];
      const chordTag = childNamed(heir, 'chord');
      if (chordTag) removeIndented(chordTag);
      removeIndented(noteEl);
      return null;
    });
  }

  // ---------------------------------------------------------------------
  // MEASURE OPERATIONS
  // ---------------------------------------------------------------------

  function renumberFrom(part, fromIndex, delta) {
    for (let i = fromIndex; i < part.measures.length; i++) {
      const el = part.measures[i].el;
      const raw = el.getAttribute('number');
      const n = parseInt(raw, 10);
      if (isFinite(n) && String(n) === String(raw).trim()) el.setAttribute('number', String(n + delta));
    }
  }

  function createMeasureElement(doc, number, duration) {
    const measure = doc.createElement('measure');
    measure.setAttribute('number', String(number));
    const note = createNoteElement(doc, {
      isRest: true, measureRest: true, duration: duration, voice: '1'
    });
    measure.appendChild(note);
    return measure;
  }

  /**
   * A new bar filled with a whole-measure rest, after `afterMeasureNumber`
   * (0 puts it in front of the score, null/undefined appends). partId null
   * inserts it in EVERY part so the parts stay aligned; every following
   * <measure number> in each part that got one is renumbered.
   */
  function insertMeasure(xml, options) {
    const opts = options || {};
    const doc = cloneDocument(xml);
    const index = buildScoreIndex(doc);
    if (!index.parts.length) return unchanged(xml);
    const unit = detectIndentUnit(doc);
    const parts = opts.partId === null || opts.partId === undefined
      ? index.parts
      : (index.partsById[opts.partId] ? [index.partsById[opts.partId]] : []);
    if (!parts.length) return unchanged(xml);

    const after = opts.afterMeasureNumber;
    const append = after === null || after === undefined;
    let touched = 0;

    parts.forEach(function (part) {
      if (!part.measures.length) return;
      let at;                                     // index of the measure to insert AFTER
      if (append) at = part.measures.length - 1;
      else if (Number(after) === 0 && !(0 in part.measuresByNumber)) at = -1;
      else {
        const found = part.measuresByNumber[Number(after)];
        if (!found) return;
        at = found.index;
      }
      const anchor = at >= 0 ? part.measures[at] : null;
      const divisions = anchor ? anchor.divisions : part.measures[0].divisions;
      const time = timeInForce(part, at >= 0 ? at : 0);
      const duration = expectedDuration(time, divisions || 1);
      const number = anchor ? anchor.number + 1 : Math.max(1, part.measures[0].number);
      const measureEl = createMeasureElement(doc, number, Math.max(1, Math.round(duration || divisions * 4)));
      placeElement(part.el, anchor ? anchor.el : part.measures[0].el, anchor ? 'after' : 'before', measureEl, unit);
      if (!anchor) {
        // A bar inserted in FRONT of the score becomes the one that has to
        // declare divisions, key, time, clef and transpose - the old first bar
        // is no longer first. Without <divisions> the new bar's own
        // whole-measure rest has no scale and the score stops rendering, so
        // the attributes move forward, the mirror of what deleteMeasure does.
        migrateAttributes(part.measures[0].el, measureEl, unit, true);
      }
      renumberFrom(part, at + 1, 1);
      touched++;
    });

    return touched ? serializeDoc(doc) : unchanged(xml);
  }

  /**
   * Copies divisions/key/time/clef/... forward when their bar is deleted.
   * `move` also strips them from the source, for when that bar survives and
   * would otherwise re-declare a key or clef it no longer introduces.
   */
  function migrateAttributes(fromMeasureEl, toMeasureEl, unit, move) {
    const sources = childrenNamed(fromMeasureEl, 'attributes');
    if (!sources.length || !toMeasureEl) return;
    const doc = toMeasureEl.ownerDocument;
    let target = childNamed(toMeasureEl, 'attributes');
    if (!target) {
      target = doc.createElement('attributes');
      placeElement(toMeasureEl, toMeasureEl.firstElementChild, 'before', target, unit);
    }
    const has = function (tag, number) {
      return childrenNamed(target, tag).some(function (c) {
        return (c.getAttribute('number') || '') === (number || '');
      });
    };
    sources.forEach(function (source) {
      for (let c = source.firstElementChild; c; c = c.nextElementSibling) {
        if (has(c.localName, c.getAttribute('number'))) continue;
        // The clone already carries the indentation it had one bar earlier.
        insertInOrder(target, c.cloneNode(true), ATTRIBUTES_CHILD_ORDER);
      }
    });
    if (move) sources.forEach(removeIndented);
  }

  /**
   * Removes the bar from EVERY part and renumbers what follows. Anything the
   * bar declared (divisions, key, time, clef, transpose...) moves onto the
   * next bar, so deleting bar 1 never strips the score of its attributes.
   * A part with a single measure is left alone - an empty part is not a score.
   */
  function deleteMeasure(xml, options) {
    const opts = options || {};
    const number = Number(opts.measureNumber);
    if (!isFinite(number)) return unchanged(xml);
    const doc = cloneDocument(xml);
    const index = buildScoreIndex(doc);
    const unit = detectIndentUnit(doc);
    let touched = 0;
    index.parts.forEach(function (part) {
      const measure = part.measuresByNumber[number];
      if (!measure || part.measures.length < 2) return;
      const next = part.measures[measure.index + 1] || null;
      if (next) migrateAttributes(measure.el, next.el, unit);
      removeIndented(measure.el);
      renumberFrom(part, measure.index + 1, -1);
      touched++;
    });
    return touched ? serializeDoc(doc) : unchanged(xml);
  }

  /**
   * Writes <time> into that bar of every part (a time signature the parts
   * disagree on is not a score). The bars themselves are NOT re-cut: what no
   * longer adds up shows up in measureDurationReport() for the UI to flag.
   */
  function setTimeSignature(xml, options) {
    const opts = options || {};
    const beats = Math.round(Number(opts.beats));
    const beatType = Math.round(Number(opts.beatType));
    const number = Number(opts.measureNumber);
    if (!isFinite(beats) || beats < 1 || !isFinite(beatType) || beatType < 1 || !isFinite(number)) {
      return unchanged(xml);
    }
    const doc = cloneDocument(xml);
    const index = buildScoreIndex(doc);
    const unit = detectIndentUnit(doc);
    let touched = 0;
    index.parts.forEach(function (part) {
      const measure = part.measuresByNumber[number];
      if (!measure) return;
      let attrs = childNamed(measure.el, 'attributes');
      if (!attrs) {
        attrs = doc.createElement('attributes');
        placeElement(measure.el, measure.el.firstElementChild, 'before', attrs, unit);
      }
      const time = childNamed(attrs, 'time');
      if (time) {
        const senza = childNamed(time, 'senza-misura');
        if (senza) removeIndented(senza);
        setChild(time, 'beats', String(beats), TIME_CHILD_ORDER);
        setChild(time, 'beat-type', String(beatType), TIME_CHILD_ORDER);
      } else {
        const created = doc.createElement('time');
        appendText(created, 'beats', String(beats));
        appendText(created, 'beat-type', String(beatType));
        insertInOrder(attrs, created, ATTRIBUTES_CHILD_ORDER);
        indentTree(created, whitespaceIndent(created), unit);
      }
      touched++;
    });
    return touched ? serializeDoc(doc) : unchanged(xml);
  }

  // ---------------------------------------------------------------------
  // HARMONY (CHORD SYMBOL) OPERATIONS
  // ---------------------------------------------------------------------

  function harmonyDocumentIndex(doc, harmonyEl) {
    const all = doc.getElementsByTagName('harmony');
    for (let i = 0; i < all.length; i++) if (all[i] === harmonyEl) return i;
    return -1;
  }

  /**
   * Chord text goes through MusicXMLTools' parseChord + SUFFIX_TO_KIND, the
   * same path the score editor uses, so the result is a <kind> OSMD really
   * draws rather than a text attribute it ignores.
   */
  function writeChordText(doc, harmonyEl, text) {
    const tools = window.MusicXMLTools;
    if (!tools || typeof tools.applyEdits !== 'function') {
      throw new Error('musicxml-tools.js must be loaded before the harmony operations');
    }
    const id = harmonyDocumentIndex(doc, harmonyEl);
    if (id < 0) return null;
    return tools.applyEdits(serializeDoc(doc), { chords: [{ id: id, text: text }] });
  }

  /** '' removes the chord symbol. */
  function setHarmonyText(xml, locator, text) {
    const loc = asHarmonyLocator(locator);
    if (!loc) return unchanged(xml);
    const doc = cloneDocument(xml);
    const index = buildScoreIndex(doc);
    const rec = resolveHarmonyLocator(index, loc);
    if (!rec) return unchanged(xml);
    const out = writeChordText(doc, rec.el, String(text === null || text === undefined ? '' : text));
    return out === null ? unchanged(xml) : out;
  }

  /**
   * The chord symbols already hanging on a note. MusicXML anchors a <harmony>
   * to the <note> that follows it, so they are the run of <harmony> elements
   * immediately before the notehead; <direction>, <print> and friends may sit
   * in between without breaking the link.
   */
  function harmoniesOnNote(noteEl) {
    const head = chordHeadElement(noteEl);
    const found = [];
    for (let el = head.previousElementSibling; el; el = el.previousElementSibling) {
      const name = el.localName;
      if (name === 'harmony') { found.unshift(el); continue; }
      if (name === 'direction' || name === 'print' || name === 'sound' || name === 'barline') continue;
      break;
    }
    return found;
  }

  /**
   * The chord symbol on the located note: its own one rewritten when it
   * already has one, a new <harmony> in front of its <note> when it does not.
   * Appending a second symbol to a note that already carries one would draw
   * two labels on the same notehead, so this replaces rather than piles up.
   */
  function addHarmony(xml, noteLocator, text) {
    const loc = asNoteLocator(noteLocator);
    const label = String(text === null || text === undefined ? '' : text).trim();
    if (!loc || !label) return unchanged(xml);
    const doc = cloneDocument(xml);
    const index = buildScoreIndex(doc);
    const rec = resolveLocator(index, loc);
    if (!rec) return unchanged(xml);
    const unit = detectIndentUnit(doc);
    const head = chordHeadElement(rec.el);

    const already = harmoniesOnNote(rec.el);
    if (already.length) {
      const out = writeChordText(doc, already[already.length - 1], label);
      return out === null ? unchanged(xml) : out;
    }

    // A minimal, valid <harmony>; writeChordText then fills in the real root,
    // kind and bass through the shared chord grammar.
    const harmony = doc.createElement('harmony');
    const root = doc.createElement('root');
    appendText(root, 'root-step', 'C');
    harmony.appendChild(root);
    appendText(harmony, 'kind', 'major');
    placeElement(rec.measureEl, head, 'before', harmony, unit);

    const out = writeChordText(doc, harmony, label);
    return out === null ? unchanged(xml) : out;
  }

  function removeHarmony(xml, locator) {
    const loc = asHarmonyLocator(locator);
    if (!loc) return unchanged(xml);
    const doc = cloneDocument(xml);
    const index = buildScoreIndex(doc);
    const rec = resolveHarmonyLocator(index, loc);
    if (!rec) return unchanged(xml);
    removeIndented(rec.el);
    return serializeDoc(doc);
  }

  /**
   * Re-attaches a chord symbol to a different note, inside the bar or across
   * barlines: MusicXML aligns a <harmony> with the <note> it precedes, so the
   * element is physically moved there and any <offset> - which only shifts it
   * further - is dropped, landing the symbol exactly on the target.
   */
  function moveHarmony(xml, harmonyLocator, targetNoteLocator) {
    const hLoc = asHarmonyLocator(harmonyLocator);
    const nLoc = asNoteLocator(targetNoteLocator);
    if (!hLoc || !nLoc) return unchanged(xml);
    const doc = cloneDocument(xml);
    const index = buildScoreIndex(doc);
    const harmony = resolveHarmonyLocator(index, hLoc);
    const note = resolveLocator(index, nLoc);
    if (!harmony || !note) return unchanged(xml);
    const head = chordHeadElement(note.el);
    const offset = childNamed(harmony.el, 'offset');
    if (!offset && harmony.el.nextElementSibling === head && harmony.el.parentNode === head.parentNode) {
      return serializeDoc(doc);          // already exactly where it belongs
    }
    const unit = detectIndentUnit(doc);
    if (offset) removeIndented(offset);
    removeIndented(harmony.el);
    placeElement(head.parentNode, head, 'before', harmony.el, unit);
    return serializeDoc(doc);
  }

  /**
   * Fine placement through <offset> (divisions, may be negative); 0 removes
   * it. Correct MusicXML that other readers honour - OSMD 1.8.8 itself
   * ignores <offset> and draws the symbol over the staff entry it found.
   */
  function nudgeHarmony(xml, locator, deltaDivisions) {
    const loc = asHarmonyLocator(locator);
    const delta = Number(deltaDivisions);
    if (!loc || !isFinite(delta)) return unchanged(xml);
    const doc = cloneDocument(xml);
    const index = buildScoreIndex(doc);
    const rec = resolveHarmonyLocator(index, loc);
    if (!rec) return unchanged(xml);
    const next = tidy((rec.offset || 0) + delta);
    const existing = childNamed(rec.el, 'offset');
    if (!next) {
      if (existing) removeIndented(existing);
      return serializeDoc(doc);
    }
    if (existing) existing.textContent = String(next);
    else {
      const el = doc.createElement('offset');
      el.textContent = String(next);
      insertInOrder(rec.el, el, HARMONY_CHILD_ORDER);
    }
    return serializeDoc(doc);
  }

  window.MusicXMLEdit = {
    buildScoreIndex: buildScoreIndex,
    locatorFromGraphicalNote: locatorFromGraphicalNote,
    locatorFromNoteRecord: locatorFromNoteRecord,
    locatorFromHarmonyRecord: locatorFromHarmonyRecord,
    resolveLocator: resolveLocator,
    resolveHarmonyLocator: resolveHarmonyLocator,
    findMeasure: findMeasure,
    hitTest: hitTest,
    hitRects: hitRects,
    invalidateHitCache: invalidateHitCache,
    noteSvgElement: noteSvgElement,
    eachGraphicalNote: eachGraphicalNote,
    collectGraphicalNotes: collectGraphicalNotes,
    // Edit operations - XML in, new XML string out, input never touched
    setPitch: setPitch,
    nudgePitch: nudgePitch,
    nudgeOctave: nudgeOctave,
    setAccidental: setAccidental,
    setDuration: setDuration,
    toggleRest: toggleRest,
    deleteNote: deleteNote,
    insertNote: insertNote,
    setTie: setTie,
    addChordMember: addChordMember,
    removeChordMember: removeChordMember,
    insertMeasure: insertMeasure,
    deleteMeasure: deleteMeasure,
    setTimeSignature: setTimeSignature,
    measureDurationReport: measureDurationReport,
    setHarmonyText: setHarmonyText,
    addHarmony: addHarmony,
    removeHarmony: removeHarmony,
    moveHarmony: moveHarmony,
    nudgeHarmony: nudgeHarmony,
    // Pure helpers, exposed for unit tests
    durationOfType: durationOfType,
    typeForDuration: typeForDuration,
    splitDuration: splitDuration,
    TYPE_QUARTERS: TYPE_QUARTERS,
    ALTER_TO_ACCIDENTAL: ALTER_TO_ACCIDENTAL,
    semitoneOf: semitoneOf,
    STEP_SEMITONES: STEP_SEMITONES,
    ONSET_EPSILON: ONSET_EPSILON,
    DEFAULT_TOLERANCE: DEFAULT_TOLERANCE
  };
})();
