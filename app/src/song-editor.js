/**
 * song-editor.js
 * Song editor modal, live preview, DOCX import, formatting, and MusicXML attachment chips.
 */

async function parseDocxFile(file) {
  const zip = await JSZip.loadAsync(file);

  const docXmlText = await zip.file("word/document.xml").async("text");
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(docXmlText, "text/xml");

  let skippedImageCount = 0;

  const relsMap = {};
  try {
    const relsFile = zip.file("word/_rels/document.xml.rels");
    if (relsFile) {
      const relsXmlText = await relsFile.async("text");
      const relsDoc = parser.parseFromString(relsXmlText, "text/xml");
      const relationships = relsDoc.getElementsByTagName("Relationship");
      for (let i = 0; i < relationships.length; i++) {
        const id = relationships[i].getAttribute("Id");
        const target = relationships[i].getAttribute("Target");
        if (id && target) {
          relsMap[id] = target;
        }
      }
    }
  } catch (e) {
    console.warn("Failed to parse relationships files:", e);
  }

  const extractParagraphContent = async (pNode) => {
    let text = "";

    const runs = pNode.getElementsByTagNameNS("*", "r");
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      const texts = run.getElementsByTagNameNS("*", "t");
      for (let j = 0; j < texts.length; j++) {
        text += texts[j].textContent || "";
      }
    }

    const drawings = pNode.getElementsByTagNameNS("*", "drawing");
    for (let i = 0; i < drawings.length; i++) {
      const blips = drawings[i].getElementsByTagNameNS("*", "blip");
      for (let j = 0; j < blips.length; j++) {
        const blip = blips[j];
        let embedId = blip.getAttribute("r:embed") ||
          blip.getAttribute("embed") ||
          blip.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "embed");

        if (!embedId) {
          for (let a = 0; a < blip.attributes.length; a++) {
            const attr = blip.attributes[a];
            if (attr.nodeName.endsWith("embed")) {
              embedId = attr.nodeValue;
              break;
            }
          }
        }

        if (embedId && relsMap[embedId] && zip.file(`word/${relsMap[embedId]}`)) {
          skippedImageCount++;
        }
      }
    }

    return text;
  };

  const bodyNode = xmlDoc.getElementsByTagNameNS("*", "body")[0];
  if (!bodyNode) return { title: "", text: "", isRTL: false };

  const paragraphs = [];
  const bodyChildren = bodyNode.childNodes;
  for (let i = 0; i < bodyChildren.length; i++) {
    const child = bodyChildren[i];
    const nodeNameClean = child.nodeName.split(":").pop();

    if (nodeNameClean === "p") {
      paragraphs.push(await extractParagraphContent(child));
    } else if (nodeNameClean === "tbl") {
      const col1 = [];
      const col2 = [];

      const rows = child.getElementsByTagNameNS("*", "tr");
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const cells = row.getElementsByTagNameNS("*", "tc");
        if (cells.length >= 1) {
          const pNodes = cells[0].getElementsByTagNameNS("*", "p");
          for (let p = 0; p < pNodes.length; p++) {
            col1.push(await extractParagraphContent(pNodes[p]));
          }
        }
        if (cells.length >= 2) {
          const pNodes = cells[1].getElementsByTagNameNS("*", "p");
          for (let p = 0; p < pNodes.length; p++) {
            col2.push(await extractParagraphContent(pNodes[p]));
          }
        }
      }

      paragraphs.push(...col1);
      paragraphs.push(...col2);
    }
  }

  const cleanLyrics = paragraphs.join("\n");

  const filename = file.name;
  let title = filename.replace(/\.docx$/i, "");
  title = title.replace(/^\d+[\s\-_]*/, "");
  title = title.replace(/[_\-]/g, " ");
  title = title.replace(/\s+/g, " ").trim();

  const hasHebrew = /[\u0590-\u05FF]/.test(cleanLyrics) || /[\u0590-\u05FF]/.test(title);

  return { title, text: cleanLyrics, isRTL: hasHebrew, skippedImageCount };
}

