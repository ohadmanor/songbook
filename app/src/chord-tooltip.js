/**
 * chord-tooltip.js
 * Hover and tap-to-pin interactive chord diagram tooltips.
 */

state.pinnedChordElement = null;

function handleChordTooltipOpen(e) {
  if (!e.target.classList.contains('chord')) return;

  const chordName = e.target.getAttribute('data-chord');
  state.activeTooltipChord = chordName;
  state.hoveredChordElement = e.target;

  const svgHtml = window.ChordDB.renderChordDiagram(chordName, state.instrument);
  el.chordTooltip.innerHTML = svgHtml;
  el.chordTooltip.classList.add('active');

  positionTooltip(e.target);
}

function handleChordTooltipClose(e) {
  if (!e.target.classList.contains('chord')) return;

  state.hoveredChordElement = null;

  if (!state.pinnedChordElement) {
    el.chordTooltip.classList.remove('active');
    state.activeTooltipChord = null;
  }
}

function handleChordTooltipTap(e) {
  if (e.target.classList.contains('chord')) {
    e.stopPropagation();

    if (state.pinnedChordElement === e.target) {
      el.chordTooltip.classList.remove('active');
      state.pinnedChordElement = null;
      state.activeTooltipChord = null;
    } else {
      state.pinnedChordElement = e.target;
      const chordName = e.target.getAttribute('data-chord');

      const svgHtml = window.ChordDB.renderChordDiagram(chordName, state.instrument);
      el.chordTooltip.innerHTML = svgHtml;
      el.chordTooltip.classList.add('active');
      positionTooltip(e.target);
    }
    return;
  }

  if (state.pinnedChordElement) {
    el.chordTooltip.classList.remove('active');
    state.pinnedChordElement = null;
    state.activeTooltipChord = null;
  }
}

function positionTooltip(targetEl) {
  const rect = targetEl.getBoundingClientRect();
  const tooltipRect = el.chordTooltip.getBoundingClientRect();

  let top = rect.top - 5;
  let left = rect.left + rect.width / 2;

  if (top - tooltipRect.height < 0) {
    top = rect.bottom + tooltipRect.height + 5;
    el.chordTooltip.style.transform = 'translate(-50%, -100%)';
  } else {
    el.chordTooltip.style.transform = 'translate(-50%, -105%)';
  }

  if (left - tooltipRect.width / 2 < 10) {
    left = tooltipRect.width / 2 + 10;
  } else if (left + tooltipRect.width / 2 > window.innerWidth - 10) {
    left = window.innerWidth - tooltipRect.width / 2 - 10;
  }

  el.chordTooltip.style.top = `${top}px`;
  el.chordTooltip.style.left = `${left}px`;
}
