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

const ROOT_DIR = path.resolve(__dirname, '..');
const USER_DATA_DIR = process.env.VIBE_USER_DATA || ROOT_DIR;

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

        throw new Error(`Échec parsing JSON IA: ${e1.message}. Extrait: ${candidate.slice(0, 150)}...`);
    }
}

// -----------------------------------------------------------------------------
// 3. FOURNISSEURS INDIVIDUELS
// -----------------------------------------------------------------------------

// 3a. Google Gemini API
async function callGeminiProvider(systemPrompt, userPrompt, temperature = 0.7, preferredModel = '') {
    const config = loadApiConfig();
    const apiKey = (config.google_api_key || process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
        throw new Error("Clé API Google Gemini manquante dans api_config.json");
    }

    const candidateModels = [
        ...(preferredModel ? [preferredModel] : []),
        ...(config.gemini_model ? [config.gemini_model] : []),
        'gemini-2.5-flash',
        'gemini-1.5-flash',
        'gemini-2.0-flash',
        'gemini-3.5-flash-lite',
        'gemini-flash-latest'
    ].filter((m, idx, arr) => m && arr.indexOf(m) === idx);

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
                    timeout: 45000
                };

                const req = https.request(options, (res) => {
                    let body = '';
                    res.on('data', chunk => { body += chunk; });
                    res.on('end', () => {
                        if (res.statusCode < 200 || res.statusCode >= 300) {
                            return reject(new Error(`Gemini HTTP ${res.statusCode} (${model}): ${body.slice(0, 200)}`));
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
                    reject(new Error(`Timeout (45s) Gemini (${model})`));
                });
                req.on('error', reject);
                req.write(postData);
                req.end();
            });

            return result;
        } catch (err) {
            lastError = err;
            console.warn(`[Gemini Fallback] Modèle ${model} échoué: ${err.message}`);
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

    return new Promise((resolve, reject) => {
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
            timeout: 45000
        };

        const req = https.request(options, (res) => {
            let body = '';
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => {
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    return reject(new Error(`Groq HTTP ${res.statusCode} (${model}): ${body.slice(0, 200)}`));
                }
                try {
                    const data = JSON.parse(body);
                    const content = data.choices?.[0]?.message?.content;
                    if (!content) return reject(new Error(`Réponse Groq vide (${model})`));
                    resolve(cleanAndParseJson(content));
                } catch (e) {
                    reject(e);
                }
            });
        });

        req.on('timeout', () => {
            req.destroy();
            reject(new Error(`Timeout (45s) Groq (${model})`));
        });
        req.on('error', reject);
        req.write(postData);
        req.end();
    });
}

// 3c. OpenRouter API
async function callOpenRouterProvider(systemPrompt, userPrompt, temperature = 0.7, preferredModel = '') {
    const config = loadApiConfig();
    const apiKey = (config.openrouter_api_key || process.env.OPENROUTER_API_KEY || '').trim();
    if (!apiKey) {
        throw new Error("Clé API OpenRouter manquante dans api_config.json");
    }

    const model = preferredModel || config.openrouter_model || 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free';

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
            timeout: 45000
        };

        const req = https.request(options, (res) => {
            let body = '';
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => {
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    return reject(new Error(`OpenRouter HTTP ${res.statusCode} (${model}): ${body.slice(0, 200)}`));
                }
                try {
                    const data = JSON.parse(body);
                    const content = data.choices?.[0]?.message?.content;
                    if (!content) return reject(new Error(`Réponse OpenRouter vide (${model})`));
                    resolve(cleanAndParseJson(content));
                } catch (e) {
                    reject(e);
                }
            });
        });

        req.on('timeout', () => {
            req.destroy();
            reject(new Error(`Timeout (45s) OpenRouter (${model})`));
        });
        req.on('error', reject);
        req.write(postData);
        req.end();
    });
}

