/**
 * musicxml-edit.js
 * Locator core for direct score editing: the bridge between what OSMD drew on
 * screen and the exact <note> / <harmony> element it came from.
 *
 * Nothing here touches the DOM of the app or creates an OSMD instance; it only
 * reads a MusicXML document and an already-rendered OpenSheetMusicDisplay
 * graphic model. UI lives elsewhere.
 *
 * Classic script, no modules. Needs only DOMParser (via window.MusicXMLTools
 * when it is loaded) and the OSMD object the caller hands in.
 */
(function () {
  'use strict';

  // Same table musicxml-tools.js uses; halfTone = octave * 12 + step + alter,
  // which is exactly what OSMD reports on sourceNote.halfTone.
  const STEP_SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

  // Onsets are compared in whole notes, so the unit is division-independent.
  // A 128th note is 1/128 = 0.0078; 1e-6 is far below any real note value yet
  // well above the float noise of Fraction.RealValue.
  const ONSET_EPSILON = 1e-6;

  const DEFAULT_TOLERANCE = 24;

  // ---------------------------------------------------------------------
  // Tiny DOM helpers (element children only - text nodes would break order)
  // ---------------------------------------------------------------------

  function childrenNamed(el, name) {
    const out = [];
    if (!el) return out;
    for (let n = el.firstElementChild; n; n = n.nextElementSibling) {
      if (n.localName === name) out.push(n);
    }
    return out;
  }

  function childNamed(el, name) {
    if (!el) return null;
    for (let n = el.firstElementChild; n; n = n.nextElementSibling) {
      if (n.localName === name) return n;
    }
    return null;
  }

  function textIn(el, name) {
    const c = childNamed(el, name);
    return c ? String(c.textContent || '').trim() : null;
  }

  function numberIn(el, name, fallback) {
    const t = textIn(el, name);
    if (t === null || t === '') return fallback;
    const v = parseFloat(t);
    return isFinite(v) ? v : fallback;
  }

  /** Rounds away float dust so integral onsets stay integral. */
  function tidy(n) {
    const r = Math.round(n);
    return Math.abs(n - r) < 1e-9 ? r : n;
  }

  function toDocument(xmlOrDoc) {
    if (!xmlOrDoc) throw new Error('buildScoreIndex needs MusicXML');
    if (typeof xmlOrDoc === 'object' && xmlOrDoc.nodeType === 9) return xmlOrDoc;
    if (typeof xmlOrDoc === 'object' && xmlOrDoc.nodeType === 1) {
      return xmlOrDoc.ownerDocument || xmlOrDoc;
    }
    if (window.MusicXMLTools && typeof window.MusicXMLTools.parse === 'function') {
      return window.MusicXMLTools.parse(String(xmlOrDoc));
    }
    const doc = new DOMParser().parseFromString(String(xmlOrDoc), 'application/xml');
    if (doc.getElementsByTagName('parsererror')[0]) throw new Error('Invalid XML');
    return doc;
  }

  /** octave * 12 + step + alter, i.e. OSMD's halfTone. null when unpitched. */
  function semitoneOf(step, alter, octave) {
    if (!step || !(step in STEP_SEMITONES) || octave === null || octave === undefined) return null;
    return octave * 12 + STEP_SEMITONES[step] + (alter || 0);
  }

  // ---------------------------------------------------------------------
  // buildScoreIndex - replay MusicXML timing over every part and measure
  // ---------------------------------------------------------------------

  /**
   * Walks every <part>/<measure>, replaying <duration>, <backup>, <forward>
   * and <chord/> so that every <note> gets an exact onset in divisions from
   * the start of its measure. Returns lookup structures for resolveLocator.
   */
  function buildScoreIndex(xmlOrDoc) {
    const doc = toDocument(xmlOrDoc);
    const root = doc.documentElement;
    const index = {
      doc: doc,
      isTimewise: !!root && root.localName === 'score-timewise',
      parts: [],
      partsById: Object.create(null),
      notes: [],
      harmonies: [],
      measures: []
    };
    if (!root) return index;

    const partEls = childrenNamed(root, 'part');
    partEls.forEach(function (partEl, partIndex) {
      const partId = partEl.getAttribute('id') || ('P' + (partIndex + 1));
      const part = {
        el: partEl,
        id: partId,
        index: partIndex,
        measures: [],
        measuresByNumber: Object.create(null),
        notes: [],
        harmonies: []
      };
      // <divisions> lives in <attributes> and stays in force until changed,
      // across measures as well as inside one.
      let divisions = 1;

      childrenNamed(partEl, 'measure').forEach(function (measureEl, measureIndex) {
        const rawNumber = measureEl.getAttribute('number');
        const parsedNumber = parseInt(rawNumber, 10);
        const measure = {
          el: measureEl,
          partId: partId,
          partIndex: partIndex,
          index: measureIndex,
          number: isFinite(parsedNumber) ? parsedNumber : measureIndex + 1,
          numberXml: rawNumber === null ? null : String(rawNumber),
          divisions: divisions,
          notes: [],
          harmonies: []
        };

        let onset = 0;         // running position in divisions from measure start
        let headOnset = 0;     // onset of the last non-chord note (chords share it)
        let chordIndex = 0;
        let graceIndex = 0;    // 1-based position among graces at headOnset
        let lastWasGrace = false;

        for (let node = measureEl.firstElementChild; node; node = node.nextElementSibling) {
          const tag = node.localName;

          if (tag === 'attributes') {
            const d = numberIn(node, 'divisions', null);
            if (d !== null && d > 0) {
              divisions = d;
              if (measure.notes.length === 0 && onset === 0) measure.divisions = d;
            }
            continue;
          }

          if (tag === 'backup') {
            onset = tidy(onset - numberIn(node, 'duration', 0));
            if (onset < 0) onset = 0;
            headOnset = onset;
            chordIndex = 0;
            graceIndex = 0;
            lastWasGrace = false;
            continue;
          }

          if (tag === 'forward') {
            onset = tidy(onset + numberIn(node, 'duration', 0));
            headOnset = onset;
            chordIndex = 0;
            graceIndex = 0;
            lastWasGrace = false;
            continue;
          }

          if (tag === 'harmony') {
            const offsetEl = childNamed(node, 'offset');
            const offset = offsetEl ? parseFloat(offsetEl.textContent || '0') || 0 : 0;
            const hOnset = tidy(onset + offset);
            const harmony = {
              el: node,
              partId: partId,
              partIndex: partIndex,
              measureNumber: measure.number,
              measureIndex: measureIndex,
              divisions: divisions,
              onset: hOnset,
              onsetWhole: hOnset / (divisions * 4),
              offset: offset,
              harmonyIndex: measure.harmonies.length,
              root: harmonyRootText(node),
              kind: textIn(node, 'kind')
            };
            measure.harmonies.push(harmony);
            part.harmonies.push(harmony);
            index.harmonies.push(harmony);
            continue;
          }

          if (tag !== 'note') continue;

          const isChordMember = !!childNamed(node, 'chord');
          const isGrace = !!childNamed(node, 'grace');
          const duration = numberIn(node, 'duration', 0);

          let noteOnset;
          if (isChordMember) {
            noteOnset = headOnset;
            chordIndex += 1;
          } else {
            noteOnset = onset;
            headOnset = onset;
            chordIndex = 0;
            if (isGrace) {
              graceIndex = lastWasGrace ? graceIndex + 1 : 1;
            } else {
              graceIndex = 0;
              onset = tidy(onset + duration);
            }
            lastWasGrace = isGrace;
          }

          const restEl = childNamed(node, 'rest');
          const pitchEl = childNamed(node, 'pitch');
          const unpitchedEl = childNamed(node, 'unpitched');
          let step = null, alter = 0, octave = null;
          if (pitchEl) {
            step = textIn(pitchEl, 'step');
            alter = numberIn(pitchEl, 'alter', 0);
            octave = numberIn(pitchEl, 'octave', null);
          } else if (unpitchedEl) {
            step = textIn(unpitchedEl, 'display-step');
            octave = numberIn(unpitchedEl, 'display-octave', null);
          } else if (restEl) {
            step = textIn(restEl, 'display-step');
            octave = numberIn(restEl, 'display-octave', null);
          }

          const record = {
            el: node,
            partId: partId,
            partIndex: partIndex,
            measureNumber: measure.number,
            measureIndex: measureIndex,
            measureEl: measureEl,
            voice: textIn(node, 'voice') || '1',
            staff: textIn(node, 'staff') || '1',
            onset: noteOnset,
            onsetWhole: noteOnset / (divisions * 4),
            divisions: divisions,
            duration: duration,
            isChordMember: isChordMember,
            chordIndex: chordIndex,
            graceIndex: graceIndex,
            isRest: !!restEl,
            isGrace: isGrace,
            isUnpitched: !!unpitchedEl,
            step: step,
            alter: pitchEl ? alter : 0,
            octave: octave,
            semitone: semitoneOf(step, pitchEl ? alter : 0, octave),
            type: textIn(node, 'type'),
            dots: childrenNamed(node, 'dot').length,
            noteIndex: measure.notes.length
          };

          measure.notes.push(record);
          part.notes.push(record);
          index.notes.push(record);
        }

        part.measures.push(measure);
        if (!(measure.number in part.measuresByNumber)) {
          part.measuresByNumber[measure.number] = measure;
        }
        index.measures.push(measure);
      });

      index.parts.push(part);
      if (!(partId in index.partsById)) index.partsById[partId] = part;
    });

    return index;
  }

  function harmonyRootText(harmonyEl) {
    const rootEl = childNamed(harmonyEl, 'root');
    if (!rootEl) return null;
    const step = textIn(rootEl, 'root-step');
    if (!step) return null;
    const alter = numberIn(rootEl, 'root-alter', 0);
    let out = step;
    for (let i = 0; i < Math.abs(alter); i++) out += alter > 0 ? '#' : 'b';
    return out;
  }

  // ---------------------------------------------------------------------
  // OSMD graphic model -> locator
  // ---------------------------------------------------------------------

  function osmdVoiceEntry(gn) {
    const sn = gn && gn.sourceNote;
    return sn ? (sn.ParentVoiceEntry || sn.voiceEntry || null) : null;
  }

  function osmdStaffEntry(gn) {
    const sn = gn && gn.sourceNote;
    return sn ? (sn.ParentStaffEntry || sn.parentStaffEntry || null) : null;
  }

  function osmdPartId(gn) {
    const se = osmdStaffEntry(gn);
    const staff = se && (se.ParentStaff || se.parentStaff);
    const instrument = staff && (staff.ParentInstrument || staff.parentInstrument);
    if (instrument && instrument.IdString) return String(instrument.IdString);
    const ve = osmdVoiceEntry(gn);
    const voice = ve && (ve.ParentVoice || ve.parentVoice);
    const viaVoice = voice && voice.Parent;
    if (viaVoice && viaVoice.IdString) return String(viaVoice.IdString);
    return null;
  }

  function isGraceEntry(ve) {
    if (!ve) return false;
    return !!(ve.IsGrace !== undefined ? ve.IsGrace : ve.isGrace);
  }

  /** 1-based position of a grace voice entry among the graces of its voice. */
  function graceIndexOf(gn) {
    const ve = osmdVoiceEntry(gn);
    if (!isGraceEntry(ve)) return 0;
    const se = osmdStaffEntry(gn);
    const entries = se && (se.VoiceEntries || se.voiceEntries);
    if (!entries || !entries.length) return 1;
    const voiceId = voiceIdOf(ve);
    let n = 0;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (!isGraceEntry(e) || voiceIdOf(e) !== voiceId) continue;
      n += 1;
      if (e === ve) return n;
    }
    return n || 1;
  }

  function voiceIdOf(ve) {
    const voice = ve && (ve.ParentVoice || ve.parentVoice);
    const id = voice ? voice.VoiceId : null;
    return id === null || id === undefined ? '1' : String(id);
  }

  function timestampOf(gn) {
    const ve = osmdVoiceEntry(gn);
    let ts = ve && (ve.Timestamp || ve.timestamp);
    if (!ts) {
      const se = osmdStaffEntry(gn);
      ts = se && (se.Timestamp || se.timestamp);
    }
    if (!ts) return 0;
    const v = ts.RealValue !== undefined ? ts.RealValue : (ts.realValue !== undefined ? ts.realValue : 0);
    return typeof v === 'number' && isFinite(v) ? v : 0;
  }

  function chordIndexOf(gn) {
    const gve = gn && (gn.ParentVoiceEntry || gn.parentVoiceEntry);
    const notes = gve && gve.notes;
    if (!notes || !notes.length) return 0;
    const i = notes.indexOf(gn);
    return i < 0 ? 0 : i;
  }

  /**
   * { partId, measureNumber, measureIndex, voice, staff, onset, onsetWhole,
   *   divisions, chordIndex, graceIndex, semitone }
   * `index` is optional: without it onset/divisions stay null and resolution
   * falls back to onsetWhole (whole notes), which is division-independent.
   */
  function locatorFromGraphicalNote(gn, index) {
    if (!gn || !gn.sourceNote) return null;
    const sn = gn.sourceNote;
    const ve = osmdVoiceEntry(gn);
    const se = osmdStaffEntry(gn);
    const staff = se && (se.ParentStaff || se.parentStaff);
    const sm = sn.sourceMeasure || sn.SourceMeasure;

    let measureNumber = null, measureIndex = null;
    if (sm) {
      if (sm.MeasureNumberXML !== undefined && sm.MeasureNumberXML !== null) measureNumber = sm.MeasureNumberXML;
      else if (sm.MeasureNumber !== undefined) measureNumber = sm.MeasureNumber;
      if (sm.measureListIndex !== undefined && sm.measureListIndex !== null) measureIndex = sm.measureListIndex;
    }

    const onsetWhole = timestampOf(gn);
    const locator = {
      partId: osmdPartId(gn),
      measureNumber: measureNumber,
      measureIndex: measureIndex,
      voice: voiceIdOf(ve),
      staff: staff && staff.Id !== undefined && staff.Id !== null ? String(staff.Id) : '1',
      onset: null,
      onsetWhole: onsetWhole,
      divisions: null,
      chordIndex: chordIndexOf(gn),
      graceIndex: graceIndexOf(gn),
      semitone: sn.isRestFlag ? null : (typeof sn.halfTone === 'number' ? sn.halfTone : null)
    };

    if (index) {
      const measure = findMeasure(index, locator);
      if (measure) {
        locator.divisions = measure.divisions;
        locator.onset = tidy(onsetWhole * 4 * measure.divisions);
      }
    }
    return locator;
  }

  /** The inverse, so a selection survives a re-render of the same score. */
  function locatorFromNoteRecord(rec) {
    if (!rec) return null;
    return {
      partId: rec.partId,
      measureNumber: rec.measureNumber,
      measureIndex: rec.measureIndex,
      voice: rec.voice,
      staff: rec.staff,
      onset: rec.onset,
      onsetWhole: rec.onsetWhole,
      divisions: rec.divisions,
      chordIndex: rec.chordIndex,
      graceIndex: rec.graceIndex,
      semitone: rec.isRest ? null : rec.semitone
    };
  }

  function locatorFromHarmonyRecord(rec) {
    if (!rec) return null;
    return {
      kind: 'harmony',
      partId: rec.partId,
      measureNumber: rec.measureNumber,
      measureIndex: rec.measureIndex,
      onset: rec.onset,
      onsetWhole: rec.onsetWhole,
      divisions: rec.divisions,
      harmonyIndex: rec.harmonyIndex
    };
  }

  // ---------------------------------------------------------------------
  // locator -> <note> record
  // ---------------------------------------------------------------------

  function findPart(index, locator) {
    if (!index || !index.parts.length) return null;
    if (locator && locator.partId !== null && locator.partId !== undefined) {
      const byId = index.partsById[locator.partId];
      if (byId) return byId;
    }
    if (locator && typeof locator.partIndex === 'number' && index.parts[locator.partIndex]) {
      return index.parts[locator.partIndex];
    }
    // A single-part score can only mean one thing, whatever the id said.
    return index.parts.length === 1 ? index.parts[0] : null;
  }

  function findMeasure(index, locator) {
    const part = findPart(index, locator);
    if (!part) return null;
    if (locator && typeof locator.measureIndex === 'number' && part.measures[locator.measureIndex]) {
      const byIndex = part.measures[locator.measureIndex];
      // Trust the index only when the number agrees, or no number was given.
      if (locator.measureNumber === null || locator.measureNumber === undefined ||
          byIndex.number === Number(locator.measureNumber)) {
        return byIndex;
      }
    }
    if (locator && locator.measureNumber !== null && locator.measureNumber !== undefined) {
      const byNumber = part.measuresByNumber[Number(locator.measureNumber)];
      if (byNumber) return byNumber;
    }
    if (locator && typeof locator.measureIndex === 'number' && part.measures[locator.measureIndex]) {
      return part.measures[locator.measureIndex];
    }
    return null;
  }

  function sameOnset(rec, target) {
    return Math.abs(rec.onsetWhole - target) < ONSET_EPSILON;
  }

  function targetOnsetWhole(locator, measure) {
    if (locator.onsetWhole !== null && locator.onsetWhole !== undefined) return locator.onsetWhole;
    if (locator.onset !== null && locator.onset !== undefined) {
      const div = locator.divisions || (measure && measure.divisions) || 1;
      return locator.onset / (div * 4);
    }
    return 0;
  }

  /** Exact match first, then the nearest onset inside the same measure. */
  function resolveLocator(index, locator) {
    if (!index || !locator) return null;
    const measure = findMeasure(index, locator);
    if (!measure || !measure.notes.length) return null;

    const target = targetOnsetWhole(locator, measure);
    const wantGrace = locator.graceIndex || 0;
    const wantChord = locator.chordIndex || 0;

    let pool = measure.notes;
    if (locator.voice !== null && locator.voice !== undefined) {
      const byVoice = pool.filter(function (r) { return r.voice === String(locator.voice); });
      if (byVoice.length) pool = byVoice;
    }
    if (locator.staff !== null && locator.staff !== undefined) {
      const byStaff = pool.filter(function (r) { return r.staff === String(locator.staff); });
      if (byStaff.length) pool = byStaff;
    }

    let atOnset = pool.filter(function (r) { return sameOnset(r, target) && r.graceIndex === wantGrace; });
    if (!atOnset.length) {
      atOnset = pool.filter(function (r) { return sameOnset(r, target); });
    }
    if (atOnset.length) {
      const exact = atOnset.filter(function (r) { return r.chordIndex === wantChord; });
      if (exact.length === 1) return exact[0];
      const pick = exact.length ? exact : atOnset;
      if (locator.semitone !== null && locator.semitone !== undefined) {
        const byPitch = pick.filter(function (r) { return r.semitone === locator.semitone; });
        if (byPitch.length) return byPitch[0];
        const allByPitch = atOnset.filter(function (r) { return r.semitone === locator.semitone; });
        if (allByPitch.length) return allByPitch[0];
      }
      return pick[0];
    }

    // Nearest-onset fallback: "click landed somewhere in this measure".
    let best = null, bestScore = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const r = pool[i];
      const score = Math.abs(r.onsetWhole - target) * 1000 +
                    Math.abs(r.chordIndex - wantChord) +
                    (r.graceIndex === wantGrace ? 0 : 0.5);
      if (score < bestScore) { bestScore = score; best = r; }
    }
    return best;
  }

  function resolveHarmonyLocator(index, locator) {
    if (!index || !locator) return null;
    const measure = findMeasure(index, locator);
    if (!measure || !measure.harmonies.length) return null;
    if (typeof locator.harmonyIndex === 'number' && measure.harmonies[locator.harmonyIndex]) {
      return measure.harmonies[locator.harmonyIndex];
    }
    const target = targetOnsetWhole(locator, measure);
    let best = null, bestDelta = Infinity;
    for (let i = 0; i < measure.harmonies.length; i++) {
      const h = measure.harmonies[i];
      const delta = Math.abs(h.onsetWhole - target);
      if (delta < bestDelta) { bestDelta = delta; best = h; }
    }
    return best;
  }

  // ---------------------------------------------------------------------
  // Graphic model walking + SVG geometry
  // ---------------------------------------------------------------------

  /** gn.vfnote[0].attrs.el, with the fallbacks that were measured on 1.8.8. */
  function noteSvgElement(gn) {
    if (!gn) return null;
    try {
      const vf = gn.vfnote;
      if (vf) {
        if (vf[0] && vf[0].attrs && vf[0].attrs.el) return vf[0].attrs.el;
        if (vf.attrs && vf.attrs.el) return vf.attrs.el;
      }
    } catch (e) { /* VexFlow object shapes vary; fall through */ }
    try {
      const gve = gn.ParentVoiceEntry || gn.parentVoiceEntry;
      const vfe = gve && (gve.vfStaveNote || gve.VfStaveNote);
      if (vfe && vfe.attrs && vfe.attrs.el) return vfe.attrs.el;
    } catch (e) { /* ignore */ }
    return null;
  }

  /** Every drawn GraphicalNote, in graphic-model order. */
  function eachGraphicalNote(osmd, callback) {
    const graphic = osmd && (osmd.graphic || osmd.GraphicSheet);
    if (!graphic || !graphic.MusicPages) return;
    for (const page of graphic.MusicPages) {
      for (const system of (page.MusicSystems || [])) {
        for (const staffLine of (system.StaffLines || [])) {
          for (const measure of (staffLine.Measures || [])) {
            for (const staffEntry of (measure.staffEntries || [])) {
              for (const gve of (staffEntry.graphicalVoiceEntries || [])) {
                for (const gn of (gve.notes || [])) callback(gn, staffEntry, measure, gve);
              }
            }
          }
        }
      }
    }
  }

  function collectGraphicalNotes(osmd) {
    const out = [];
    eachGraphicalNote(osmd, function (gn) { out.push(gn); });
    return out;
  }

  function svgOf(el) {
    if (!el) return null;
    if (el.ownerSVGElement) return el.ownerSVGElement;
    return el.tagName === 'svg' ? el : null;
  }

  function svgRoots(osmd) {
    const roots = [];
    const push = (el) => { if (el && roots.indexOf(el) < 0) roots.push(el); };
    try {
      const backends = (osmd && osmd.drawer && (osmd.drawer.Backends || osmd.drawer.backends)) || [];
      for (const b of backends) {
        if (b && typeof b.getSvgElement === 'function') push(b.getSvgElement());
        else if (b && b.ctx && b.ctx.svg) push(b.ctx.svg);
      }
    } catch (e) { /* ignore */ }
    if (!roots.length) {
      const container = osmd && (osmd.container || osmd.Container);
      if (container && container.querySelectorAll) {
        container.querySelectorAll('svg').forEach(push);
      }
    }
    return roots;
  }

  function clientRectOf(el) {
    if (!el || !el.getBoundingClientRect) return null;
    const r = el.getBoundingClientRect();
    if (!r || (!r.width && !r.height)) return null;
    return r;
  }

  function staveOf(measure) {
    try { return (measure && (measure.stave || measure.Stave)) || null; } catch (e) { return null; }
  }

  function staveBoundingBox(stave) {
    if (!stave) return null;
    let bb = null;
    try { bb = typeof stave.getBoundingBox === 'function' ? stave.getBoundingBox() : null; } catch (e) { bb = null; }
    if (!bb) {
      if (typeof stave.x !== 'number') return null;
      bb = { x: stave.x, y: stave.y, w: stave.width, h: stave.height || 40 };
    }
    const x = bb.x !== undefined ? bb.x : (bb.getX && bb.getX());
    const y = bb.y !== undefined ? bb.y : (bb.getY && bb.getY());
    const w = bb.w !== undefined ? bb.w : (bb.getW && bb.getW());
    const h = bb.h !== undefined ? bb.h : (bb.getH && bb.getH());
    if (![x, y, w, h].every(function (n) { return typeof n === 'number' && isFinite(n); })) return null;
    return { x: x, y: y, w: w, h: h };
  }

  function svgOfStave(stave) {
    let el = null;
    try { el = stave.attrs && stave.attrs.el; } catch (e) { el = null; }
    let svg = svgOf(el);
    if (!svg) {
      try { svg = stave.context && stave.context.svg; } catch (e) { svg = null; }
    }
    return svg;
  }

  /**
   * OSMD layout units -> SVG user units. It is 10 in OSMD 1.8.8, but reading
   * it off the drawn stave keeps zoom and any future default honest.
   */
  function unitToPixel(measure) {
    const stave = staveOf(measure);
    const bb = staveBoundingBox(stave);
    const ps = measure && measure.PositionAndShape;
    if (bb && ps && isFinite(ps.BorderRight) && isFinite(ps.BorderLeft)) {
      const units = ps.BorderRight - ps.BorderLeft;
      if (units > 0.001) {
        const ratio = bb.w / units;
        if (isFinite(ratio) && ratio > 0) return ratio;
      }
    }
    return null;
  }

  /** VexFlow stave bbox (SVG user units) -> client rect, via getScreenCTM. */
  function staveClientRect(measure) {
    const stave = staveOf(measure);
    if (!stave) return null;
    const bb = staveBoundingBox(stave);
    if (!bb) return null;
    const svg = svgOfStave(stave);
    if (!svg || typeof svg.getScreenCTM !== 'function') return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const a = ctm.a || 1, d = ctm.d || 1;
    return {
      svg: svg,
      left: ctm.e + bb.x * a, top: ctm.f + bb.y * d,
      width: bb.w * a, height: bb.h * d
    };
  }

  /**
   * A chord's notes all share one VexFlow StaveNote - and therefore one SVG
   * element and one rect. Their noteheads are told apart by the layout model:
   * AbsolutePosition is the notehead centre in OSMD units.
   */
  function noteheadClientRect(gn, measure, ratio, elRect) {
    if (!ratio) return null;
    const ps = gn && gn.PositionAndShape;
    const abs = ps && ps.AbsolutePosition;
    if (!abs || !isFinite(abs.x) || !isFinite(abs.y)) return null;
    const stave = staveOf(measure);
    const svg = stave && svgOfStave(stave);
    if (!svg || typeof svg.getScreenCTM !== 'function') return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const a = ctm.a || 1, d = ctm.d || 1;
    const cx = ctm.e + abs.x * ratio * a;
    const cy = ctm.f + abs.y * ratio * d;
    let w = ratio * 1.2 * a;
    if (elRect && elRect.width > 0) w = Math.min(elRect.width, ratio * 1.6 * a);
    const h = ratio * 0.95 * d;
    return { svg: svg, left: cx - w / 2, top: cy - h / 2, width: w, height: h };
  }

  // ---------------------------------------------------------------------
  // hitTest - nearest drawn thing to a screen point
  // ---------------------------------------------------------------------

  const hitCaches = new WeakMap();

  function invalidateHitCache(osmd) {
    if (osmd) hitCaches.delete(osmd);
  }

  function cacheSignature(osmd, roots) {
    const parts = [roots.length];
    for (const svg of roots) {
      const r = svg.getBoundingClientRect();
      parts.push(Math.round(r.width), Math.round(r.height));
    }
    return parts.join(':');
  }

  function buildHitCache(osmd) {
    const roots = svgRoots(osmd);
    const cache = {
      graphic: osmd && (osmd.graphic || osmd.GraphicSheet),
      roots: roots,
      signature: cacheSignature(osmd, roots),
      notes: [],
      harmonies: [],
      measures: []
    };
    // Rects are stored relative to their own <svg>, so scrolling never stales
    // the cache: only one getBoundingClientRect per svg per hit test.
    const originOf = new Map();
    const origin = (svg) => {
      if (!svg) return null;
      if (!originOf.has(svg)) {
        const r = svg.getBoundingClientRect();
        originOf.set(svg, { left: r.left, top: r.top });
      }
      return originOf.get(svg);
    };

    const graphic = cache.graphic;
    if (!graphic || !graphic.MusicPages) return cache;

    for (const page of graphic.MusicPages) {
      for (const system of (page.MusicSystems || [])) {
        for (const staffLine of (system.StaffLines || [])) {
          for (const measure of (staffLine.Measures || [])) {
            let measureBox = null;
            const ratio = unitToPixel(measure);
            const measureHarmonies = [];

            for (const staffEntry of (measure.staffEntries || [])) {
              for (const gve of (staffEntry.graphicalVoiceEntries || [])) {
                const isChord = (gve.notes || []).length > 1;
                for (const gn of (gve.notes || [])) {
                  const el = noteSvgElement(gn);
                  const elRect = clientRectOf(el);
                  const head = isChord ? noteheadClientRect(gn, measure, ratio, elRect) : null;
                  const r = head || elRect;
                  if (!r) continue;
                  const svg = (head && head.svg) || svgOf(el);
                  const o = origin(svg);
                  if (!o) continue;
                  const local = { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height };
                  cache.notes.push({ gn: gn, svg: svg, local: local, measure: measure, element: el });
                  if (elRect) {
                    measureBox = growBox(measureBox, {
                      x: elRect.left - o.left, y: elRect.top - o.top, w: elRect.width, h: elRect.height
                    }, svg);
                  }
                }
              }
              const chordContainers = staffEntry.graphicalChordContainers || [];
              for (let ci = 0; ci < chordContainers.length; ci++) {
                const label = chordContainers[ci] && (chordContainers[ci].GraphicalLabel || chordContainers[ci].graphicalLabel);
                const node = label && (label.SVGNode || label.svgNode);
                const r = clientRectOf(node);
                if (!r) continue;
                const svg = svgOf(node);
                const o = origin(svg);
                if (!o) continue;
                const entry = {
                  container: chordContainers[ci],
                  chordIndex: ci,
                  staffEntry: staffEntry,
                  measure: measure,
                  svg: svg,
                  element: node,
                  measureOrdinal: measureHarmonies.length,
                  measureTotal: 0,
                  local: { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height }
                };
                measureHarmonies.push(entry);
                cache.harmonies.push(entry);
              }
            }
            for (const e of measureHarmonies) e.measureTotal = measureHarmonies.length;

            const sr = staveClientRect(measure);
            if (sr) {
              const o = origin(sr.svg);
              if (o) {
                cache.measures.push({
                  measure: measure, svg: sr.svg,
                  local: { x: sr.left - o.left, y: sr.top - o.top, w: sr.width, h: sr.height }
                });
                measureBox = null;
              }
            }
            if (measureBox) {
              cache.measures.push({ measure: measure, svg: measureBox.svg, local: measureBox.box });
            }
          }
        }
      }
    }
    return cache;
  }

  function growBox(acc, local, svg) {
    if (!acc) return { svg: svg, box: { x: local.x, y: local.y, w: local.w, h: local.h } };
    const b = acc.box;
    const right = Math.max(b.x + b.w, local.x + local.w);
    const bottom = Math.max(b.y + b.h, local.y + local.h);
    b.x = Math.min(b.x, local.x);
    b.y = Math.min(b.y, local.y);
    b.w = right - b.x;
    b.h = bottom - b.y;
    return acc;
  }

  function getHitCache(osmd) {
    let cache = hitCaches.get(osmd);
    const graphic = osmd && (osmd.graphic || osmd.GraphicSheet);
    if (cache && cache.graphic === graphic) {
      let sig = null;
      try { sig = cacheSignature(osmd, cache.roots); } catch (e) { sig = null; }
      // A re-render at the same width keeps the same <svg> and graphic model
      // but replaces every element inside it, so check one of them is still
      // in the document before trusting the rects.
      const probe = (cache.notes[0] && cache.notes[0].element) ||
                    (cache.harmonies[0] && cache.harmonies[0].element);
      const live = !probe || probe.isConnected !== false;
      if (sig !== null && sig === cache.signature && live) return cache;
    }
    cache = buildHitCache(osmd);
    hitCaches.set(osmd, cache);
    return cache;
  }

  function distanceToBox(box, x, y) {
    const dx = x < box.x ? box.x - x : (x > box.x + box.w ? x - (box.x + box.w) : 0);
    const dy = y < box.y ? box.y - y : (y > box.y + box.h ? y - (box.y + box.h) : 0);
    return Math.sqrt(dx * dx + dy * dy);
  }

  function toClientRect(local, origin) {
    return {
      left: local.x + origin.left, top: local.y + origin.top,
      width: local.w, height: local.h,
      right: local.x + origin.left + local.w,
      bottom: local.y + origin.top + local.h
    };
  }

  /**
   * Nearest drawn note / chord symbol to a screen point, else the measure the
   * point sits in, else null.
   *   opts: { tolerance = 24, index, kinds = ['note','harmony','measure'] }
   */
  function hitTest(osmd, clientX, clientY, opts) {
    const options = opts || {};
    const tolerance = options.tolerance === undefined ? DEFAULT_TOLERANCE : options.tolerance;
    const kinds = options.kinds || ['note', 'harmony', 'measure'];
    const index = options.index || null;
    const cache = getHitCache(osmd);
    if (!cache) return null;

    const origins = new Map();
    const originOf = (svg) => {
      if (!origins.has(svg)) {
        const r = svg.getBoundingClientRect();
        origins.set(svg, { left: r.left, top: r.top });
      }
      return origins.get(svg);
    };

    let best = null;
    const consider = (entry, kind) => {
      const o = originOf(entry.svg);
      const x = clientX - o.left, y = clientY - o.top;
      const d = distanceToBox(entry.local, x, y);
      if (d > tolerance) return;
      // Overlapping boxes (chord noteheads share a stem, voices share a staff)
      // are separated by which centre the point is closest to.
      const cx = entry.local.x + entry.local.w / 2, cy = entry.local.y + entry.local.h / 2;
      const centre = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
      if (!best || d < best.distance - 1e-9 ||
          (Math.abs(d - best.distance) < 1e-9 && centre < best.centre)) {
        best = { entry: entry, kind: kind, distance: d, centre: centre, origin: o };
      }
    };

    if (kinds.indexOf('note') >= 0) for (const e of cache.notes) consider(e, 'note');
    if (kinds.indexOf('harmony') >= 0) for (const e of cache.harmonies) consider(e, 'harmony');

    if (best) {
      const rect = toClientRect(best.entry.local, best.origin);
      if (best.kind === 'note') {
        const gn = best.entry.gn;
        const locator = locatorFromGraphicalNote(gn, index);
        return {
          kind: 'note', gn: gn, locator: locator,
          record: index ? resolveLocator(index, locator) : null,
          element: best.entry.element, measure: best.entry.measure,
          rect: rect, localRect: best.entry.local, distance: best.distance
        };
      }
      const locator = harmonyLocatorFromEntry(best.entry, index);
      return {
        kind: 'harmony', container: best.entry.container, locator: locator,
        record: index ? resolveHarmonyLocator(index, locator) : null,
        element: best.entry.element, measure: best.entry.measure,
        rect: rect, localRect: best.entry.local, distance: best.distance
      };
    }

    if (kinds.indexOf('measure') < 0) return null;

    // "Clicked empty staff": only when the point really is inside a measure.
    const pad = options.measurePadding === undefined ? 0 : options.measurePadding;
    let bestMeasure = null;
    for (const e of cache.measures) {
      const o = originOf(e.svg);
      const d = distanceToBox(e.local, clientX - o.left, clientY - o.top);
      if (d > pad) continue;
      if (!bestMeasure || d < bestMeasure.distance) bestMeasure = { entry: e, distance: d, origin: o };
    }
    if (!bestMeasure) return null;
    const e = bestMeasure.entry;
    const measureLocator = measureLocatorFrom(e.measure);
    return {
      kind: 'measure', measure: e.measure, locator: measureLocator,
      record: index ? findMeasure(index, measureLocator) : null,
      element: null, rect: toClientRect(e.local, bestMeasure.origin),
      localRect: e.local, distance: bestMeasure.distance
    };
  }

  /**
   * The client rects hitTest matches against, in graphic-model order.
   * kind: 'note' (default), 'harmony' or 'measure'.
   */
  function hitRects(osmd, kind, index) {
    const cache = getHitCache(osmd);
    if (!cache) return [];
    const list = kind === 'harmony' ? cache.harmonies : (kind === 'measure' ? cache.measures : cache.notes);
    const origins = new Map();
    return list.map(function (e) {
      if (!origins.has(e.svg)) {
        const r = e.svg.getBoundingClientRect();
        origins.set(e.svg, { left: r.left, top: r.top });
      }
      // The locator is what a caller needs to re-find this thing after the
      // next render, so every rect carries its own.
      let locator = null;
      if (kind === 'harmony') locator = harmonyLocatorFromEntry(e, index || null);
      else if (kind === 'measure') locator = measureLocatorFrom(e.measure);
      else if (e.gn) locator = locatorFromGraphicalNote(e.gn, index || null);
      return {
        gn: e.gn || null, container: e.container || null, measure: e.measure || null,
        element: e.element || null, locator: locator,
        rect: toClientRect(e.local, origins.get(e.svg))
      };
    });
  }

  function measureLocatorFrom(graphicalMeasure) {
    const sm = graphicalMeasure && (graphicalMeasure.parentSourceMeasure || graphicalMeasure.ParentSourceMeasure);
    const staff = graphicalMeasure && (graphicalMeasure.ParentStaff || graphicalMeasure.parentStaff);
    const instrument = staff && (staff.ParentInstrument || staff.parentInstrument);
    let measureNumber = null, measureIndex = null;
    if (sm) {
      measureNumber = sm.MeasureNumberXML !== undefined && sm.MeasureNumberXML !== null
        ? sm.MeasureNumberXML : sm.MeasureNumber;
      if (sm.measureListIndex !== undefined) measureIndex = sm.measureListIndex;
    }
    return {
      kind: 'measure',
      partId: instrument && instrument.IdString ? String(instrument.IdString) : null,
      measureNumber: measureNumber,
      measureIndex: measureIndex,
      staff: staff && staff.Id !== undefined && staff.Id !== null ? String(staff.Id) : '1'
    };
  }

  function harmonyLocatorFromEntry(entry, index) {
    const se = entry.staffEntry;
    const measure = entry.measure;
    const measureLocator = measureLocatorFrom(measure);
    let onsetWhole = 0;
    const ts = se && (se.relInMeasureTimestamp || se.RelInMeasureTimestamp);
    if (ts && typeof ts.RealValue === 'number') onsetWhole = ts.RealValue;
    else {
      const sse = se && (se.sourceStaffEntry || se.SourceStaffEntry);
      const sts = sse && (sse.Timestamp || sse.timestamp);
      if (sts && typeof sts.RealValue === 'number') onsetWhole = sts.RealValue;
    }
    const locator = {
      kind: 'harmony',
      partId: measureLocator.partId,
      measureNumber: measureLocator.measureNumber,
      measureIndex: measureLocator.measureIndex,
      onsetWhole: onsetWhole,
      onset: null,
      divisions: null,
      harmonyIndex: null
    };
    if (index) {
      const m = findMeasure(index, locator);
      if (m) {
        locator.divisions = m.divisions;
        locator.onset = tidy(onsetWhole * 4 * m.divisions);
        // OSMD draws every <harmony> of a measure in document order and hangs
        // them all off the staff entry it found, ignoring <offset>. So when the
        // counts agree, drawing order IS document order; only when they differ
        // (a harmony that was not drawn) do we fall back to onset matching.
        let pick = null;
        if (entry.measureTotal === m.harmonies.length) {
          pick = m.harmonies[entry.measureOrdinal] || null;
        }
        if (!pick) {
          const atOnset = m.harmonies.filter(function (h) {
            return Math.abs(h.onsetWhole - onsetWhole) < ONSET_EPSILON;
          });
          pick = atOnset[entry.chordIndex] || atOnset[0] || null;
        }
        if (pick) locator.harmonyIndex = pick.harmonyIndex;
      }
    }
    return locator;
  }

  // =====================================================================
  // Edit operations
  //
  // Every operation takes MusicXML (a string or a Document) plus a locator
  // and returns a NEW MusicXML string. The input is never modified: a string
  // is parsed into a private document, a Document is deep-cloned first.
  //
  // A locator that does not resolve is a NO-OP: the input comes back
  // unchanged rather than throwing, so a selection left over from an older
  // render can never corrupt a score.
  //
  // BAR DURATION POLICY
  // A measure has to stay internally consistent, so after any operation that
  // changes how much time a voice occupies we rebalance that voice inside
  // that one measure:
  //   under-full -> append rest(s) at the end of the voice's run, split
  //                 greedily into real note values (dotted where exact);
  //   over-full  -> shorten the trailing notes-or-rests of the voice,
  //                 removing any that reach zero. The element(s) the user
  //                 just edited or inserted are protected, so "insert" pushes
  //                 material out of the bar instead of undoing itself.
  // The target is the voice's OWN length before the edit, not the nominal
  // length of the time signature: a pickup bar, a cadenza bar or a bar that
  // was already wrong stays exactly as long as it was, and we never silently
  // "fix" it. measureDurationReport() reports what still does not add up so
  // the UI can flag it.
  // =====================================================================

  // MusicXML child order. Elements we create are inserted at the right place
  // instead of appended, because the schema is a sequence, not a bag.
  const NOTE_CHILD_ORDER = [
    'grace', 'cue', 'chord', 'pitch', 'unpitched', 'rest', 'duration', 'tie',
    'instrument', 'footnote', 'level', 'voice', 'type', 'dot', 'accidental',
    'time-modification', 'stem', 'notehead', 'notehead-text', 'staff', 'beam',
    'notations', 'lyric', 'play', 'listen'
  ];
  const PITCH_CHILD_ORDER = ['step', 'alter', 'octave'];
  const DISPLAY_CHILD_ORDER = ['display-step', 'display-octave'];
  const NOTATIONS_CHILD_ORDER = [
    'footnote', 'level', 'tied', 'slur', 'tuplet', 'glissando', 'slide',
    'ornaments', 'technical', 'articulations', 'dynamics', 'fermata',
    'arpeggiate', 'non-arpeggiate', 'accidental-mark', 'other-notation'
  ];
  const ATTRIBUTES_CHILD_ORDER = [
    'footnote', 'level', 'divisions', 'key', 'time', 'staves', 'part-symbol',
    'instruments', 'clef', 'staff-details', 'transpose', 'directive', 'measure-style'
  ];
  const TIME_CHILD_ORDER = ['beats', 'beat-type', 'senza-misura'];
  const HARMONY_CHILD_ORDER = [
    'root', 'numeral', 'function', 'kind', 'inversion', 'bass', 'degree',
    'frame', 'offset', 'footnote', 'level', 'staff'
  ];

  // <alter> alone is invisible when the key signature already implies it, so
  // setAccidental() writes the matching <accidental> glyph as well.
  const ALTER_TO_ACCIDENTAL = {
    '-2': 'flat-flat', '-1': 'flat', '0': 'natural', '1': 'sharp', '2': 'sharp-sharp'
  };

  // Middle of the staff per clef sign - where a rest turned back into a note
  // starts when nothing better is remembered.
  const CLEF_MIDDLE = {
    G: { step: 'B', octave: 4 }, F: { step: 'D', octave: 3 }, C: { step: 'C', octave: 4 },
    percussion: { step: 'B', octave: 4 }, TAB: { step: 'B', octave: 4 }, none: { step: 'B', octave: 4 }
  };

  // <type> -> length in quarter notes.
  const TYPE_QUARTERS = {
    'maxima': 32, 'long': 16, 'breve': 8, 'whole': 4, 'half': 2, 'quarter': 1,
    'eighth': 0.5, '16th': 0.25, '32nd': 0.125, '64th': 0.0625, '128th': 0.03125,
    '256th': 0.015625, '512th': 0.0078125, '1024th': 0.00390625
  };

  // Every (type, dots) pair a padding rest may use, longest first. Dots stop
  // at two: a triple-dotted rest is legal but nobody wants to read one.
  const NOTE_VALUES = (function () {
    const out = [];
    ['breve', 'whole', 'half', 'quarter', 'eighth', '16th', '32nd', '64th', '128th'].forEach(function (type) {
      for (let dots = 2; dots >= 0; dots--) {
        out.push({ type: type, dots: dots, quarters: TYPE_QUARTERS[type] * (2 - Math.pow(2, -dots)) });
      }
    });
    out.sort(function (a, b) { return b.quarters - a.quarters; });
    return out;
  })();

  window.MusicXMLEditCore = {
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
  };
})();
