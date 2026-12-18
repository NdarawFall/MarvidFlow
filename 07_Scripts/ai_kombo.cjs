/**
 * AutoFrame Studio — Module Kombo IA
 * Supporte :
 *  1. Google Gemini API (IPv4 forcé, timeout, candidate models)
 *  2. Groq Cloud API (Inférence ultra-rapide, Llama 3.3, Mixtral)
 *  3. OpenRouter API (Modèles gratuits Nvidia Nemotron, Meta Llama, etc.)
 *
 * Pipeline Kombo : Exécute les modèles dans l'ordre de priorité configuré par l'utilisateur.
 * Si le modèle 1 échoue (quota 429, panne, timeout), le modèle 2 prend le relais automatiquement.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const vm = require('vm');

const ROOT_DIR = path.resolve(__dirname, '..');
const USER_DATA_DIR = process.env.VIBE_USER_DATA || ROOT_DIR;
const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const OPENROUTER_FREE_MODELS = [
    'openrouter/free',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'
];
const CLOUDFLARE_DEFAULT_MODEL = '@cf/zai-org/glm-4.7-flash';
const CLOUDFLARE_RETIRED_MODELS = new Set([
    '@cf/meta/llama-1-8b-instruct',
    '@cf/meta/llama-3.1-8b-instruct',
    '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
]);

function normalizeCloudflareModel(model) {
    return !model || CLOUDFLARE_RETIRED_MODELS.has(model) ? CLOUDFLARE_DEFAULT_MODEL : model;
}

function getResolvedConfigPath() {
    const userConfig = path.join(USER_DATA_DIR, 'api_config.json');
    if (fs.existsSync(userConfig)) return userConfig;
    const scriptsConfig = path.join(ROOT_DIR, '07_Scripts', 'api_config.json');
    return scriptsConfig;
}

function loadApiConfig() {
    try {
        const p = getResolvedConfigPath();
        if (fs.existsSync(p)) {
            return JSON.parse(fs.readFileSync(p, 'utf8'));
        }
    } catch (e) {
        console.warn('[AI Kombo] Erreur lecture api_config.json:', e.message);
    }
    return {};
}

// -----------------------------------------------------------------------------
// 2. EXTRACTION ROBUSTE DE JSON DANS LES RÉPONSES IA
// -----------------------------------------------------------------------------
function cleanAndParseJson(text) {
    if (!text || typeof text !== 'string') {
        throw new Error("Réponse textuelle vide de l'IA");
    }

    // Nettoyer les balises Markdown éventuelles ```json ... ```
    let candidate = text.trim();
    const mdMatch = candidate.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (mdMatch) {
        candidate = mdMatch[1].trim();
    }

    try {
        return JSON.parse(candidate);
    } catch (e1) {
        // Trouver le premier { ou [ et le dernier } ou ]
        const firstBrace = candidate.indexOf('{');
        const lastBrace = candidate.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
            try {
                return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
            } catch (e2) {}
        }

        const firstBracket = candidate.indexOf('[');
        const lastBracket = candidate.lastIndexOf(']');
        if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
            try {
                return JSON.parse(candidate.slice(firstBracket, lastBracket + 1));
            } catch (e3) {}
        }

        const end = candidate.slice(-120).replace(/[\r\n]+/g, ' ');
        throw new Error(`Échec parsing JSON IA (${candidate.length} caractères; ${e1.message}). Fin de réponse: …${end}`);
    }
}

function readChatCompletionText(data, provider, model) {
    const choice = data?.choices?.[0];
    const message = choice?.message || {};
    const content = message.content;
    const normalized = Array.isArray(content)
        ? content.map(part => typeof part === 'string' ? part : (part?.text || '')).join('')
        : typeof content === 'string' ? content : '';
    if (normalized.trim()) {
        if (choice?.finish_reason === 'length') {
            throw new Error(`${provider} a tronqué la réponse (${model}, limite de sortie atteinte, ${data?.usage?.completion_tokens ?? '?'} tokens).`);
        }
        return normalized;
    }
    const reason = choice?.finish_reason || 'inconnu';
    const reasoningTokens = data?.usage?.completion_tokens_details?.reasoning_tokens;
    const note = reasoningTokens ? `, ${reasoningTokens} tokens consommés en raisonnement` : '';
    throw new Error(`${provider} a renvoyé un contenu vide (${model}, arrêt=${reason}${note}${message.refusal ? `, refus=${String(message.refusal).slice(0, 160)}` : ''}).`);
}

function parseChatCompletion(data, provider, model) {
    return cleanAndParseJson(readChatCompletionText(data, provider, model));
}

function normalizeScenePayload(value, sceneIndex = 1) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const sceneId = `scene_${sceneIndex}`;
    const htmlCandidates = [value.htmlContent, value.html, value.html_content, value.sceneHtml, value.markup, value.texte];
    const htmlContent = htmlCandidates.find(candidate => typeof candidate === 'string'
        && new RegExp(`<div\\b[^>]*\\bid=["']${sceneId}["']`, 'i').test(candidate));
    if (!htmlContent) return value;
    return {
        ...value,
        htmlContent,
        customCss: value.customCss ?? value.cssContent ?? value.css ?? '',
        gsapTimelineCode: value.gsapTimelineCode ?? value.timelineCode ?? value.gsap ?? value.animationCode ?? ''
    };
}

// -----------------------------------------------------------------------------
// 3. FOURNISSEURS INDIVIDUELS
// -----------------------------------------------------------------------------

// 3a. Google Gemini API
async function callGeminiProvider(systemPrompt, userPrompt, temperature = 0.7, preferredModel = '', apiKeyOverride = '') {
    const config = loadApiConfig();
    const apiKey = (apiKeyOverride || config.google_api_key || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
        throw new Error("Clé API Google Gemini manquante dans api_config.json");
    }

    // Respecter le modèle unique configuré (tous les modèles Gemini partagent le même quota).
    const candidateModels = [preferredModel || config.gemini_model || GEMINI_DEFAULT_MODEL];

    let lastError = null;

    for (const model of candidateModels) {
        try {
            const postData = JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
                generationConfig: {
                    responseMimeType: 'application/json',
                    temperature: temperature
                }
            });

            const result = await new Promise((resolve, reject) => {
                const options = {
                    hostname: 'generativelanguage.googleapis.com',
                    path: `/v1beta/models/${model}:generateContent?key=${apiKey}`,
                    method: 'POST',
                    family: 4, // Force IPv4
                    headers: {
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(postData)
                    },
                    timeout: 18000
                };

                const req = https.request(options, (res) => {
                    let body = '';
                    res.on('data', chunk => { body += chunk; });
                    res.on('end', () => {
                        if (res.statusCode < 200 || res.statusCode >= 300) {
                    return reject(new Error(`Gemini HTTP ${res.statusCode} (${model}): ${body.slice(0, 1000)}`));
                        }
                        try {
                            const data = JSON.parse(body);
                            const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
                            if (!text) return reject(new Error(`Réponse Gemini vide (${model})`));
                            resolve(cleanAndParseJson(text));
                        } catch (e) {
                            reject(e);
                        }
                    });
                });

                req.on('timeout', () => {
                    req.destroy();
                    reject(new Error(`Timeout (18s) Gemini (${model})`));
                });
                req.on('error', reject);
                req.write(postData);
                req.end();
            });

            return result;
        } catch (err) {
            lastError = err;
            console.warn(`[Gemini] Modèle configuré ${model} échoué: ${err.message}`);
            // Un quota épuisé ou un refus d'accès concerne le compte/la clé,
            // pas seulement ce nom de modèle : laisser le Kombo essayer tout
            // de suite un autre fournisseur au lieu de brûler le délai sur les
            // autres modèles Gemini.
            if (/Gemini HTTP (?:401|403)\b/i.test(err.message)
                || (/Gemini HTTP 429\b/i.test(err.message) && /quota|billing|exceeded/i.test(err.message))) {
                throw err;
            }
        }
    }

    throw lastError || new Error("Tous les modèles Gemini ont échoué");
}

// 3b. Groq Cloud API
async function callGroqProvider(systemPrompt, userPrompt, temperature = 0.7, preferredModel = '', apiKeyOverride = '') {
    const config = loadApiConfig();
    let apiKey = (apiKeyOverride || config.groq_api_key || process.env.GROQ_API_KEY || '').trim();
    const secondGsk = apiKey.indexOf('gsk_', 4);
    if (secondGsk !== -1) {
        apiKey = apiKey.slice(0, secondGsk).trim();
    }
    if (!apiKey) {
        throw new Error("Clé API Groq manquante dans api_config.json");
    }

    const model = preferredModel || config.groq_model || 'qwen/qwen3.8-27b';

    // Groq's free/on-demand ITPM cap is often far below the full scene prompt.
    // Estimate conservatively before sending; an explicit skip is better than
    // repeatedly submitting a request the provider will reject with HTTP 413.
    const inputBytes = Buffer.byteLength(systemPrompt, 'utf8') + Buffer.byteLength(userPrompt, 'utf8');
    const estimatedInputTokens = Math.ceil(inputBytes / 3.5);
    const groqInputBudget = Number(config.groq_input_token_budget) || 8500;
    if (estimatedInputTokens > groqInputBudget) {
        throw new Error(`Groq ignoré avant envoi : prompt estimé à ${estimatedInputTokens} tokens, au-dessus du budget configuré (${groqInputBudget}).`);
    }

    const postData = JSON.stringify({
        model: model,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
        ],
        response_format: { type: 'json_object' },
        temperature: temperature,
        max_tokens: 6144
    });

    const sendGroqOnce = () => new Promise((resolve, reject) => {
        const options = {
            hostname: 'api.groq.com',
            path: '/openai/v1/chat/completions',
            method: 'POST',
            family: 4,
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(postData)
            },
            timeout: 22000
        };

        const req = https.request(options, (res) => {
            let body = '';
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => {
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    return reject(new Error(`Groq HTTP ${res.statusCode} (${model}): ${body.slice(0, 1000)}`));
                }
                try {
                    const data = JSON.parse(body);
                    resolve(parseChatCompletion(data, 'Groq', model));
                } catch (e) {
                    reject(e);
                }
            });
        });

        req.on('timeout', () => {
            req.destroy();
            reject(new Error(`Timeout (22s) Groq (${model})`));
        });
        req.on('error', reject);
        req.write(postData);
        req.end();
    });

    try {
        return await sendGroqOnce();
    } catch (err) {
        const retryMatch = String(err?.message || '').match(/try again in\s*([\d.]+)\s*(ms|s)\b/i);
        if (/Groq HTTP 429\b/i.test(err?.message || '') && retryMatch) {
            const val = parseFloat(retryMatch[1]);
            const waitMs = retryMatch[2].toLowerCase() === 'ms' ? val : val * 1000;
            if (Number.isFinite(waitMs) && waitMs > 0 && waitMs <= 15000) {
                const pauseMs = Math.ceil(waitMs) + 400;
                console.log(`[Groq TPM] Fenêtre 1 min saturée, attente automatique de ${pauseMs} ms avant relance...`);
                await new Promise(r => setTimeout(r, pauseMs));
                return await sendGroqOnce();
            }
        }
        throw err;
    }
}

// 3c. OpenRouter API (avec bascule sur plusieurs modèles gratuits non-reasoning si besoin)
async function callOpenRouterSingleModel(systemPrompt, userPrompt, temperature, model, apiKey) {
    const isNemotronReasoningModel = /nemotron-3-nano-omni-30b-a3b-reasoning/i.test(model);
    const payload = {
        model: model,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
        ],
        ...(isNemotronReasoningModel ? { reasoning: { max_tokens: 1024 } } : { response_format: { type: 'json_object' } }),
        temperature: temperature,
        max_tokens: 8192
    };
    const postData = JSON.stringify(payload);

    return new Promise((resolve, reject) => {
        const options = {
            hostname: 'openrouter.ai',
            path: '/api/v1/chat/completions',
            method: 'POST',
            family: 4,
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'HTTP-Referer': 'http://localhost:3000',
                'X-Title': 'AutoFrame Studio',
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(postData)
            },
            timeout: 60000
        };

        const req = https.request(options, (res) => {
            let body = '';
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => {
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    return reject(new Error(`OpenRouter HTTP ${res.statusCode} (${model}): ${body.slice(0, 1000)}`));
                }
                try {
                    const data = JSON.parse(body);
                    resolve(parseChatCompletion(data, 'OpenRouter', model));
                } catch (e) {
                    reject(e);
                }
            });
        });

        req.on('timeout', () => {
            req.destroy();
            reject(new Error(`Timeout (60s) OpenRouter (${model})`));
        });
        req.on('error', reject);
        req.write(postData);
        req.end();
    });
}

async function callOpenRouterProvider(systemPrompt, userPrompt, temperature = 0.7, preferredModel = '', apiKeyOverride = '') {
    const config = loadApiConfig();
    const apiKey = (apiKeyOverride || config.openrouter_api_key || process.env.OPENROUTER_API_KEY || '').trim();
    if (!apiKey) {
        throw new Error("Clé API OpenRouter manquante dans api_config.json");
    }

    const primaryModel = preferredModel || config.openrouter_model || OPENROUTER_FREE_MODELS[0];
    const candidates = preferredModel && apiKeyOverride
        ? [primaryModel]
        : [...new Set([primaryModel, ...OPENROUTER_FREE_MODELS])];

    let lastError = null;
    for (const model of candidates) {
        try {
            return await callOpenRouterSingleModel(systemPrompt, userPrompt, temperature, model, apiKey);
        } catch (err) {
            lastError = err;
            console.warn(`[OpenRouter] Modèle ${model} échoué: ${err.message}`);
            // Si la limite journalière du compte ou la clé est atteinte, inutile de tester d'autres modèles :free.
            if (/OpenRouter HTTP (?:401|402|403)\b/i.test(err.message)
                || /free-models-per-day|openrouter_free_tier_daily/i.test(err.message)) {
                throw err;
            }
        }
    }
    throw lastError || new Error('Tous les modèles OpenRouter ont échoué.');
}

// Cloudflare Workers AI REST API (clé gardée côté serveur).
async function callCloudflareProvider(systemPrompt, userPrompt, temperature = 0.7, preferredModel = '', apiTokenOverride = '', accountIdOverride = '') {
    const config = loadApiConfig();
    const accountId = (accountIdOverride || config.cloudflare_account_id || process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
    const apiToken = (apiTokenOverride || config.cloudflare_api_token || process.env.CLOUDFLARE_API_TOKEN || '').trim();
    const configuredModel = preferredModel || config.cloudflare_model || CLOUDFLARE_DEFAULT_MODEL;
    // Migrate legacy/retired ids to the smaller model available on Workers Free.
    const model = normalizeCloudflareModel(configuredModel);
    if (!accountId || !apiToken) throw new Error('Cloudflare nécessite un Account ID et un API Token dans les réglages.');
    const postData = JSON.stringify({
        model,
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
        temperature,
        response_format: { type: 'json_object' },
        max_completion_tokens: 8192
    });
    const result = await new Promise((resolve, reject) => {
        const req = https.request({
            hostname: 'api.cloudflare.com',
            path: `/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`,
            method: 'POST', family: 4, timeout: 150000,
            headers: { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(postData) }
        }, res => {
            let body = '';
            res.on('data', chunk => body += chunk);
            res.on('end', () => {
                let parsed;
                try { parsed = JSON.parse(body); } catch (_) {}
                if (res.statusCode < 200 || res.statusCode >= 300 || parsed?.success === false) {
                    const message = parsed?.error?.message || parsed?.errors?.map(item => item.message).join('; ') || body.slice(0, 600);
                    return reject(new Error(`Cloudflare HTTP ${res.statusCode}: ${message}`));
                }
                const text = parsed?.choices?.[0]?.message?.content
                    || parsed?.result?.choices?.[0]?.message?.content
                    || parsed?.result?.response
                    || parsed?.result?.output
                    || parsed?.result?.text;
                if (!text) return reject(new Error(`Réponse Cloudflare vide ou format inattendu (${model}); clés reçues : ${Object.keys(parsed || {}).join(', ') || 'aucune'}`));
                try { resolve(cleanAndParseJson(text)); } catch (err) { reject(new Error(`Réponse Cloudflare invalide: ${err.message}`)); }
            });
        });
        req.on('timeout', () => { req.destroy(); reject(new Error(`Timeout (150s) Cloudflare (${model})`)); });
        req.on('error', reject);
        req.write(postData); req.end();
    });
    return result;
}

// -----------------------------------------------------------------------------
// 4. MOTEUR DU KOMBO IA (ORCHESTRATION & BASCULE AUTOMATIQUE)
// -----------------------------------------------------------------------------
async function callAiKomboWithMeta(systemPrompt, userPrompt, temperature = 0.7, preferredAi = null, onProviderFailure = null, providerAffinity = null, onProviderSuccess = null) {
    const config = loadApiConfig();

    // 0. Si une IA spécifique est demandée par l'utilisateur.
    if (preferredAi && preferredAi !== 'kombo' && preferredAi !== 'auto') {
        const pId = String(preferredAi).toLowerCase().trim();
        const supportedProviders = new Set(['gemini', 'groq', 'openrouter', 'cloudflare']);
        if (!supportedProviders.has(pId)) throw new Error(`Moteur IA inconnu : ${pId}. Aucun Kombo de secours ne sera lancé.`);
        console.log(`[IA Spécifique] Exécution directe demandée pour : ${pId}`);
        try {
            if (pId === 'gemini') {
                const m = config.gemini_model || GEMINI_DEFAULT_MODEL;
                const data = await callGeminiProvider(systemPrompt, userPrompt, temperature, m);
                return { data, provider: 'Google Gemini', model: m };
            } else if (pId === 'groq') {
                const m = config.groq_model || 'qwen/qwen3.8-27b';
                const data = await callGroqProvider(systemPrompt, userPrompt, temperature, m);
                return { data, provider: 'Groq Cloud AI', model: m };
            } else if (pId === 'openrouter') {
                const m = config.openrouter_model || OPENROUTER_FREE_MODELS[0];
                const data = await callOpenRouterProvider(systemPrompt, userPrompt, temperature, m);
                return { data, provider: 'OpenRouter', model: m };
            } else if (pId === 'cloudflare') {
                const m = normalizeCloudflareModel(config.cloudflare_model);
                const data = await callCloudflareProvider(systemPrompt, userPrompt, temperature, m);
                return { data, provider: 'Cloudflare Workers AI', model: m };
            }
        } catch (specErr) {
            onProviderFailure?.({ provider: pId, error: specErr.message });
            throw new Error(`Le moteur choisi (${pId}) a échoué : ${specErr.message}. Aucun autre moteur n’a été appelé, car le mode demandé est exclusif.`);
        }
    }

    // 1. Déterminer l'ordre des modèles du Kombo
    let komboList = [];

    if (Array.isArray(config.ai_kombo_order) && config.ai_kombo_order.length > 0) {
        komboList = config.ai_kombo_order.filter(item => item && item.enabled !== false);
    }

    if (komboList.length === 0) {
        komboList = [
            { id: 'gemini', name: 'Google Gemini', model: config.gemini_model || GEMINI_DEFAULT_MODEL, enabled: true },
            { id: 'groq', name: 'Groq Cloud AI', model: config.groq_model || 'qwen/qwen3.8-27b', enabled: Boolean(config.groq_api_key) },
            { id: 'openrouter', name: 'OpenRouter', model: config.openrouter_model || OPENROUTER_FREE_MODELS[0], enabled: Boolean(config.openrouter_api_key) },
            { id: 'cloudflare', name: 'Cloudflare Workers AI', model: CLOUDFLARE_DEFAULT_MODEL, enabled: Boolean(config.cloudflare_api_token && config.cloudflare_account_id) }
        ].filter(item => item.enabled);
    }

    // Après le premier résultat exploitable, conserver ce fournisseur en tête
    // pour les autres scènes et les reprises du même checkpoint.
    if (providerAffinity?.providerId) {
        const stickyIndex = komboList.findIndex(item => item.id === providerAffinity.providerId);
        if (stickyIndex > 0) komboList.unshift(komboList.splice(stickyIndex, 1)[0]);
    }

    const errors = [];

    for (let i = 0; i < komboList.length; i++) {
        const provider = komboList[i];
        const providerId = provider.id;
        const providerName = provider.name || providerId;
        const requestedModel = provider.model || '';
        const modelName = providerId === 'cloudflare' ? normalizeCloudflareModel(requestedModel) : requestedModel;

        console.log(`[Kombo IA] Étape ${i + 1}/${komboList.length} : Tentative avec ${providerName} (${modelName})...`);

        try {
            let result = null;
            if (providerId === 'gemini') {
                result = await callGeminiProvider(systemPrompt, userPrompt, temperature, modelName);
            } else if (providerId === 'groq') {
                result = await callGroqProvider(systemPrompt, userPrompt, temperature, modelName);
            } else if (providerId === 'openrouter') {
                result = await callOpenRouterProvider(systemPrompt, userPrompt, temperature, modelName);
            } else if (providerId === 'cloudflare') {
                result = await callCloudflareProvider(systemPrompt, userPrompt, temperature, modelName);
            } else {
                throw new Error(`Fournisseur IA inconnu: ${providerId}`);
            }

            console.log(`[Kombo IA] SUCCÈS avec ${providerName} !`);
            if (providerAffinity) providerAffinity.providerId = providerId;
            onProviderSuccess?.({ provider: providerName, model: modelName || providerId });
            return { data: result, provider: providerName, model: modelName || providerId };
        } catch (err) {
            if (providerAffinity?.providerId === providerId) providerAffinity.providerId = null;
            onProviderFailure?.({ provider: providerName, model: modelName, error: err.message });
            console.warn(`[Kombo IA Fallback] Échec de ${providerName} (${err.message}).`);
            errors.push({ provider: providerName, error: err.message });
        }
    }

    const summaryErrors = errors.map(e => `• ${e.provider}: ${e.error}`).join('\n');
    throw new Error(`Tous les modèles de votre Kombo IA ont échoué :\n${summaryErrors}`);
}

async function callAiKombo(systemPrompt, userPrompt, temperature = 0.7, preferredAi = null, onProviderFailure = null, providerAffinity = null, onProviderSuccess = null) {
    const res = await callAiKomboWithMeta(systemPrompt, userPrompt, temperature, preferredAi, onProviderFailure, providerAffinity, onProviderSuccess);
    return res.data;
}

// -----------------------------------------------------------------------------
// 5. TESTEUR DE PROVIDER EN DIRECT
// -----------------------------------------------------------------------------
async function testSingleProvider(providerId, customConfig = {}) {
    const systemPrompt = `Tu génères une micro-scène de production pour MarvidFlow. Retourne uniquement un objet JSON valide avec les champs texte htmlContent, customCss et gsapTimelineCode. htmlContent doit contenir <div class="scene-container" id="scene_1">. Le code GSAP doit réutiliser tl et animer ce conteneur. Pas de Markdown, pas d'asset externe, pas de Three.js.`;
    const userPrompt = `Test de compatibilité scène (${providerId}) : génère une scène 2D minimale de 1 seconde avec un fond noir, le texte lisible TEST en blanc, et une entrée GSAP simple. Réponse courte.`;

    const t0 = Date.now();
    try {
        let res = null;
        if (providerId === 'gemini') {
            res = await callGeminiProvider(systemPrompt, userPrompt, 0.2, customConfig.model, customConfig.apiKey);
        } else if (providerId === 'groq') {
            res = await callGroqProvider(systemPrompt, userPrompt, 0.2, customConfig.model, customConfig.apiKey);
        } else if (providerId === 'openrouter') {
            res = await callOpenRouterProvider(systemPrompt, userPrompt, 0.2, customConfig.model, customConfig.apiKey);
        } else if (providerId === 'cloudflare') {
            res = await callCloudflareProvider(systemPrompt, userPrompt, 0.2, customConfig.model, customConfig.apiKey, customConfig.accountId);
        } else {
            throw new Error(`Provider inconnu: ${providerId}`);
        }
        res = normalizeScenePayload(res, 1);
        const sceneShapeValid = res && typeof res.htmlContent === 'string' && /<div\b[^>]*\bid=["']scene_1["']/i.test(res.htmlContent)
            && typeof res.customCss === 'string' && typeof res.gsapTimelineCode === 'string' && Boolean(res.gsapTimelineCode.trim());
        if (!sceneShapeValid) {
            const received = res && typeof res === 'object'
                ? Object.keys(res).map(key => `${key}:${typeof res[key]}`).join(', ').slice(0, 240)
                : typeof res;
            const receivedLengths = res && typeof res === 'object'
                ? `root=${Boolean(typeof res.htmlContent === 'string' && /<div\b[^>]*\bid=["']scene_1["']/i.test(res.htmlContent))}, css=${String(res.customCss || '').length}, gsap=${String(res.gsapTimelineCode || '').length}`
                : '';
            throw new Error(`Le fournisseur répond, mais sa scène ne respecte pas le schéma MarvidFlow. Champs reçus: ${received || 'aucun'}${receivedLengths ? `; ${receivedLengths}` : ''}.`);
        }
        try { new vm.Script(res.gsapTimelineCode, { filename: `${providerId}-scene-test.js` }); }
        catch (syntaxError) { throw new Error(`Le JSON est valide, mais le JavaScript GSAP est invalide: ${syntaxError.message}`); }
        const latency = Date.now() - t0;
        return {
            success: true, latencyMs: latency, provider: providerId, data: res,
            sceneValidation: { htmlChars: res.htmlContent.length, cssChars: res.customCss.length, gsapChars: res.gsapTimelineCode.length }
        };
    } catch (e) {
        const latency = Date.now() - t0;
        return { success: false, latencyMs: latency, provider: providerId, error: e.message };
    }
}

module.exports = {
    callAiKombo,
    callAiKomboWithMeta,
    testSingleProvider,
    callGeminiProvider,
    callGroqProvider,
    callOpenRouterProvider,
    normalizeScenePayload,
    callCloudflareProvider
};