// -----------------------------------------------------------------------------
// 4. MOTEUR DU KOMBO IA (ORCHESTRATION & BASCULE AUTOMATIQUE)
// -----------------------------------------------------------------------------
async function callAiKomboWithMeta(systemPrompt, userPrompt, temperature = 0.7, preferredAi = null) {
    const config = loadApiConfig();

    // 0. Si une IA spécifique est demandée par l'utilisateur (ex: 'gemini', 'groq', 'openrouter')
    if (preferredAi && preferredAi !== 'kombo' && preferredAi !== 'auto') {
        const pId = String(preferredAi).toLowerCase().trim();
        console.log(`[IA Spécifique] Exécution directe demandée pour : ${pId}`);
        try {
            if (pId === 'gemini') {
                const m = config.gemini_model || 'gemini-2.5-flash';
                const data = await callGeminiProvider(systemPrompt, userPrompt, temperature, m);
                return { data, provider: 'Google Gemini', model: m };
            } else if (pId === 'groq') {
                const m = config.groq_model || 'qwen/qwen3.8-27b';
                const data = await callGroqProvider(systemPrompt, userPrompt, temperature, m);
                return { data, provider: 'Groq Cloud AI', model: m };
            } else if (pId === 'openrouter') {
                const m = config.openrouter_model || 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free';
                const data = await callOpenRouterProvider(systemPrompt, userPrompt, temperature, m);
                return { data, provider: 'OpenRouter', model: m };
            }
        } catch (specErr) {
            console.warn(`[IA Spécifique] Échec direct de ${pId} (${specErr.message}). Bascule automatique sur le Kombo IA de secours...`);
        }
    }

    // 1. Déterminer l'ordre des modèles du Kombo
    let komboList = [];

    if (Array.isArray(config.ai_kombo_order) && config.ai_kombo_order.length > 0) {
        komboList = config.ai_kombo_order.filter(item => item && item.enabled !== false);
    }

    if (komboList.length === 0) {
        komboList = [
            { id: 'gemini', name: 'Google Gemini', model: config.gemini_model || 'gemini-2.5-flash', enabled: true },
            { id: 'groq', name: 'Groq Cloud AI', model: config.groq_model || 'qwen/qwen3.8-27b', enabled: Boolean(config.groq_api_key) },
            { id: 'openrouter', name: 'OpenRouter', model: config.openrouter_model || 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', enabled: Boolean(config.openrouter_api_key) }
        ].filter(item => item.enabled);
    }

    const errors = [];

    for (let i = 0; i < komboList.length; i++) {
        const provider = komboList[i];
        const providerId = provider.id;
        const providerName = provider.name || providerId;
        const modelName = provider.model || '';

        console.log(`[Kombo IA] Étape ${i + 1}/${komboList.length} : Tentative avec ${providerName} (${modelName})...`);

        try {
            let result = null;
            if (providerId === 'gemini') {
                result = await callGeminiProvider(systemPrompt, userPrompt, temperature, modelName);
            } else if (providerId === 'groq') {
                result = await callGroqProvider(systemPrompt, userPrompt, temperature, modelName);
            } else if (providerId === 'openrouter') {
                result = await callOpenRouterProvider(systemPrompt, userPrompt, temperature, modelName);
            } else {
                throw new Error(`Fournisseur IA inconnu: ${providerId}`);
            }

            console.log(`[Kombo IA] SUCCÈS avec ${providerName} !`);
            return { data: result, provider: providerName, model: modelName || providerId };
        } catch (err) {
            console.warn(`[Kombo IA Fallback] Échec de ${providerName} (${err.message}).`);
            errors.push({ provider: providerName, error: err.message });
        }
    }

    const summaryErrors = errors.map(e => `• ${e.provider}: ${e.error}`).join('\n');
    throw new Error(`Tous les modèles de votre Kombo IA ont échoué :\n${summaryErrors}`);
}

async function callAiKombo(systemPrompt, userPrompt, temperature = 0.7, preferredAi = null) {
    const res = await callAiKomboWithMeta(systemPrompt, userPrompt, temperature, preferredAi);
    return res.data;
}

// -----------------------------------------------------------------------------
// 5. TESTEUR DE PROVIDER EN DIRECT
// -----------------------------------------------------------------------------
async function testSingleProvider(providerId, customConfig = {}) {
    const systemPrompt = "Tu es un assistant IA de test pour AutoFrame Studio. Réponds UNIQUEMENT avec un objet JSON valide.";
    const userPrompt = "Réponds avec exactement ce format: {\"status\": \"ok\", \"message\": \"Connexion réussie\", \"provider\": \"" + providerId + "\"}";

    const t0 = Date.now();
    try {
        let res = null;
        if (providerId === 'gemini') {
            res = await callGeminiProvider(systemPrompt, userPrompt, 0.2, customConfig.model);
        } else if (providerId === 'groq') {
            res = await callGroqProvider(systemPrompt, userPrompt, 0.2, customConfig.model, customConfig.apiKey);
        } else if (providerId === 'openrouter') {
            res = await callOpenRouterProvider(systemPrompt, userPrompt, 0.2, customConfig.model);
        } else {
            throw new Error(`Provider inconnu: ${providerId}`);
        }
        const latency = Date.now() - t0;
        return { success: true, latencyMs: latency, provider: providerId, data: res };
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
    callOpenRouterProvider
};