function updateEditorMediaPreviews() {
  const container = document.getElementById('editor-media-preview-container');
  if (!container) return;

  container.innerHTML = '';
  if (!state.editorMusicXMLs || state.editorMusicXMLs.length === 0) {
    container.style.display = 'none';
    return;
  }

  container.style.display = 'flex';
  state.editorMusicXMLs.forEach((fileInfo, idx) => {
    const wrapper = document.createElement('div');
    wrapper.style.position = 'relative';
    wrapper.style.padding = '8px 12px';
    wrapper.style.border = '1px solid var(--border-color)';
    wrapper.style.borderRadius = '6px';
    wrapper.style.backgroundColor = 'var(--bg-primary)';
    wrapper.style.display = 'flex';
    wrapper.style.alignItems = 'center';
    wrapper.style.gap = '8px';

    const icon = document.createElement('span');
    icon.className = 'material-symbols-outlined';
    icon.textContent = 'music_note';

    const label = document.createElement('span');
    label.textContent = `${idx + 1}. ${fileInfo.name}`;
    label.style.fontSize = '0.8rem';
    label.style.fontWeight = 'bold';

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.innerHTML = '&times;';
    removeBtn.style.position = 'absolute';
    removeBtn.style.top = '-6px';
    removeBtn.style.right = '-6px';
    removeBtn.style.width = '18px';
    removeBtn.style.height = '18px';
    removeBtn.style.borderRadius = '50%';
    removeBtn.style.backgroundColor = 'rgba(239, 68, 68, 0.9)';
    removeBtn.style.color = '#fff';
    removeBtn.style.border = 'none';
    removeBtn.style.fontSize = '12px';
    removeBtn.style.display = 'flex';
    removeBtn.style.alignItems = 'center';
    removeBtn.style.justifyContent = 'center';
    removeBtn.style.cursor = 'pointer';
    removeBtn.style.padding = '0';
    removeBtn.title = 'Remove MusicXML';

    removeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      state.editorMusicXMLs.splice(idx, 1);

      const placeholder = `[MUSICXML: ${idx + 1}]`;
      let text = el.formText.value;
      text = text.replace(placeholder, '');

      for (let i = idx + 2; i <= state.editorMusicXMLs.length + 1; i++) {
        const oldPlaceholder = `[MUSICXML: ${i}]`;
        const newPlaceholder = `[MUSICXML: ${i - 1}]`;
        text = text.replace(oldPlaceholder, newPlaceholder);
      }

      el.formText.value = text;
      el.formText.dispatchEvent(new Event('input', { bubbles: true }));
      updateEditorMediaPreviews();
    });

    const editBtn = createChipIconButton('edit', 'Edit score', () => openMusicXMLEditor(idx));
    const exportBtn = createChipIconButton('download', 'Export MusicXML', () => exportMusicXMLAttachment(fileInfo.data, fileInfo.name));

    wrapper.appendChild(icon);
    wrapper.appendChild(label);
    wrapper.appendChild(editBtn);
    wrapper.appendChild(exportBtn);
    wrapper.appendChild(removeBtn);
    container.appendChild(wrapper);
  });
}

function createChipIconButton(iconName, title, onClick) {
  const span = document.createElement('span');
  span.className = 'material-symbols-outlined editor-media-chip-btn';
  span.setAttribute('role', 'button');
  span.tabIndex = 0;
  span.title = title;
  span.textContent = iconName;
  span.addEventListener('click', (e) => {
    e.preventDefault();
    onClick();
  });
  span.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onClick();
    }
  });
  return span;
}

function renderEditorPreview() {
  if (!el.editorPreviewDisplay || !el.formText) return;

  const rendered = buildSongBodyFromRawText(getRawTextFromEditor(), {
    isRTL: el.formRtl ? el.formRtl.checked : false,
    transpose: 0
  });

  el.editorPreviewDisplay.innerHTML = '';
  el.editorPreviewDisplay.appendChild(rendered);

  el.formText.style.display = 'none';
  el.editorPreviewDisplay.className = `editor-textarea-preview-display song-container ${el.formRtl && el.formRtl.checked ? 'rtl' : ''}`;
  el.editorPreviewDisplay.style.display = 'block';

  renderPendingMusicXMLs();
}

function getRawTextFromEditor() {
  let text = el.formText.value;
  if (state.editorMusicXMLs && state.editorMusicXMLs.length > 0) {
    const placeholderRegex = /\[MUSICXML:\s*(\d+)\]/g;
    text = text.replace(placeholderRegex, (fullMatch, numberStr) => {
      const idx = parseInt(numberStr, 10) - 1;
      if (idx >= 0 && idx < state.editorMusicXMLs.length) {
        return `[MUSICXML: ${state.editorMusicXMLs[idx].data}]`;
      }
      return fullMatch;
    });
  }
  return text;
}

function insertMusicXMLToken(fileInfo) {
  const textarea = el.formText;
  if (!textarea) return;

  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const text = textarea.value;

  let prefix = '';
  let suffix = '';

  if (start > 0 && text[start - 1] !== '\n') prefix = '\n';
  if (end < text.length && text[end] !== '\n') suffix = '\n';

  state.editorMusicXMLs.push(fileInfo);
  const mediaIndex = state.editorMusicXMLs.length;

  const replacement = `${prefix}[MUSICXML: ${mediaIndex}]${suffix}`;
  textarea.value = text.substring(0, start) + replacement + text.substring(end);

  textarea.dispatchEvent(new Event('input', { bubbles: true }));

  textarea.focus();
  textarea.selectionStart = start + replacement.length;
  textarea.selectionEnd = start + replacement.length;

  updateEditorMediaPreviews();
}

