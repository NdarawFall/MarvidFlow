(function () {
  const $ = (id) => document.getElementById(id);
  const noticeTimers = new WeakMap();
  let lastFinalAudioPath = null;
  let lastTestAudioPath = null;
  let currentGeneratedAudioPath = null;
  let previousTtsSelected = null;

  function showNotice(id, msg, type = '') {
    const el = $(id);
    if (!el) return;
    const oldTimer = noticeTimers.get(el);
    if (oldTimer) clearTimeout(oldTimer);
    el.replaceChildren();
    const text = document.createElement('span');
    text.textContent = msg;
    el.appendChild(text);
    if (type === 'err') {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'hv-error-copy';
      copy.title = 'Copier l’erreur';
      copy.setAttribute('aria-label', 'Copier l’erreur');
      copy.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"></rect><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"></path></svg>';
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(msg);
          copy.title = 'Erreur copiée';
          copy.setAttribute('aria-label', 'Erreur copiée');
        } catch {
          const field = document.createElement('textarea');
          field.value = msg;
          field.style.position = 'fixed'; field.style.opacity = '0';
          document.body.appendChild(field); field.select();
          document.execCommand('copy'); field.remove();
          copy.title = 'Erreur copiée';
          copy.setAttribute('aria-label', 'Erreur copiée');
        }
      };
      el.appendChild(copy);
    }
    el.style.display = type === 'err' ? 'flex' : 'block';
    if (type === 'err') {
      const timer = setTimeout(() => {
        el.style.display = 'none';
        el.replaceChildren();
        noticeTimers.delete(el);
      }, 6000);
      noticeTimers.set(el, timer);
    }
    if (type === 'ok') {
      el.style.borderColor = 'rgba(34,197,94,0.45)';
      el.style.color = '#86efac';
    } else if (type === 'err') {
      el.style.borderColor = 'rgba(239,68,68,0.45)';
      el.style.color = '#fca5a5';
    } else {
      el.style.borderColor = 'rgba(255,255,255,0.12)';
      el.style.color = '#e4e4e7';
    }
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `Erreur HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function currentProjectId() {
    return ($('hvProjectId')?.value || 'mon-projet-01').trim();
  }

  function currentSceneId() {
      return ($('hvSceneId')?.value || 'sequence_01').trim();
  }

  function getScriptText() {
    return ($('videoCustomScript')?.value || '').trim();
  }

  function syncVoiceCardsWithScript() {
    const cardEleven = $('voiceChoiceCardEleven');
    const cardEdge = $('voiceChoiceCardEdge');
    const voiceSourceAllowsScript = Boolean(cardEleven?.classList.contains('selected') || cardEdge?.classList.contains('selected'));
    const noAudioSelected = Boolean($('audioCardNone')?.classList.contains('selected'));
    const ttsSelected = voiceSourceAllowsScript;
    const chk = $('toggleScriptCheckbox');
    if (chk) chk.checked = ttsSelected;
    const scriptDetails = $('scriptCollapsibleWrapper');
    if (scriptDetails) {
      scriptDetails.hidden = !ttsSelected;
      if (ttsSelected && previousTtsSelected !== true) scriptDetails.open = true;
    }
    if ($('hvBtnTestEdge')) $('hvBtnTestEdge').disabled = !ttsSelected;
    if ($('hvBtnGenFinalVoice')) $('hvBtnGenFinalVoice').disabled = !ttsSelected;
    if ($('hvBtnTranscript')) $('hvBtnTranscript').disabled = !ttsSelected || noAudioSelected || !lastFinalAudioPath;
    if ($('hvVoiceHint')) {
      $('hvVoiceHint').textContent = ttsSelected
        ? 'Script actif : vous pouvez tester avec Edge TTS ou générer la voix finale.'
        : 'Choisissez ElevenLabs ou Edge TTS pour écrire le script et générer une voix.';
    }
    previousTtsSelected = ttsSelected;
  }
  window.syncVoiceCardsWithScript = syncVoiceCardsWithScript;

  function getSelectedVoiceEngine() {
    if ($('voiceChoiceCardEdge')?.classList.contains('selected')) return 'edge';
    if ($('voiceChoiceCardCustom')?.classList.contains('selected')) return 'custom';
    if ($('voiceChoiceCardNone')?.classList.contains('selected')) return 'none';
    return 'elevenlabs';
  }

  function getSelectedVoiceId(engine) {
    if (engine === 'edge') return ($('createVideoEdgeVoiceSelect')?.value || 'fr-FR-HenriNeural').trim();
    return ($('createVideoElevenVoiceSelect')?.value || '').trim();
  }

  function playAudio(audioUrlOrPath) {
    const audioEl = $('hvVoiceTestAudio');
    if (!audioEl || !audioUrlOrPath) return;
    const src = audioUrlOrPath.startsWith('http') || audioUrlOrPath.startsWith('/')
      ? audioUrlOrPath
      : '/' + audioUrlOrPath.replace(/^\/+/, '');
    audioEl.src = src + '?t=' + Date.now();
    audioEl.style.display = 'block';
    audioEl.controls = true;
    if ($('hvGeneratedVoiceActions')) $('hvGeneratedVoiceActions').hidden = false;
    audioEl.play().catch(() => {});
  }

  async function deleteGeneratedAudio(path) {
    if (!path) return;
    const result = await api('/api/delete-asset', {
      method: 'POST',
      body: JSON.stringify({ relativePath: path })
    });
    if (!result.success) throw new Error(result.error || 'Suppression impossible.');
  }

  async function generateVoice(engine, isFinal) {
    const text = getScriptText();
    if (!text) {
      return showNotice('hvVoiceStatus', 'Collez d’abord votre script de voix off en haut de la page.', 'err');
    }
    if (engine === 'custom' || engine === 'none') {
      return showNotice('hvVoiceStatus', 'Sélectionnez Edge TTS ou ElevenLabs pour générer la voix.', 'err');
    }
    // Le test reste toujours Edge TTS et reprend la voix Edge choisie dans le sélecteur.
    const voice = getSelectedVoiceId(isFinal ? engine : 'edge');
    const label = isFinal ? `Génération de la voix finale (${engine})...` : 'Génération de l’aperçu rapide (Edge TTS)...';
    if (isFinal) {
      lastFinalAudioPath = null;
      if ($('hvBtnTranscript')) $('hvBtnTranscript').disabled = true;
      if ($('hvTranscriptResult')) $('hvTranscriptResult').hidden = true;
    }
    showNotice('hvVoiceStatus', label);
    try {
      const r = await api('/api/tts/generate', {
        method: 'POST',
        body: JSON.stringify({
          text,
          engine,
          voice,
          filename: isFinal ? `${currentProjectId()}_voix_finale.mp3` : `${currentProjectId()}_voix_test_${Date.now()}.mp3`
        })
      });
      const outPath = r.relativePath || r.relPath || r.path || r.audioUrl || r.file;
      if (outPath) playAudio(outPath);
      if (isFinal && outPath) {
        const previousTestPath = lastTestAudioPath;
        lastFinalAudioPath = outPath.replace(/^\//, '');
        lastTestAudioPath = null;
        currentGeneratedAudioPath = lastFinalAudioPath;
        if (previousTestPath && previousTestPath !== lastFinalAudioPath) {
          try { await deleteGeneratedAudio(previousTestPath); }
          catch (cleanupError) { console.warn('Suppression de la voix test impossible :', cleanupError.message); }
        }
        const deleteButton = $('hvBtnDeleteGeneratedVoice');
        if (deleteButton) deleteButton.textContent = 'Supprimer la voix finale';
        if ($('hvBtnTranscript')) $('hvBtnTranscript').disabled = false;
        showNotice('hvVoiceStatus', `Voix finale prête : ${lastFinalAudioPath}. Vous pouvez maintenant générer transcript.json.`, 'ok');
      } else {
        lastTestAudioPath = outPath;
        currentGeneratedAudioPath = outPath;
        const deleteButton = $('hvBtnDeleteGeneratedVoice');
        if (deleteButton) deleteButton.textContent = 'Supprimer la voix test';
        const actions = $('hvGeneratedVoiceActions');
        if (actions) actions.hidden = false;
        const player = $('hvVoiceTestAudio');
        if (player && outPath) {
          player.src = (outPath.startsWith('/') ? outPath : '/' + outPath) + '?t=' + Date.now();
          player.load();
          player.play().catch(() => {});
        }
        showNotice('hvVoiceStatus', `Voix test Edge TTS prête avec ${voice}. Vous pouvez l’écouter ou supprimer le fichier.`, 'ok');
      }
    } catch (e) {
      showNotice('hvVoiceStatus', e.message, 'err');
    }
  }

  window.syncHybridPreviewChevron = () => {
    const section = $('hybridPreviewSection');
    const button = section?.querySelector('.collapse-chevron-btn');
    if (!section || !button) return;
    const opened = section.classList.contains('open');
    button.setAttribute('aria-expanded', String(opened));
    button.setAttribute('aria-label', opened ? 'Replier le visualiseur' : 'Ouvrir le visualiseur');
  };

  async function loadAssets() {
    const grid = $('hvAssetsGrid');
    if (!grid) return;
    try {
      const r = await api(`/api/assets/status?projectId=${encodeURIComponent(currentProjectId())}`);
      const items = (r.summary && r.summary.assets) || [];
      grid.innerHTML = '';
      if (items.length === 0) {
        grid.innerHTML = '<div style="font-size:12px; color:var(--text-muted);">Aucun média listé pour ce projet.</div>';
        return;
      }
      const labels = { ready: 'Prêt', pending: 'En attente', missing_manual: 'À déposer', error: 'Erreur' };
      for (const a of items) {
        const card = document.createElement('div');
        card.style.cssText = 'border:1px dashed rgba(255,255,255,0.2); border-radius:10px; padding:10px 12px; background:rgba(0,0,0,0.25); display:flex; flex-direction:column; gap:6px;';
        if (a.status === 'ready') card.style.borderStyle = 'solid';
        card.innerHTML = `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
            <strong style="font-size:12.5px;">${a.id}</strong>
            <span style="font-size:11px; color:${a.status === 'ready' ? '#86efac' : (a.status === 'error' ? '#fca5a5' : '#fcd34d')};">${labels[a.status] || a.status}</span>
          </div>
          <div style="font-size:11.5px; color:var(--text-muted);">${a.tool} → ${a.out || ''}</div>
          ${a.status !== 'ready' ? `<div style="font-size:11.5px; color:var(--text-muted);">${a.aspectRatio || '16:9'} · ${a.note || 'Glisser-déposer ici'}</div>` : ''}
          ${a.error ? `<div style="font-size:11.5px; color:#fca5a5;">${a.error}</div>` : ''}
          <div style="display:flex; gap:6px; margin-top:4px;">
            <button type="button" class="btn-secondary" data-retry="${a.id}" style="padding:4px 8px; font-size:11.5px;">Relancer</button>
            <button type="button" class="btn-secondary" data-replace="${a.id}" style="padding:4px 8px; font-size:11.5px;">Remplacer</button>
          </div>
        `;
        card.addEventListener('dragover', (e) => { e.preventDefault(); card.style.borderColor = '#e11d48'; });
        card.addEventListener('dragleave', () => { card.style.borderColor = 'rgba(255,255,255,0.2)'; });
        card.addEventListener('drop', (e) => {
          e.preventDefault();
          card.style.borderColor = 'rgba(255,255,255,0.2)';
          const file = e.dataTransfer.files && e.dataTransfer.files[0];
          if (file) uploadReplacement(a.id, file);
        });
        card.querySelector('[data-retry]').onclick = async () => {
          try {
            await api('/api/assets/retry', { method: 'POST', body: JSON.stringify({ projectId: currentProjectId(), assetId: a.id }) });
            loadAssets();
          } catch (e) { showNotice('hvImportNotice', e.message, 'err'); }
        };
        card.querySelector('[data-replace]').onclick = () => {
          const inp = document.createElement('input');
          inp.type = 'file';
          inp.onchange = () => { if (inp.files && inp.files[0]) uploadReplacement(a.id, inp.files[0]); };
          inp.click();
        };
        grid.appendChild(card);
      }
    } catch (e) {
      grid.innerHTML = `<div style="font-size:12px; color:#fca5a5;">${e.message}</div>`;
    }
  }

  function uploadReplacement(assetId, file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await api('/api/assets/replace', {
          method: 'POST',
          body: JSON.stringify({ projectId: currentProjectId(), assetId, dataBase64: reader.result })
        });
        loadAssets();
      } catch (e) { showNotice('hvImportNotice', e.message, 'err'); }
    };
    reader.readAsDataURL(file);
  }

  async function verifyCandidate(url, start, end, query) {
    showNotice('hvYtNotice', `Vérification visuelle Gemini (${start} → ${end})...`);
    try {
      const r = await api('/api/youtube/verify-visual', {
        method: 'POST',
        body: JSON.stringify({ url, start, end, query })
      });
      showNotice('hvYtNotice', `Extrait retenu : ${r.start} → ${r.end} (confiance ${r.confidence}${r.fromCache ? ', cache' : ''}). ${r.reason || ''}`, 'ok');
      if (r.clipPath) {
        const rel = r.clipPath.replace(/\\/g, '/').split('/01_Assets/')[1];
        if (rel) {
          const v = $('hvYtVideo');
          v.src = '/01_Assets/' + rel;
          $('hvYtPreviewWrap').style.display = 'block';
          v.onloadedmetadata = () => {
            $('hvTrimIn').max = v.duration;
            $('hvTrimOut').max = v.duration;
            $('hvTrimIn').value = 0;
            $('hvTrimOut').value = v.duration;
            updateTrimLabel();
          };
        }
      }
    } catch (e) {
      showNotice('hvYtNotice', e.status === 429 ? 'Limite gratuite Gemini atteinte (429). Réessayez plus tard.' : e.message, 'err');
    }
  }

  function updateTrimLabel() {
    if ($('hvTrimLabel')) {
      $('hvTrimLabel').textContent = `${Number($('hvTrimIn').value).toFixed(1)}s → ${Number($('hvTrimOut').value).toFixed(1)}s`;
    }
  }

  function formatTranscriptTime(value) {
    const total = Math.max(0, Math.floor(Number(value) || 0));
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }

  let previewTimer = null;
  let previewDuration = 10;
  let previewCurrentTime = 0;
  let previewPlaying = false;
  let previewFrameRequest = 0;
  let previewLastTick = 0;

  function selectedPreviewFormat() {
    if ($('formatCard_9_16')?.classList.contains('selected')) return '9-16';
    if ($('formatCard_1_1')?.classList.contains('selected')) return '1-1';
    return '16-9';
  }

  function updatePreviewFormat() {
    const stage = $('hvPreviewStage');
    if (!stage) return;
    stage.classList.remove('format-16-9', 'format-9-16', 'format-1-1');
    stage.classList.add(`format-${selectedPreviewFormat()}`);
  }

  function updatePreviewTime() {
    const slider = $('hvPreviewSeek');
    const label = $('hvPreviewTime');
    if (slider) slider.value = String(previewCurrentTime);
    if (label) label.textContent = `${formatTranscriptTime(previewCurrentTime)} / ${formatTranscriptTime(previewDuration)}`;
  }

  function sendPreviewTime(time) {
    const frame = $('hvPreviewFrame');
    frame?.contentWindow?.postMessage({ type: 'marvid-preview-time', time }, '*');
  }

  function stopPreviewPlayback() {
    previewPlaying = false;
    cancelAnimationFrame(previewFrameRequest);
    const button = $('hvPreviewPlay');
    if (button) { button.textContent = '▶ Lire'; button.setAttribute('aria-label', 'Lire l’aperçu'); }
  }

  function previewTick(timestamp) {
    if (!previewPlaying) return;
    if (previewLastTick) previewCurrentTime += (timestamp - previewLastTick) / 1000;
    previewLastTick = timestamp;
    if (previewCurrentTime >= previewDuration) {
      previewCurrentTime = previewDuration;
      sendPreviewTime(previewCurrentTime);
      updatePreviewTime();
      stopPreviewPlayback();
      return;
    }
    sendPreviewTime(previewCurrentTime);
    updatePreviewTime();
    previewFrameRequest = requestAnimationFrame(previewTick);
  }

  function refreshSequencePreview() {
    const html = ($('hvSceneHtml')?.value || '').trim();
    const status = $('hvPreviewStatus');
    const frame = $('hvPreviewFrame');
    const placeholder = $('hvPreviewPlaceholder');
    const playButton = $('hvPreviewPlay');
    const seek = $('hvPreviewSeek');
    updatePreviewFormat();
    stopPreviewPlayback();
    if (!html) {
      if (frame) frame.srcdoc = '';
      if (placeholder) placeholder.hidden = false;
      if (playButton) playButton.disabled = true;
      if (seek) seek.disabled = true;
      if (status) status.textContent = 'En attente du code HTML.';
      previewDuration = 10;
      previewCurrentTime = 0;
      updatePreviewTime();
      return;
    }

    let manifest = {};
    const rawManifest = ($('hvAssetsJson')?.value || '').trim();
    if (rawManifest) {
      try { manifest = JSON.parse(rawManifest); }
      catch (error) {
        if (status) status.textContent = `assets.json invalide : ${error.message}`;
        if (placeholder) { placeholder.hidden = false; placeholder.textContent = 'Corrigez le manifeste JSON pour actualiser l’aperçu.'; }
        return;
      }
    }

    const manifestEncoded = encodeURIComponent(JSON.stringify(manifest));
    const bridge = `<script>(()=>{const manifest=JSON.parse(decodeURIComponent('${manifestEncoded}'));window.SCENE_ASSETS=manifest;window.assets=manifest;const originalFetch=window.fetch.bind(window);window.fetch=(input,init)=>{const url=typeof input==='string'?input:(input&&input.url)||'';if(/(?:^|\/)assets\.json(?:\?|$)/i.test(url))return Promise.resolve(new Response(JSON.stringify(manifest),{headers:{'Content-Type':'application/json'}}));return originalFetch(input,init)};window.addEventListener('message',event=>{if(event.data&&event.data.type==='marvid-preview-time'&&typeof window.setTime==='function')window.setTime(Number(event.data.time)||0)});const announce=()=>{const duration=Number(window.SCENE_DURATION)||10;window.parent.postMessage({type:'marvid-preview-ready',duration},'*')};if(document.readyState==='complete'||document.readyState==='interactive')setTimeout(announce,100);else window.addEventListener('DOMContentLoaded',()=>setTimeout(announce,100),{once:true});})();<\/script>`;
    let doc = html;
    const baseTag = `<base href="${window.location.origin}/">`;
    if (/<head\b[^>]*>/i.test(doc)) doc = doc.replace(/<head\b[^>]*>/i, match => `${match}${baseTag}`);
    else doc = `${baseTag}${doc}`;
    if (/<\/body\s*>/i.test(doc)) doc = doc.replace(/<\/body\s*>/i, `${bridge}</body>`);
    else doc += bridge;

    if (placeholder) { placeholder.hidden = true; placeholder.textContent = 'Collez ou modifiez le code HTML de la séquence pour afficher l’aperçu.'; }
    if (status) status.textContent = 'Chargement de l’aperçu…';
    if (playButton) playButton.disabled = true;
    if (seek) seek.disabled = true;
    if (frame) frame.srcdoc = doc;
    previewDuration = 10;
    previewCurrentTime = 0;
    updatePreviewTime();
  }

  function scheduleSequencePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(refreshSequencePreview, 650);
  }

  function renderTranscript(segments) {
    const panel = $('hvTranscriptResult');
    const output = $('hvTranscriptText');
    const meta = $('hvTranscriptMeta');
    if (!panel || !output || !meta) return;
    const lines = (segments || []).map(segment =>
      `[${formatTranscriptTime(segment.start)}] ${String(segment.text || '').trim()}`
    ).filter(line => !line.endsWith(']'));
    output.textContent = lines.join('\n') || 'Aucun texte reconnu dans cet audio.';
    meta.textContent = `${lines.length} segment${lines.length === 1 ? '' : 's'}`;
    panel.hidden = false;
  }

  function init() {
    const previewFrame = $('hvPreviewFrame');
    const previewStage = $('hvPreviewStage');
    const fullscreenButton = $('hvPreviewFullscreen');
    if (fullscreenButton && previewStage) {
      fullscreenButton.onclick = async () => {
        try {
          if (document.fullscreenElement === previewStage) await document.exitFullscreen();
          else if (previewStage.requestFullscreen) await previewStage.requestFullscreen();
        } catch (error) {
          const status = $('hvPreviewStatus');
          if (status) status.textContent = `Plein écran indisponible : ${error.message}`;
        }
      };
      document.addEventListener('fullscreenchange', () => {
        const active = document.fullscreenElement === previewStage;
        fullscreenButton.title = active ? 'Quitter le plein écran' : 'Afficher en plein écran';
        fullscreenButton.setAttribute('aria-label', fullscreenButton.title);
      });
    }
    if (previewFrame) {
      window.addEventListener('message', event => {
        if (event.source !== previewFrame.contentWindow || event.data?.type !== 'marvid-preview-ready') return;
        previewDuration = Math.max(0.1, Number(event.data.duration) || 10);
        previewCurrentTime = 0;
        const seek = $('hvPreviewSeek');
        if (seek) { seek.max = String(previewDuration); seek.disabled = false; }
        if ($('hvPreviewPlay')) $('hvPreviewPlay').disabled = false;
        if ($('hvPreviewStatus')) $('hvPreviewStatus').textContent = 'Aperçu prêt. Les modifications du code et du manifeste sont appliquées automatiquement.';
        updatePreviewTime();
        sendPreviewTime(0);
      });
    }
    $('hvSceneHtml')?.addEventListener('input', scheduleSequencePreview);
    $('hvAssetsJson')?.addEventListener('input', scheduleSequencePreview);
    document.querySelectorAll('#formatCardSection .format-choice-card').forEach(card => card.addEventListener('click', () => setTimeout(updatePreviewFormat, 0)));
    if ($('hvPreviewPlay')) $('hvPreviewPlay').onclick = () => {
      if (previewPlaying) { stopPreviewPlayback(); return; }
      if (previewCurrentTime >= previewDuration) {
        previewCurrentTime = 0;
        sendPreviewTime(0);
      }
      previewPlaying = true;
      previewLastTick = 0;
      $('hvPreviewPlay').textContent = 'Ⅱ Pause';
      $('hvPreviewPlay').setAttribute('aria-label', 'Mettre l’aperçu en pause');
      previewFrameRequest = requestAnimationFrame(previewTick);
    };
    if ($('hvPreviewSeek')) $('hvPreviewSeek').oninput = event => {
      previewCurrentTime = Number(event.target.value) || 0;
      sendPreviewTime(previewCurrentTime);
      updatePreviewTime();
    };
    updatePreviewFormat();
    scheduleSequencePreview();

    if ($('hvBtnTestEdge')) $('hvBtnTestEdge').onclick = () => generateVoice('edge', false);
    if ($('hvBtnGenFinalVoice')) $('hvBtnGenFinalVoice').onclick = () => generateVoice(getSelectedVoiceEngine(), true);
    if ($('hvBtnTranscript')) {
      $('hvBtnTranscript').onclick = async () => {
        if (!lastFinalAudioPath) {
          return showNotice('hvVoiceStatus', 'Générez d’abord la voix finale avant le transcript.', 'err');
        }
        const button = $('hvBtnTranscript');
        const originalMarkup = button.innerHTML;
        let progress = 0;
        button.disabled = true;
        button.classList.add('is-progress');
        const drawProgress = () => {
          button.innerHTML = `<span class="hv-progress-label">Génération du transcript <strong>${progress}%</strong></span><span class="hv-progress-track"><i style="width:${progress}%"></i></span>`;
        };
        drawProgress();
        const progressTimer = setInterval(() => {
          if (progress < 94) {
            progress += progress < 55 ? 3 : 1;
            drawProgress();
          }
        }, 350);
        try {
          const r = await api('/api/transcript/generate', {
            method: 'POST',
            body: JSON.stringify({ projectId: currentProjectId(), audioPath: lastFinalAudioPath, isFinal: true })
          });
          clearInterval(progressTimer);
          progress = 100;
          drawProgress();
          renderTranscript(r.segments || []);
          showNotice('hvVoiceStatus', `Transcript généré : ${r.transcriptPath} (${(r.segments || []).length} segments).`, 'ok');
        } catch (e) {
          clearInterval(progressTimer);
          showNotice('hvVoiceStatus', e.message, 'err');
        } finally {
          setTimeout(() => {
            button.innerHTML = originalMarkup;
            button.disabled = false;
            button.classList.remove('is-progress');
          }, progress === 100 ? 700 : 0);
        }
      };
    }

    if ($('hvBtnCopyTranscript')) $('hvBtnCopyTranscript').onclick = async () => {
      const text = $('hvTranscriptText')?.textContent || '';
      if (!text) return;
      const button = $('hvBtnCopyTranscript');
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const field = document.createElement('textarea');
        field.value = text; field.style.position = 'fixed'; field.style.opacity = '0';
        document.body.appendChild(field); field.select(); document.execCommand('copy'); field.remove();
      }
      button.title = 'Transcript copié';
      button.setAttribute('aria-label', 'Transcript copié');
      setTimeout(() => { if (button.isConnected) { button.title = 'Copier le transcript'; button.setAttribute('aria-label', 'Copier le transcript'); } }, 1400);
    };

    if ($('hvBtnDeleteGeneratedVoice')) $('hvBtnDeleteGeneratedVoice').onclick = async () => {
      if (!currentGeneratedAudioPath) return;
      const button = $('hvBtnDeleteGeneratedVoice');
      button.disabled = true;
      try {
        await deleteGeneratedAudio(currentGeneratedAudioPath);
        const player = $('hvVoiceTestAudio');
        if (player) { player.pause(); player.removeAttribute('src'); player.load(); }
        $('hvGeneratedVoiceActions').hidden = true;
        if (currentGeneratedAudioPath === lastTestAudioPath) lastTestAudioPath = null;
        if (currentGeneratedAudioPath === lastFinalAudioPath) {
          lastFinalAudioPath = null;
          if ($('hvBtnTranscript')) $('hvBtnTranscript').disabled = true;
          if ($('hvTranscriptResult')) $('hvTranscriptResult').hidden = true;
        }
        currentGeneratedAudioPath = null;
        showNotice('hvVoiceStatus', 'Fichier audio supprimé.', 'ok');
      } catch (error) { showNotice('hvVoiceStatus', error.message, 'err'); }
      finally { button.disabled = false; }
    };

    if ($('hvBtnImport')) {
      $('hvBtnImport').onclick = async () => {
        let manifest = null;
        const raw = ($('hvAssetsJson')?.value || '').trim();
        if (raw) {
          try { manifest = JSON.parse(raw); }
          catch (e) { return showNotice('hvImportNotice', 'assets.json invalide : ' + e.message, 'err'); }
        }
        try {
          const r = await api('/api/scene/import', {
            method: 'POST',
            body: JSON.stringify({
              projectId: currentProjectId(),
              sceneId: currentSceneId(),
              title: ($('hvSceneTitle')?.value || '').trim() || currentSceneId(),
              manifest,
              html: $('hvSceneHtml')?.value || ''
            })
          });
          const warn = (r.hotlinks || []).length > 0 ? ` (${r.hotlinks.length} lien(s) distant(s) détecté(s))` : '';
          showNotice('hvImportNotice', `Séquence ${r.scene.sceneId} importée${warn}.`, 'ok');
          loadAssets();
        } catch (e) { showNotice('hvImportNotice', e.message, 'err'); }
      };
    }

    if ($('hvBtnRunAssets')) {
      $('hvBtnRunAssets').onclick = async () => {
        showNotice('hvImportNotice', 'Récupération des médias en cours...');
        try {
          const r = await api('/api/assets/run', { method: 'POST', body: JSON.stringify({ projectId: currentProjectId() }) });
          const s = r.summary;
          showNotice('hvImportNotice', `Prêts : ${s.ready} · À déposer : ${s.missing_manual} · Erreurs : ${s.error}`, s.error > 0 ? 'err' : 'ok');
          loadAssets();
        } catch (e) { showNotice('hvImportNotice', e.message, 'err'); }
      };
    }

    if ($('hvBtnRefreshAssets')) $('hvBtnRefreshAssets').onclick = loadAssets;

    if ($('hvBtnYtSearch')) {
      $('hvBtnYtSearch').onclick = async () => {
        const entries = Array.from(document.querySelectorAll('#hvYtFields .hv-yt-field-row')).map(row => ({ url: row.querySelector('.hv-yt-url')?.value.trim() || '', query: row.querySelector('.hv-yt-query')?.value.trim() || '' })).filter(entry => entry.url);
        if (!entries.length) return showNotice('hvYtNotice', 'Indiquez au moins une URL YouTube.', 'err');
        showNotice('hvYtNotice', 'Recherche dans les sous-titres locaux...');
        try {
          const list = $('hvYtCandidates');
          list.innerHTML = '';
          let total = 0;
          for (const { url, query } of entries) {
            const r = await api('/api/youtube/find-candidates', { method: 'POST', body: JSON.stringify({ url, query }) });
            for (const c of r.candidates || []) {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:10px; padding:8px 12px; border-radius:8px; border:1px solid rgba(255,255,255,0.1); background:rgba(0,0,0,0.25);';
            row.innerHTML = `<div><strong style="font-size:12.5px;">${c.start} → ${c.end}</strong><div style="font-size:11.5px; color:var(--text-muted);">${c.excerpt}</div></div><button type="button" class="btn-secondary" style="padding:5px 10px; font-size:12px;">Vérifier l'image</button>`;
            row.querySelector('button').onclick = () => verifyCandidate(url, c.start, c.end, query);
            list.appendChild(row);
            total++;
            }
          }
          showNotice('hvYtNotice', total ? `${total} passage(s) trouvé(s).` : 'Aucun passage trouvé dans les sous-titres.', total ? 'ok' : '');
        } catch (e) { showNotice('hvYtNotice', e.message, 'err'); }
      };
    }

    window.addYoutubeExcerptFields = () => {
      const fields = $('hvYtFields');
      if (!fields) return;
      const row = document.createElement('div');
      row.className = 'hv-yt-field-row';
      row.style.cssText = 'display:grid; grid-template-columns:1fr 1fr auto; gap:12px; align-items:end;';
      row.innerHTML = '<div class="form-row"><label class="form-label"><span>URL YouTube</span></label><input class="form-input hv-yt-url" type="url" placeholder="https://www.youtube.com/watch?v=..."></div><div class="form-row"><label class="form-label"><span>Mot-clé ou description visuelle</span></label><input class="form-input hv-yt-query" type="text" placeholder="ex: but en lucarne, graphique..."></div><button type="button" class="btn-secondary" aria-label="Supprimer cet extrait" title="Supprimer cet extrait" style="height:36px;padding:0 10px;">−</button>';
      row.querySelector('button').onclick = () => row.remove();
      fields.appendChild(row);
      row.querySelector('.hv-yt-url').focus();
    };

    if ($('hvTrimIn')) $('hvTrimIn').oninput = () => { $('hvYtVideo').currentTime = Number($('hvTrimIn').value); updateTrimLabel(); };
    if ($('hvTrimOut')) $('hvTrimOut').oninput = () => { $('hvYtVideo').currentTime = Number($('hvTrimOut').value); updateTrimLabel(); };

    if ($('hvBtnRenderScene')) {
      $('hvBtnRenderScene').onclick = async () => {
        showNotice('hvRenderNotice', 'Rendu de la scène en cours...');
        try {
          const r = await api('/api/hybrid/render-scene', {
            method: 'POST',
            body: JSON.stringify({
              projectId: currentProjectId(),
              sceneId: currentSceneId(),
              transparent: false
            })
          });
          showNotice('hvRenderNotice', `Scène rendue : ${r.renderedPath}`, 'ok');
        } catch (e) { showNotice('hvRenderNotice', e.message, 'err'); }
      };
    }

    if ($('hvBtnAssemble')) {
      $('hvBtnAssemble').onclick = async () => {
        showNotice('hvRenderNotice', 'Assemblage final FFmpeg en cours...');
        try {
          const r = await api('/api/project/assemble', { method: 'POST', body: JSON.stringify({ projectId: currentProjectId() }) });
          showNotice('hvRenderNotice', `Vidéo finale prête : ${r.out} (${r.segments} segments).`, 'ok');
        } catch (e) { showNotice('hvRenderNotice', e.message, 'err'); }
      };
    }

    loadAssets();
    syncVoiceCardsWithScript();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
