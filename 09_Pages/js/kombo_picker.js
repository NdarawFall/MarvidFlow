(function() {
    'use strict';

    localStorage.setItem('marvidflow_video_ai_mode', 'kombo');

    const PROVIDERS = [
        { id: 'groq', name: 'Groq', model: 'qwen/qwen3.8-27b', configured: c => Boolean(c.groq_api_key) },
        { id: 'gemini', name: 'Google Gemini', model: 'gemini-3.5-flash-lite', configured: c => Boolean(c.google_api_key) },
        { id: 'openrouter', name: 'OpenRouter', model: 'openrouter/free', configured: c => Boolean(c.openrouter_api_key) },
        { id: 'cloudflare', name: 'Cloudflare Workers AI', model: '@cf/zai-org/glm-4.7-flash', configured: c => Boolean(c.cloudflare_api_token && c.cloudflare_account_id) }
    ];
    const STATUS = new Map();
    let settings = {};
    let order = [];
    let loading = false;

    const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));

    function ensureModal() {
        let overlay = document.getElementById('createVideoKomboModal');
        if (overlay) return overlay;
        overlay = document.createElement('div');
        overlay.id = 'createVideoKomboModal';
        overlay.className = 'kombo-picker-overlay';
        overlay.innerHTML = `
            <section class="kombo-picker-dialog" role="dialog" aria-modal="true" aria-labelledby="komboPickerTitle">
                <header class="kombo-picker-header">
                    <div><h2 id="komboPickerTitle">Moteurs IA (Kombo)</h2><p>Vérifie la validité des clés API et le format minimal JSON/GSAP de chaque fournisseur.</p></div>
                    <button type="button" class="kombo-picker-close" data-close aria-label="Fermer">×</button>
                </header>
                <div class="kombo-picker-toolbar">
            <span class="kombo-picker-toolbar-note">Le premier moteur activé est prioritaire. Les suivants prennent le relais en cas d’échec.</span>
            <button type="button" class="kombo-picker-test" data-test>Tester les clés</button>
                </div>
                <div class="kombo-picker-list" data-list><div class="kombo-picker-empty">Chargement des réglages…</div></div>
                <footer class="kombo-picker-footer">
                    <span class="kombo-picker-feedback" data-feedback aria-live="polite"></span>
                    <button type="button" class="kombo-picker-save" data-save>Enregistrer le Kombo</button>
                </footer>
            </section>`;
        document.body.appendChild(overlay);
        overlay.addEventListener('click', event => {
            if (event.target === overlay || event.target.closest('[data-close]')) closeModal();
            if (event.target.closest('[data-test]')) testAllProviders();
            if (event.target.closest('[data-save]')) saveOrder();
            const moveButton = event.target.closest('[data-move]');
            if (moveButton) moveProvider(Number(moveButton.dataset.index), Number(moveButton.dataset.move));
            const toggle = event.target.closest('[data-enabled]');
            if (toggle) {
                const item = order.find(provider => provider.id === toggle.dataset.enabled);
                if (item) item.enabled = toggle.checked;
            }
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && overlay.classList.contains('is-open')) closeModal();
        });
        return overlay;
    }

    function normalizeOrder(config) {
        const saved = Array.isArray(config.ai_kombo_order) ? config.ai_kombo_order : [];
        const knownIds = new Set(PROVIDERS.map(provider => provider.id));
        const normalized = saved.filter(item => item && item.id && knownIds.has(item.id)).map(item => {
            const provider = PROVIDERS.find(candidate => candidate.id === item.id);
            const savedModel = item.model || config[`${item.id}_model`] || provider.model;
            const model = provider.id === 'cloudflare' && ['@cf/meta/llama-1-8b-instruct', '@cf/meta/llama-3.1-8b-instruct', '@cf/meta/llama-3.3-70b-instruct-fp8-fast'].includes(savedModel)
                ? provider.model
                : savedModel;
            return { id: provider.id, name: item.name || provider.name, model, enabled: item.enabled !== false };
        });
        for (const provider of PROVIDERS) {
            if (normalized.some(item => item.id === provider.id)) continue;
            normalized.push({
                id: provider.id,
                name: provider.name,
                model: config[`${provider.id}_model`] || provider.model,
                enabled: provider.configured(config)
            });
        }
        return normalized;
    }

    function renderRows() {
        const overlay = ensureModal();
        const list = overlay.querySelector('[data-list]');
        list.innerHTML = order.map((provider, index) => {
            const result = STATUS.get(provider.id);
            const stateClass = result ? (result.success ? 'is-success' : 'is-error') : '';
            const stateText = result ? result.text : 'Non testé';
            return `<div class="kombo-picker-row">
                <span class="kombo-picker-priority">${String(index + 1).padStart(2, '0')}</span>
                <span class="kombo-picker-provider"><strong>${escapeHtml(provider.name)}</strong><small title="${escapeHtml(provider.model)}">${escapeHtml(provider.model)}</small></span>
                <span class="kombo-picker-state ${stateClass}" title="${escapeHtml(result?.detail || stateText)}">${escapeHtml(stateText)}</span>
                <label class="kombo-picker-toggle"><input type="checkbox" data-enabled="${escapeHtml(provider.id)}" ${provider.enabled ? 'checked' : ''}>Actif</label>
                <span class="kombo-picker-order">
                    <button type="button" data-move="-1" data-index="${index}" ${index === 0 ? 'disabled' : ''} aria-label="Monter ${escapeHtml(provider.name)}">↑</button>
                    <button type="button" data-move="1" data-index="${index}" ${index === order.length - 1 ? 'disabled' : ''} aria-label="Descendre ${escapeHtml(provider.name)}">↓</button>
                </span>
            </div>`;
        }).join('');
    }

    function moveProvider(index, direction) {
        const target = index + direction;
        if (target < 0 || target >= order.length) return;
        [order[index], order[target]] = [order[target], order[index]];
        renderRows();
    }

    function setFeedback(message, error = false) {
        const element = ensureModal().querySelector('[data-feedback]');
        element.textContent = message;
        element.style.color = error ? '#f87171' : '#a1a1aa';
    }

    async function testAllProviders() {
        if (loading) return;
        loading = true;
        STATUS.clear();
        const overlay = ensureModal();
        const button = overlay.querySelector('[data-test]');
        button.disabled = true;
        for (let i = 0; i < order.length; i++) {
            const provider = order[i];
            button.textContent = `Test ${i + 1}/${order.length} · ${provider.name}`;
            try {
                const response = await fetch('/api/ai/test-provider', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ provider: provider.id, model: provider.model })
                });
                const result = await response.json().catch(() => ({}));
                if (!response.ok || !result.success) throw new Error(result.error || `Erreur HTTP ${response.status}`);
                STATUS.set(provider.id, { success: true, text: `Scène test · ${result.latencyMs} ms`, detail: `Format HTML/CSS/GSAP accepté (${result.sceneValidation?.htmlChars || 0} caractères HTML).` });
            } catch (error) {
                const message = String(error.message || 'Échec du test');
                const compact = message.replace(/\s+/g, ' ').slice(0, 64);
                STATUS.set(provider.id, { success: false, text: `Échec · ${compact}`, detail: message });
            }
            renderRows();
        }
        button.disabled = false;
        button.textContent = 'Tester les clés';
        const succeeded = [...STATUS.values()].filter(item => item.success).length;
        setFeedback(`${succeeded} clé(s) / moteur(s) valides sur ${order.length}.`, succeeded ? false : true);
        loading = false;
    }

    async function saveOrder() {
        if (loading) return;
        const overlay = ensureModal();
        const button = overlay.querySelector('[data-save]');
        button.disabled = true;
        button.textContent = 'Enregistrement…';
        try {
            if (typeof window.applyKomboOrderFromPicker === 'function') {
                await window.applyKomboOrderFromPicker(order.map(item => ({ ...item })));
            } else {
                const response = await fetch('/api/settings', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ai_kombo_order: order, ai_kombo_enabled: true })
                });
                const result = await response.json().catch(() => ({}));
                if (!response.ok || !result.success) throw new Error(result.error || 'Échec de sauvegarde.');
            }
            setFeedback('Ordre et moteurs actifs enregistrés.', false);
            button.textContent = 'Enregistré';
            setTimeout(closeModal, 650);
        } catch (error) {
            setFeedback(error.message || 'Enregistrement impossible.', true);
            button.textContent = 'Enregistrer le Kombo';
            button.disabled = false;
        }
    }

    function closeModal() {
        const overlay = document.getElementById('createVideoKomboModal');
        if (overlay) overlay.classList.remove('is-open');
        const trigger = document.querySelector('.create-engine-picker');
        trigger?.focus();
    }

    window.openCreateVideoKomboModal = async function() {
        const overlay = ensureModal();
        overlay.classList.add('is-open');
        overlay.querySelector('[data-list]').innerHTML = '<div class="kombo-picker-empty">Chargement des fournisseurs…</div>';
        overlay.querySelector('[data-feedback]').textContent = '';
        overlay.querySelector('[data-save]').disabled = false;
        overlay.querySelector('[data-save]').textContent = 'Enregistrer le Kombo';
        try {
            const response = await fetch('/api/settings', { cache: 'no-store' });
            if (!response.ok) throw new Error(`Chargement impossible (${response.status}).`);
            settings = await response.json();
            order = normalizeOrder(settings);
            STATUS.clear();
            renderRows();
        } catch (error) {
            overlay.querySelector('[data-list]').innerHTML = `<div class="kombo-picker-empty">${escapeHtml(error.message || 'Impossible de charger les fournisseurs.')}</div>`;
            setFeedback('Vérifie que le serveur local est démarré.', true);
        }
    };
})();