function openSongModal(song = null) {
  el.editSongId.value = '';
  el.formTitle.value = '';
  el.formArtist.value = '';
  el.formKey.value = '';
  if (el.formBpm) el.formBpm.value = '';
  el.formRtl.checked = false;
  if (el.formYoutubeUrl) el.formYoutubeUrl.value = '';
  el.formText.value = '';
  if (el.formRemarks) el.formRemarks.value = '';

  if (el.formImportFile) el.formImportFile.value = '';
  if (el.importStatus) el.importStatus.textContent = '';

  if (el.editorPreviewDisplay) el.editorPreviewDisplay.style.display = 'none';
  if (el.formText) el.formText.style.display = 'block';
  if (el.editorPreviewToggleBtn) {
    const iconSpan = el.editorPreviewToggleBtn.querySelector('span');
    if (iconSpan) iconSpan.textContent = 'visibility';
    el.editorPreviewToggleBtn.title = 'Preview Mode';
  }

  const editorThemeToggleBtn = document.getElementById('editor-theme-toggle-btn');
  if (editorThemeToggleBtn) {
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'light';
    editorThemeToggleBtn.textContent = currentTheme === 'light' ? 'light_mode' : 'dark_mode';
  }

  state.editorMusicXMLs = [];

  const isSetlistEdit = !!(state.activeSetlistId && state.activeSetlistSongIndex !== null);
  if (el.remarksGroup) {
    el.remarksGroup.style.display = isSetlistEdit ? 'block' : 'none';
  }

  if (song) {
    el.modalTitle.textContent = isSetlistEdit ? "Edit Song in Setlist" : "Edit Song";
    if (el.saveSongBtnText) {
      el.saveSongBtnText.textContent = isSetlistEdit ? "Save to Setlist" : "Save Song";
    }

    el.editSongId.value = song.id;
    el.formTitle.value = song.title || '';
    el.formArtist.value = (!song.artist || song.artist === 'Unknown Artist') ? '' : song.artist;
    el.formKey.value = song.key || '';
    if (el.formBpm) el.formBpm.value = song.bpm ? String(song.bpm) : '';
    el.formRtl.checked = song.isRTL;
    if (el.formYoutubeUrl) el.formYoutubeUrl.value = song.youtubeUrl || '';

    let rawText = song.rawText || '';
    rawText = rawText.replace(/\[IMAGE:\s*([^\]]+)\]/gi, '');

    const mediaRegex = /\[MUSICXML:\s*([^\]]+)\]/gi;
    let mediaCount = 0;

    const cleanText = rawText.replace(mediaRegex, (fullMatch, mediaSource) => {
      state.editorMusicXMLs.push({ name: `MusicXML ${mediaCount + 1}`, data: mediaSource.trim() });
      mediaCount++;
      return `[MUSICXML: ${mediaCount}]`;
    });
    el.formText.value = cleanText;

    if (el.formRemarks) {
      el.formRemarks.value = song.remarks || '';
    }

    const isLocalOrDev = location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.protocol === 'file:' || location.hostname === 'appassets.androidplatform.net';
    if (isSetlistEdit || (state.currentUser && state.currentUser.email === 'ohad.manor@gmail.com') || isLocalOrDev) {
      el.deleteSongBtn.style.display = 'flex';
    } else {
      el.deleteSongBtn.style.display = 'none';
    }
    if (el.deleteSongBtnText) {
      el.deleteSongBtnText.textContent = isSetlistEdit ? "Remove from Setlist" : "Delete Song";
    }

    if (el.importDocxGroup) el.importDocxGroup.style.display = 'none';
  } else {
    el.modalTitle.textContent = "Add New Song";
    if (el.saveSongBtnText) {
      el.saveSongBtnText.textContent = "Save Song";
    }
    el.deleteSongBtn.style.display = 'none';
    if (el.importDocxGroup) el.importDocxGroup.style.display = 'block';
  }

  updateEditorMediaPreviews();
  updateFormTextDirection();
  updateYoutubeUrlValidationUI();

  showView('song-editor-view');
  el.formTitle.focus();
}

function updateYoutubeUrlValidationUI() {
  if (!el.formYoutubeUrl || !el.youtubeUrlStatus) return;
  const val = el.formYoutubeUrl.value.trim();
  if (!val) {
    el.youtubeUrlStatus.textContent = '';
    el.youtubeUrlStatus.className = 'editor-youtube-status';
    return;
  }
  const parsed = typeof parseYouTubeUrl === 'function' ? parseYouTubeUrl(val) : null;
  if (parsed) {
    el.youtubeUrlStatus.textContent = `Valid (${parsed.videoId})`;
    el.youtubeUrlStatus.className = 'editor-youtube-status valid';
  } else {
    el.youtubeUrlStatus.textContent = 'Invalid YouTube URL';
    el.youtubeUrlStatus.className = 'editor-youtube-status invalid';
  }
}

function closeSongModal() {
  if (state.activeTab === 'setlists' && !state.activeSetlistId) {
    showView('setlists-dashboard-view');
    renderSetlistsDashboard();
  } else {
    showView('song-viewport');
    renderActiveSong();
  }
}

function updateFormTextDirection() {
  const isRtl = el.formRtl.checked;
  el.formText.dir = isRtl ? 'rtl' : 'ltr';
  el.formText.style.textAlign = isRtl ? 'right' : 'left';
}
