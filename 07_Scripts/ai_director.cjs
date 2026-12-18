/**
 * AI_DIRECTOR.CJS — Moteur Orchestrateur Autonome de Création Vidéo IA (AutoFrame)
 * 
 * Architecture séquentielle et résiliente par étapes concrètes :
 * 1. Initialisation du projet vidéo HTML & Plan narratif découpé (Storyboard avec timecodes stricts).
 * 2. Gestion de la Voix Off (génération TTS ElevenLabs/Edge TTS ou fichier fourni) & Pose directe sur la timeline.
 * 3. Gestion & Téléchargement des Assets (logos vectoriels, drapeaux, cartes, captures web, blasons, chroma key).
 * 4. Découpage et Génération Scène par Scène (Animations & Transitions GSAP avec synchronisation mot-à-mot sur les paroles).
 *    -> Sauvegarde après chaque scène dans un Checkpoint (.checkpoint.json). En cas de blocage ou interruption,
 *       le pipeline reprend exactement à la scène suivante sans tout recommencer !
 * 5. Sous-titres dynamiques mot-à-mot (style Hormozi) & Finalisation complète.
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const vm = require('vm');
const { exec, execFile, execSync } = require('child_process');
const { fetchFlag } = require('./fetch_flag.cjs');
const { parseRoadmapMarkdown, extractCssValue } = require('./roadmap_generator.cjs');
const { ensureSfxCollection } = require('./fetch_sfx.cjs');
const {
    normalizeText,
    loadCondensedRulesAndSkills,
    loadRequestedSkillDirectives,
    loadProjectScriptCatalog,
    scanRelevantLocalAssets,
    performWebResearch,
    resolveAudioRequirements,
    userRequestsThreeD
} = require('./video_context.cjs');

/**
 * Télécharge un logo vectoriel SVG officiel depuis Iconify Logos API si non disponible localement
 */
function downloadIconifySvg(iconName, destPath) {
    return new Promise((resolve) => {
        const url = `https://api.iconify.design/logos/${iconName}.svg`;
        https.get(url, (res) => {
            if (res.statusCode === 200) {
                let data = '';
                res.on('data', chunk => data += chunk);
                res.on('end', () => {
                    if (data && data.includes('<svg')) {
                        fs.writeFileSync(destPath, data, 'utf8');
                        resolve(true);
                        return;
                    }
                    resolve(false);
                });
            } else {
                resolve(false);
            }
        }).on('error', () => resolve(false));
    });
}

/**
 * Télécharge un logo vectoriel SVG depuis Iconify Simple-Icons (3000+ marques tech et mondiales)
 */
function downloadIconifySimpleIcon(iconName, destPath) {
    return new Promise((resolve) => {
        const url = `https://api.iconify.design/simple-icons/${iconName}.svg`;
        https.get(url, (res) => {
            if (res.statusCode === 200) {
                let data = '';
                res.on('data', chunk => data += chunk);
                res.on('end', () => {
                    if (data && data.includes('<svg')) {
                        fs.writeFileSync(destPath, data, 'utf8');
                        resolve(true);
                        return;
                    }
                    resolve(false);
                });
            } else {
                resolve(false);
            }
        }).on('error', () => resolve(false));
    });
}

function execAsync(cmd, timeout = 25000) {
    return new Promise((resolve) => {
        const electronChild = Boolean(process.versions.electron);
        const command = electronChild ? cmd.replace(/^\s*node\s+/i, `"${process.execPath}" `) : cmd;
        const env = electronChild ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
        exec(command, { timeout, env, windowsHide: true }, (err, stdout, stderr) => {
            if (err) return resolve({ success: false, err });
            resolve({ success: true, stdout, stderr });
        });
    });
}

const ROOT_DIR = path.resolve(__dirname, '..');
const USER_DATA_DIR = process.env.VIBE_USER_DATA || ROOT_DIR;
const CONFIG_PATH = process.env.VIBE_USER_DATA
    ? path.join(process.env.VIBE_USER_DATA, 'api_config.json')
    : path.join(ROOT_DIR, '07_Scripts', 'api_config.json');

// Helper pour charger les directives des skills de conception et physique 2D (condensé via video_context.cjs)
function loadSkillsDirectives(prompt = '', customScript = '', payload = {}) {
    try {
        return loadCondensedRulesAndSkills(prompt, customScript, payload, { includeSkills: false });
    } catch (e) {
        throw new Error(`Impossible de charger les règles et skills nécessaires à la création : ${e.message}`);
    }
}

// Helper pour inspecter et charger les consignes du template sélectionné (06_Templates/)
function loadTemplateDirectives(chosenTemplate) {
    if (!chosenTemplate || chosenTemplate === 'none' || chosenTemplate === 'libre') return null;
    try {
        const templatesDir = path.join(ROOT_DIR, '06_Templates');
        if (!fs.existsSync(templatesDir)) return null;
        const files = fs.readdirSync(templatesDir);
        const norm = chosenTemplate.toLowerCase().replace(/[^a-z0-9]/g, '');
        const found = files.find(f => {
            const fNorm = f.toLowerCase().replace(/\.html$/i, '').replace(/[^a-z0-9]/g, '');
            return fNorm === norm || fNorm.includes(norm) || norm.includes(fNorm);
        });
        if (found) {
            const content = fs.readFileSync(path.join(templatesDir, found), 'utf8');
            const styleMatch = content.match(/<style>([\s\S]*?)<\/style>/i);
            const bodyMatch = content.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
            return {
                fileName: found,
                styleSnippet: styleMatch ? styleMatch[1].trim() : '',
                htmlSnippet: bodyMatch ? bodyMatch[1].replace(/<script[\s\S]*?<\/script>/gi, '').trim() : ''
            };
        }
    } catch (e) {
        console.warn('Erreur chargement template:', e.message);
    }
    return null;
}

// Helper pour charger les clés API
function loadApiConfig() {
    try {
        if (fs.existsSync(CONFIG_PATH)) {
            return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
        }
    } catch (e) {
        console.error('Erreur lecture api_config.json:', e);
    }
    return {};
}

// Extraction précise de la durée audio via FFmpeg
function getAudioDuration(filePath) {
    return new Promise((resolve) => {
        try {
            if (!filePath || !fs.existsSync(filePath)) return resolve(null);
            const ffmpegPath = require('@ffmpeg-installer/ffmpeg')?.path || 'ffmpeg';
            execFile(ffmpegPath, ['-i', filePath], (err, stdout, stderr) => {
                const text = (stderr || '') + (stdout || '');
                const m = text.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}\.\d+)/);
                if (m) {
                    const sec = parseFloat(m[1]) * 3600 + parseFloat(m[2]) * 60 + parseFloat(m[3]);
                    return resolve(Math.round(sec * 100) / 100);
                }
                resolve(null);
            });
        } catch (e) {
            resolve(null);
        }
    });
}

// Transcription locale Whisper avec détection des silences / espaces vides (>= 0.6s)
async function transcribeVoiceWithPauses(audioPath) {
    if (!audioPath || !fs.existsSync(audioPath)) return null;
    const ffmpegPath = require('@ffmpeg-installer/ffmpeg')?.path || 'ffmpeg';
    const tempWav = path.join(path.dirname(audioPath), `_whisper_${Date.now()}.wav`);
    try {
        execSync(`"${ffmpegPath}" -y -i "${audioPath}" -ar 16000 -ac 1 -c:a pcm_s16le "${tempWav}"`, { stdio: 'ignore' });
        const { pipeline } = require('@xenova/transformers');
        const transcriber = await pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny');
        const result = await transcriber(tempWav, { chunk_length_s: 30, return_timestamps: 'word' });
        const chunks = Array.isArray(result?.chunks) ? result.chunks : [];
        const words = chunks
            .map(c => ({
                word: String(c.text || '').trim(),
                start: Number(c.timestamp?.[0] ?? 0),
                end: Number(c.timestamp?.[1] ?? ((c.timestamp?.[0] ?? 0) + 0.3))
            }))
            .filter(w => w.word);

        const segments = [];
        const pauses = [];
        let curWords = [];
        let prevEnd = 0;

        for (let i = 0; i < words.length; i++) {
            const w = words[i];
            const gap = w.start - prevEnd;
            if (gap >= 0.6 && prevEnd > 0) {
                pauses.push({
                    start: Number(prevEnd.toFixed(2)),
                    end: Number(w.start.toFixed(2)),
                    duration: Number(gap.toFixed(2))
                });
                if (curWords.length > 0) {
                    segments.push({
                        start: curWords[0].start,
                        end: curWords[curWords.length - 1].end,
                        text: curWords.map(x => x.word).join(' ')
                    });
                    curWords = [];
                }
            }
            curWords.push(w);
            const endsSentence = /[.!?]$/.test(w.word);
            if ((endsSentence && curWords.length >= 4) || curWords.length >= 16 || i === words.length - 1) {
                segments.push({
                    start: curWords[0].start,
                    end: curWords[curWords.length - 1].end,
                    text: curWords.map(x => x.word).join(' ')
                });
                curWords = [];
            }
            prevEnd = Math.max(prevEnd, w.end);
        }
        return { text: String(result?.text || '').trim(), words, segments, pauses };
    } catch (err) {
        console.warn('[Whisper Transcription] Non disponible ou échec :', err.message);
        return null;
    } finally {
        try { if (fs.existsSync(tempWav)) fs.unlinkSync(tempWav); } catch (_) {}
    }
}

// Détection de la clarté d'une couleur (pour contraste automatique)
function isColorLight(colorStr) {
    if (!colorStr) return false;
    const clean = colorStr.toLowerCase().trim();
    if (clean === '#ffffff' || clean === 'white' || clean.includes('#f8') || clean.includes('#fa') || clean.includes('#f1') || clean.includes('#f5')) return true;
    if (clean === '#000000' || clean === 'black') return false;
    const m = clean.match(/#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/);
    if (m) {
        const r = parseInt(m[1], 16), g = parseInt(m[2], 16), b = parseInt(m[3], 16);
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        return luma > 140;
    }
    return false;
}

// Appel sécurisé à Google Gemini API (Multi-modèles, IPv4 forcé, timeout, retry)
// Appel IA via le Kombo Multi-Modèles (Gemini, Groq, OpenRouter)
const { callAiKombo, normalizeScenePayload } = require('./ai_kombo.cjs');
async function callGeminiAPI(systemPrompt, userPrompt, temperature = 0.7, preferredAi = null, onProviderFailure = null, providerAffinity = null, onProviderSuccess = null) {
    return await callAiKombo(systemPrompt, userPrompt, temperature, preferredAi, onProviderFailure, providerAffinity, onProviderSuccess);
}

// Extraction d'un slug court, clair et pertinent (2 à 3 mots clés du sujet)
function extractCleanSlug(text, maxWords = 3) {
    if (!text || typeof text !== 'string') return 'video';
    const stopWords = new Set([
        'concois', 'cree', 'creer', 'creez', 'generer', 'genere', 'faire', 'fais', 'fait', 'animation', 'motion', 'design',
        'video', 'clip', 'secondes', 'seconde', 'sec', 'pour', 'dans', 'avec', 'sur', 'au',
        'aux', 'style', 'de', 'du', 'des', 'un', 'une', 'le', 'la', 'les', 'et', 'en', 'par',
        'ce', 'cette', 'ces', 'mon', 'ma', 'mes', 'ton', 'ta', 'tes', 'son', 'sa', 'ses',
        'moi', 'toi', 'lui', 'nous', 'vous', 'leur', 'je', 'tu', 'il', 'elle', 'on', 'ils', 'elles', 'me', 'te', 'se',
        'qui', 'que', 'quoi', 'dont', 'ou', 'est', 'sont', 'comme', 'plus', 'tres', 'bien',
        'dune', 'dun', 'afin', 'vers', 'sous', 'sans', 'tout', 'tous', 'toute', 'toutes',
        'nouvelle', 'nouveau', 'presentation', 'presente', 'montre', 'montrer', 'illustre', 'affiche', 'donne', 'donner',
        'part', 'dure', 'durant', 'temps', 'autour', 'produis', 'produire', 'realise', 'realiser'
    ]);
    const clean = text
        .toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9\s_-]/g, ' ')
        .replace(/[-_\s]+/g, ' ')
        .trim();

    let words = clean.split(' ').filter(w => w.length > 1 && !stopWords.has(w) && !/^\d+s?$/.test(w));
    if (words.length === 0) {
        words = clean.split(' ').filter(w => w.length > 2);
    }
    const finalWords = words.slice(0, Math.min(words.length, Math.max(2, maxWords)));
    return (finalWords.length > 0 ? finalWords.join('_') : 'video').slice(0, 35);
}

function sanitizeFilename(name) {
    return extractCleanSlug(name, 3);
}

// Création récursive de dossiers
function ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
    }
}

// Découpage déterministe d'un script horodaté en scènes précises
function parseTimestampedScript(scriptText, fallbackDuration = 18.0) {
    if (!scriptText || typeof scriptText !== 'string') return [];
    
    const blockRegex = /\[?\s*(\d{1,2}):(\d{2})\s*(?:-|à|to)\s*(\d{1,2}):(\d{2})\s*\]?([\s\S]*?)(?=\[?\s*\d{1,2}:\d{2}\s*(?:-|à|to)\s*\d{1,2}:\d{2}|$)/gi;
    const matches = [...scriptText.matchAll(blockRegex)];
    
    if (matches.length > 0) {
        return matches.map((m, idx) => {
            const startSec = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
            const endSec = parseInt(m[3], 10) * 60 + parseInt(m[4], 10);
            const body = (m[5] || '').trim();
            
            let voice = '';
            let visual = '';
            const lines = body.split('\n');
            lines.forEach(l => {
                const tr = l.trim();
                if (/^(?:voix|voice|narrateur)\s*:/i.test(tr)) {
                    voice += (voice ? ' ' : '') + tr.replace(/^(?:voix|voice|narrateur)\s*:\s*/i, '').trim();
                } else if (/^(?:visuel|visual|scene|ecran|titre)\s*:/i.test(tr)) {
                    visual += (visual ? ' ' : '') + tr.replace(/^(?:visuel|visual|scene|ecran|titre)\s*:\s*/i, '').trim();
                } else if (tr && !voice) {
                    voice = tr;
                } else if (tr && !visual) {
                    visual = tr;
                }
            });
            
            return {
                id: idx + 1,
                timeStart: startSec,
                timeEnd: Math.max(endSec, startSec + 1.5),
                duration: Math.max(endSec - startSec, 1.5),
                voiceLine: voice || body,
                visualConcept: visual || voice || body
            };
        });
    }
    return [];
}

// Gestion des Checkpoints (persistance de l'état de création séquentielle)
function getCheckpointPath(videoPath) {
    const fullPath = path.isAbsolute(videoPath) ? videoPath : path.resolve(USER_DATA_DIR, videoPath);
    return fullPath.replace(/\.html$/i, '') + '.checkpoint.json';
}

function loadCheckpoint(checkpointPath) {
    try {
        if (fs.existsSync(checkpointPath)) {
            return JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
        }
    } catch (e) {
        console.warn("[Checkpoint] Erreur lecture checkpoint:", e.message);
    }
    return null;
}

function saveCheckpoint(checkpointPath, data) {
    try {
        ensureDir(path.dirname(checkpointPath));
        fs.writeFileSync(checkpointPath, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
        console.error("[Checkpoint] Erreur sauvegarde checkpoint:", e.message);
    }
}

// =========================================================================
// INVENTAIRE EN MÉMOIRE DES OUTILS ET SKILLS DU PROJET (ZÉRO FICHIER RÉSIDUEL)
// =========================================================================
function inspectRelevantToolsAndSkills(prompt, customScript = '') {
    const text = (prompt + ' ' + customScript).toLowerCase();
    const tools = [];
    const skills = [];
    let visualStrategy = 'motion_design_vectoriel';

    // 1. 3D WebGL / Procédural / Modèles
    if (/\b3d\b|three\s*\.?\s*js|\bglb\b|\bgltf\b|mod[eé]lisation\s+(?:en\s+)?3d|objet\s+(?:en\s+)?3d/i.test(text)) {
        tools.push('image2threejs.cjs (génération procédurale 3D sans GLB, zéro latence, rig natif GSAP)');
        skills.push('threejs_3d (caméra third-person over-the-shoulder, CatmullRomCurve3, zéro collision/clipping, pas de fond cosmos)');
        visualStrategy = '3d_immersion';
    } else if (/\bglb\b|\bgltf\b|mod[eè]le\s+3d|poly haven|khronos/i.test(text)) {
        tools.push('fetch_3d_model.cjs (téléchargement GLB photoréaliste)');
        visualStrategy = '3d_gltf';
    }

    // 2. Logos officiels de marques
    if (/logo|marque|apple|nike|tesla|google|meta|amazon|rolex|spotify|netflix|stripe|openai/i.test(text)) {
        tools.push('brandfetch.cjs (logos officiels vectoriels SVG)');
        skills.push('design_composition (pas de cercle pixelisé ni de halo destructeur sur les logos)');
    }

    // 3. Cartes et géographie
    if (/carte|map|satellite|géographie|pays|ville|trajet|itinéraire|france|paris|tokyo/i.test(text)) {
        tools.push('fetch_map.cjs & stitch_map.cjs (cartographie satellite HD)');
    }

    // 4. Captures d'écrans web réelles
    if (/https?:\/\/|[a-z0-9-]+\.(?:com|io|fr|app|ai|dev)/i.test(text) || /dashboard|saas|interface/i.test(text)) {
        tools.push('record_web.cjs (captures d\'écrans HD de vrais sites web)');
        visualStrategy = 'saas_mockup';
    }

    // 5. Sound Design & Rythme
    if (!/sans son|muet|none/i.test(text)) {
        tools.push('sfx.py (sound design percutant, whooshes, impacts rythmés aux transitions)');
        skills.push('sound_design');
    }

    // 6. Typographie & Mouvements de Caméra
    skills.push('text_animation (double typographie fashion light + bold, révélation mot par mot cinématique)');
    skills.push('Camera (mouvements justifiés, règle des tiers, transitions motivées portal/zoom/slide, flou de mouvement SVG déterministe)');

    return {
        tools,
        skills,
        visualStrategy
    };
}

function ensureThreeCanvas(sceneHtml, sceneIndex) {
    const id = `three_scene_${sceneIndex}`;
    const aiCanvas = new RegExp(`<canvas\\b(?=[^>]*\\bid=["']${id}["'])[^>]*>(?:[\\s\\S]*?<\\/canvas>)?`, 'gi');
    const cleanSceneHtml = sceneHtml.replace(aiCanvas, '');
    const canvas = `<canvas id="${id}" class="marvid-three-canvas" aria-hidden="true"></canvas>`;
    const rootPattern = new RegExp(`(<div\\b(?=[^>]*\\bid=["']scene_${sceneIndex}["'])[^>]*>)`, 'i');
    if (!rootPattern.test(cleanSceneHtml)) {
        throw new Error(`Scène ${sceneIndex} : conteneur scene_${sceneIndex} absent, impossible d'ancrer le rendu 3D.`);
    }
    return cleanSceneHtml.replace(rootPattern, `$1${canvas}`);
}

function getUnapprovedAssetReferences(sceneCode, allowedPaths = [], allowLogos = false) {
    const allowed = new Set(allowedPaths.map(value => String(value).replace(/\\/g, '/').replace(/^\//, '')));
    const combined = `${sceneCode.htmlContent || ''}\n${sceneCode.customCss || ''}\n${sceneCode.gsapTimelineCode || ''}`;
    const references = new Set();
    for (const match of combined.matchAll(/\b(?:src|poster)\s*=\s*["']([^"']+)["']/gi)) references.add(match[1]);
    for (const match of combined.matchAll(/url\(\s*["']?([^)'"\s]+)["']?\s*\)/gi)) {
        if (/\.(?:png|jpe?g|webp|gif|svg|mp4|webm|glb|gltf)(?:[?#]|$)/i.test(match[1])) references.add(match[1]);
    }
    for (const match of combined.matchAll(/\.load\(\s*["']([^"']+)["']/gi)) references.add(match[1]);

    const unapproved = [...references].filter(ref => {
        if (/^(?:data:|blob:|#)/i.test(ref)) return false;
        let decoded = ref;
        try { decoded = decodeURIComponent(ref); } catch (_) { /* garder la référence brute si son encodage est invalide */ }
        const normalized = decoded.replace(/\\/g, '/').replace(/^\//, '');
        return !allowed.has(normalized) && ![...allowed].some(approved => normalized.endsWith(approved));
    });
    const hasLogoStructure = /(?:logo[-_ ]?(?:badge|final)|class\s*=\s*["'][^"']*\blogo\b)/i.test(sceneCode.htmlContent || '');
    const approvedLogoProvided = [...allowed].some(asset => /(?:^|\/)(?:logos?|football)(?:\/|$)/i.test(asset));
    const inventedLogo = hasLogoStructure && (!allowLogos || !approvedLogoProvided);
    if (inventedLogo) unapproved.push('marque/logo non demandé dans le brief');
    return [...new Set(unapproved)];
}

function filterAssetsForScene(assetLines, scenePlan = {}) {
    const context = normalizeText([
        scenePlan.visualFormat, scenePlan.type, scenePlan.headline,
        scenePlan.concept, scenePlan.voiceLine
    ].filter(Boolean).join(' '));
    const genericVisualTerms = new Set(['design', 'motion', 'style', 'visual', 'format', 'scene', 'camera', 'cinematic', 'cinema', 'dynamic', 'hero', 'reveal', 'tracking', 'shot', 'climax', 'plan', 'street', 'route', 'marche', 'crowd', 'foule', 'personnage']);
    const contextWords = new Set(context.split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !genericVisualTerms.has(w)));
    const paths = [];
    const lines = (assetLines || []).filter(line => {
        const pathMatches = [...String(line).matchAll(/["']([^"']+\.(?:svg|png|jpe?g|webp|gif|mp4|webm|glb|gltf))["']/gi)];
        const assetPath = pathMatches.length ? pathMatches[pathMatches.length - 1][1] : '';
        if (!assetPath) return false;
        const base = normalizeText(path.basename(assetPath).replace(/\.[^.]+$/, ''));
        const words = base.split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !['logo', 'official', 'asset', 'image', 'capture', 'upload'].includes(w));
        const relevant = words.length > 0 && words.some(word => contextWords.has(word));
        if (relevant) paths.push(assetPath);
        return relevant;
    });
    return { lines, paths };
}

function buildThreeSceneRuntime(sceneConfigs, width, height, sceneBrief = '') {
    if (!sceneConfigs.length) return '';
    return `
        // Rendu Three.js piloté par la timeline pour chaque scène demandée en 3D.
        const __threeScenes = ${JSON.stringify(sceneConfigs)};
        const __threeBrief = ${JSON.stringify(sceneBrief)};
        const __isCrowdStreet = /crowd|foule|street|route|road|avenue|marche|walking|walk/i.test(__threeBrief);
        window.__MARVID_3D_RUNTIME_STATUS = { required: true, ready: false, scenes: {}, error: null };
        window.__MARVID_3D_RUNTIMES = [];
        try {
            if (!window.THREE || !THREE.WebGLRenderer) throw new Error('Three.js/WebGL indisponible.');
            const __mat = color => new THREE.MeshStandardMaterial({ color, roughness: 0.82 });
            const __box = (parent, size, color, position) => {
                const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), __mat(color));
                mesh.position.set(...position); mesh.castShadow = true; mesh.receiveShadow = true; parent.add(mesh); return mesh;
            };
            const __makePerson = (parent, colors, scale = 1) => {
                const person = new THREE.Group(); person.scale.setScalar(scale); parent.add(person);
                __box(person, [0.55, 0.76, 0.3], colors.top, [0, 1.03, 0]);
                __box(person, [0.38, 0.42, 0.38], colors.skin, [0, 1.66, 0]);
                const limbs = [];
                [-1, 1].forEach(side => {
                    const leg = new THREE.Group(); leg.position.set(side * 0.16, 0.68, 0); person.add(leg);
                    __box(leg, [0.2, 0.66, 0.22], colors.pants, [0, -0.32, 0]); limbs.push(leg);
                    const arm = new THREE.Group(); arm.position.set(side * 0.39, 1.29, 0); person.add(arm);
                    __box(arm, [0.18, 0.62, 0.2], colors.top, [0, -0.3, 0]); limbs.push(arm);
                });
                person.userData.walk = phase => {
                    limbs[0].rotation.x = Math.sin(phase) * 0.45; limbs[1].rotation.x = -Math.sin(phase) * 0.45;
                    limbs[2].rotation.x = -Math.sin(phase) * 0.32; limbs[3].rotation.x = Math.sin(phase) * 0.32;
                    person.position.y = Math.abs(Math.sin(phase * 2)) * 0.035;
                };
                return person;
            };
            __threeScenes.forEach(cfg => {
                const canvas = document.getElementById('three_scene_' + cfg.id);
                const root = document.getElementById('scene_' + cfg.id);
                if (!canvas || !root) throw new Error('Canvas/conteneur manquant pour la scène 3D ' + cfg.id);
                canvas.classList.add('marvid-three-canvas');
                canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:1;pointer-events:none;';
                Array.from(root.children).forEach(child => {
                    if (child === canvas) return;
                    if (getComputedStyle(child).position === 'static') child.style.position = 'relative';
                    if (!child.style.zIndex) child.style.zIndex = '2';
                });
                const scene = new THREE.Scene();
                const camera = new THREE.PerspectiveCamera(34, ${width} / ${height}, 0.1, 260);
                camera.position.set(0.15, 3.05, 7.6);
                const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
                renderer.setPixelRatio(1);
                renderer.setSize(${width}, ${height}, false);
                renderer.setClearColor(0x000000, 0);
                renderer.shadowMap.enabled = true;
                renderer.shadowMap.type = THREE.PCFSoftShadowMap;
                renderer.toneMapping = THREE.ACESFilmicToneMapping;
                renderer.toneMappingExposure = 1.08;
                scene.add(new THREE.HemisphereLight(0xeaf7ff, 0x475c37, 1.55));
                const key = new THREE.DirectionalLight(0xfff4dc, 2.1); key.position.set(-4, 9, 6); key.castShadow = true; scene.add(key);
                const fill = new THREE.DirectionalLight(0xb9e8ff, 0.75); fill.position.set(5, 4, -5); scene.add(fill);
                const world = new THREE.Group(); scene.add(world);
                const ground = new THREE.Mesh(new THREE.PlaneGeometry(220, 240), __mat(__isCrowdStreet ? 0x62675f : 0x252d3b));
                ground.rotation.x = -Math.PI / 2; ground.position.set(0, -0.06, -45); ground.receiveShadow = true; world.add(ground);
                const actors = [];
                if (__isCrowdStreet) {
                    const road = new THREE.Mesh(new THREE.PlaneGeometry(9, 240), __mat(0x292d33));
                    road.rotation.x = -Math.PI / 2; road.position.set(0, 0, -45); road.receiveShadow = true; world.add(road);
                    [-5.2, 5.2].forEach(x => { const walk = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 240), __mat(0x9b9588)); walk.rotation.x = -Math.PI / 2; walk.position.set(x, 0.015, -45); world.add(walk); });
                    for (let i = 0; i < 16; i++) {
                        const side = i % 2 ? 1 : -1, row = Math.floor(i / 2), z = -9 - row * 9;
                        const height = 7 + (i % 4) * 2.2, x = side * (7.4 + (row % 3) * 1.3);
                        __box(world, [3.7, height, 4.8], [0x343d49, 0x48515a, 0x55514a][i % 3], [x, height / 2, z]);
                        for (let w = 0; w < 2; w++) for (let f = 0; f < 3; f++) __box(world, [0.42, 0.72, 0.06], 0xb7b7a4, [x - 0.65 + w * 1.2, 1.5 + f * 1.65, z + 2.43]);
                    }
                    const crowdColors = [0x9e4f36, 0x315f7b, 0x766145, 0x3f714f, 0x6f5679, 0x9b8d70];
                    for (let i = 0; i < 12; i++) {
                        const side = i % 2 ? 1 : -1, row = Math.floor(i / 2);
                        const person = __makePerson(world, { skin: 0xc89772, top: crowdColors[i % crowdColors.length], pants: 0x303846 }, 0.76);
                        person.position.set(side * (2.25 + (row % 2) * 0.6), 0, -8 - row * 9); actors.push({ person, phase: i * 0.9, speed: 1.2 + (i % 3) * 0.35 });
                    }
                } else {
                    for (let i = 0; i < 9; i++) {
                        const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.55 + (i % 3) * 0.26, 1), __mat(i % 2 ? 0x5376a6 : 0x8e694a));
                        mesh.position.set((i - 4) * 1.2, 0.8 + (i % 3) * 0.35, -5 - (i % 4) * 2.3); mesh.castShadow = true; world.add(mesh);
                    }
                }
                const character = typeof createProceduralCharacter === 'function'
                    ? createProceduralCharacter({ top: cfg.accent || '#2563eb' })
                    : __makePerson(scene, { skin: 0xd4a17b, top: cfg.accent || 0x2563eb, pants: 0x293b56 }, 1.12);
                if (character.scale && character.scale.setScalar) character.scale.setScalar(1.12);
                character.traverse(node => { if (node.isMesh) { node.castShadow = true; node.receiveShadow = true; } });
                character.position.set(0, 0, 0);
                camera.lookAt(0, 1.15, -1.2);
                const runtime = { cfg, scene, camera, renderer, character, actors, world, renderCount: 0 };
                const draw = time => {
                    const span = Math.max(0.01, cfg.end - cfg.start);
                    const p = Math.min(1, Math.max(0, (time - cfg.start) / span));
                    if (character.userData.setWalkCycle) character.userData.setWalkCycle(p * 3.4);
                    else if (character.userData.walk) character.userData.walk(p * 11);
                    actors.forEach(actor => { actor.person.userData.walk(p * 11 + actor.phase); actor.person.position.z = -8 - (Math.floor(actor.phase) % 6) * 9 + ((p * actor.speed * 16) % 9); });
                    camera.position.x = Math.sin(p * Math.PI * 1.2) * (__isCrowdStreet ? 0.72 : 0.3);
                    camera.position.z = 7.6 - p * 0.45;
                    camera.lookAt(0, 1.15, -1.2);
                    renderer.render(scene, camera);
                    runtime.renderCount++;
                };
                runtime.draw = draw;
                draw(cfg.start);
                window.__MARVID_3D_RUNTIMES.push(runtime);
                window.__MARVID_3D_RUNTIME_STATUS.scenes[cfg.id] = { ready: true, model: __isCrowdStreet ? 'procedural-threejs-urban-crowd' : 'procedural-threejs-scene', renderedFrames: runtime.renderCount };
            });
            const __priorTimelineUpdate = tl.eventCallback('onUpdate');
            tl.eventCallback('onUpdate', function() {
                if (typeof __priorTimelineUpdate === 'function') __priorTimelineUpdate.apply(this, arguments);
                const now = tl.time();
                window.__MARVID_3D_RUNTIMES.forEach(runtime => {
                    if (now >= runtime.cfg.start - 0.05 && now <= runtime.cfg.end + 0.05) {
                        runtime.draw(now);
                        window.__MARVID_3D_RUNTIME_STATUS.scenes[runtime.cfg.id].renderedFrames = runtime.renderCount;
                    }
                });
            });
            window.__MARVID_3D_RUNTIME_STATUS.ready = window.__MARVID_3D_RUNTIMES.length === __threeScenes.length;
        } catch (error) {
            window.__MARVID_3D_RUNTIME_STATUS.error = error.message;
            console.error('[MarvidFlow 3D]', error);
        }
    `;
}

// =========================================================================
// NETTOYEUR / LINTER AUTOMATIQUE DE SCÈNE (GARDE-FOU MÉCANIQUE RÈGLES 40 & 41)
// =========================================================================
function sanitizeSceneCode(codeObj, sceneIndex) {
    if (!codeObj) return codeObj;
    let html = codeObj.htmlContent || '';
    let css = codeObj.customCss || '';
    let js = codeObj.gsapTimelineCode || '';

    // Règle 40 : Suppression des étiquettes / badges didactiques PowerPoint
    html = html.replace(/\[\s*(?:étape|scène|scene|règle|regle|chapitre|slide)\s*\d*\s*[:\-]?\s*[^\]]*\]/gi, '');
    html = html.replace(/<span[^>]*class="[^"]*tag-pill[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '');
    html = html.replace(/<div[^>]*class="[^"]*hud-telemetry[^"]*"[^>]*>[\s\S]*?<\/div>/gi, '');

    // Règle 41 : Suppression des faux boutons d'action web (c'est une vidéo, pas un site)
    html = html.replace(/<button[^>]*>\s*(?:commencer|sign up|s'inscrire|en savoir plus|cliquez ici|télécharger|start free|get started|demo|ajouter à l'agenda)[\s\S]*?<\/button>/gi, '');

    // Éviter toute duplication de #cameraMotionBlur / #cameraBlurFilter / #cameraRig à l'intérieur des scènes
    html = html.replace(/<svg[^>]*>[\s\S]*?<filter[^>]*id=["']cameraMotionBlur["'][\s\S]*?<\/filter>[\s\S]*?<\/svg>/gi, '');
    html = html.replace(/id=["']cameraRig["']/gi, `data-scene-rig="scene_${sceneIndex}"`);
    html = html.replace(/id=["']cameraBlurFilter["']/gi, `data-scene-blur="scene_${sceneIndex}"`);

    // FIX CRITIQUE GSAP : Nettoyer toute redéclaration locale de timeline orpheline qui gèlerait l'animation
    js = js.replace(/(?:const|let|var)\s+tl\s*=\s*gsap\.timeline\([^)]*\);?/g, '// [Master timeline reused]');
    js = js.replace(/window\.tl\s*=\s*tl;?/g, '');
    js = js.replace(/tl\.pause\(\);?/g, '');

    // Sécurité NaN dans le code GSAP
    if (js.includes('NaN')) {
        console.warn(`[Sanitizer] Détection de NaN dans le code GSAP scène ${sceneIndex}, nettoyage.`);
        js = js.replace(/\bNaN\b/g, '0');
    }

    // Les modèles ajoutent parfois await document.fonts.ready dans un bloc
    // script classique. Un await racine invalide tout le script et empêche la
    // timeline globale de s'initialiser ; le chargement des polices reste non
    // bloquant et toutes les autres erreurs de syntaxe sont refusées.
    js = js.replace(/\bawait\s+document\.fonts\.ready\s*;?/gi, 'document.fonts?.ready?.catch?.(() => {});');
    try {
        new vm.Script(`(() => {\n${js}\n})();`, { filename: `scene-${sceneIndex}-gsap.js` });
    } catch (syntaxError) {
        throw new Error(`Code GSAP invalide dans la scène ${sceneIndex} : ${syntaxError.message}`);
    }

    // Validation d'exécution GSAP réelle par scène (détecte les erreurs runtime dès la scène X, avant 98%)
    try {
        const gsapPath = path.join(ROOT_DIR, 'node_modules', 'gsap', 'dist', 'gsap.min.js');
        if (fs.existsSync(gsapPath)) {
            const gsapSrc = fs.readFileSync(gsapPath, 'utf8');
            const makeEl = () => ({
                style: {},
                classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
                setAttribute() {},
                getAttribute() { return null; },
                querySelectorAll() { return []; },
                querySelector() { return null; },
                getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }; },
                addEventListener() {}
            });
            const sandbox = {
                console: { log() {}, warn() {}, error() {} },
                setTimeout, clearTimeout,
                Math, Number, String, Array, Object, Boolean, JSON, Date, RegExp, Error, TypeError,
                document: {
                    createElement: makeEl,
                    createElementNS: makeEl,
                    querySelectorAll: () => [makeEl()],
                    querySelector: makeEl,
                    getElementById: makeEl,
                    documentElement: makeEl(),
                    body: makeEl()
                },
                playSfx: () => {},
                animateCameraBlur: () => {}
            };
            sandbox.window = sandbox;
            sandbox.self = sandbox;
            vm.runInNewContext(`${gsapSrc}\nconst tl = gsap.timeline({ paused: true });\nwindow.tl = tl;\n(() => {\n${js}\n})();\nconst dur = Math.max(0.5, tl.duration() || 1);\ntl.seek(0, false);\ntl.seek(dur * 0.5, false);\ntl.seek(dur, false);`, sandbox, { timeout: 1500 });
        }
    } catch (runtimeErr) {
        throw new Error(`Erreur d'exécution GSAP dans la scène ${sceneIndex} : ${runtimeErr.message}`);
    }

    return {
        htmlContent: html,
        customCss: css,
        gsapTimelineCode: js
    };
}

// Génération individuelle d'une scène par Gemini avec synchronisation stricte sur la voix
async function generateSceneCodeWithGemini({
    sceneIndex,
    totalScenes,
    scenePlan,
    theme,
    baseBg,
    isLight = false,
    format,
    width,
    height,
    accentColor,
    availableAssetsList,
    skillsDirectives,
    templateDirectives,
    researchSummary = '',
    requiredScripts = [],
    channelBrandKit = null,
    channelBrandMarkdown = '',
    montageMode = 'dynamic',
    hasVoice = true,
    hasSfx = true,
    preferredAi = null,
    providerAffinity = null,
    onProviderFailure = null,
    onProviderSuccess = null,
    videoTitle = '',
    originalPrompt = '',
    originalScript = '',
    requiresThreeD = false,
    allowLogos = false,
    repairFeedback = ''
}) {
    const isFirstScene = (sceneIndex === 1);
    const transitionType = scenePlan.transitionOut?.type || 'cut';
    const transitionTrigger = scenePlan.transitionOut?.triggerElement || 'aucun élément imposé';
    const cameraCue = scenePlan.cameraMovement || scenePlan.motion || '';

    const systemPrompt = `Tu es l'Expert Motion Designer et Réalisateur Vidéo en chef de MarvidFlow.
Code la Scène ${sceneIndex}/${totalScenes} d'une composition vidéo cinématique, percutante et fidèle aux règles du studio.

${skillsDirectives ? `${skillsDirectives}\n` : ''}
${templateDirectives ? `STYLE TEMPLATE "${templateDirectives.fileName}" À RESPECTER :\nCSS référence:\n${templateDirectives.styleSnippet.slice(0, 1200)}\n` : ''}

CONTRAINTES TECHNIQUES STRICTES :
1. FOND & CONTRASTE : Fond actif "${baseBg}" (${isLight ? 'THÈME CLAIR : texte principal #09090b, cartes blanches translucides' : 'THÈME SOMBRE : texte principal #ffffff, cartes sombres #0d1117'}), couleur d'accent "${accentColor}".
   - Contraste WCAG AA obligatoire : minimum 4.5:1 pour le texte courant, 7:1 pour les petits textes et éléments clés. Sur une image ou un fond variable, place un scrim ou un support opaque derrière le texte ; ne compte jamais sur une couleur seule.
   - Vérifie les couleurs réellement utilisées ensemble. Interdiction du gris sur gris, du logo sombre sur fond sombre ou du texte clair sur fond clair. Privilégie les paires sûres du thème actif.
2. STRUCTURE DOM : Retourne UNIQUEMENT \`<div class="scene-container" id="scene_${sceneIndex}">...</div>\`. INTERDICTION de créer \`id="cameraRig"\`, \`id="cameraBlurFilter"\` ou \`<filter id="cameraMotionBlur">\` dans la scène (ils existent déjà dans le wrapper parent).
3. ZÉRO BOUTON WEB / ÉTIQUETTE / FOOTER : Aucun \`<button>\`, aucun badge \`[ Scène X ]\` / \`.pill-badge\`, aucune date inventée.
4. ASSETS RÉELS : Le catalogue fourni n'est pas une obligation. N'intègre un asset que si son sujet correspond précisément à la scène et sert son idée. Ignore tout logo, image ou média sans lien direct ; ne réutilise jamais un asset simplement parce qu'il est disponible. Conserve les chemins exacts. Jamais de logo dessiné en SVG maison si un fichier pertinent existe, jamais d'halo flou géant ou anneau pointillé autour d'un logo.
5. DIRECTION VISUELLE : N'utilise pas une grille de cartes, un tableau de bord ou des panneaux arrondis comme composition par défaut. Chaque scène doit avoir une mise en page sur mesure pour son idée (typo cinétique, composition éditoriale, schéma, objet 3D, illustration vectorielle, plein cadre, etc.). Les cartes sont réservées aux contenus qui décrivent réellement des éléments comparables.
6. MARQUES : ${allowLogos ? 'Un logo est autorisé uniquement pour la marque explicitement demandée et le fichier exact fourni.' : 'Aucun logo, badge de marque ou logo final : le brief ne demande pas de marque.'}
7. 3D : ${requiresThreeD ? 'La scène fait partie d’une vidéo explicitement demandée en 3D. Le sujet 3D doit être l’élément visuel principal.' : 'PRODUCTION 2D UNIQUEMENT : ne crée pas de scène, objet, modèle, canvas ou effet Three.js/WebGL en 3D. Utilise le motion design 2D adapté au sujet.'}
8. CADRE — GARDE-FOU BLOQUANT : Toute information, tout sujet, logo et texte essentiel doit rester dans la zone sûre de ${format} (${width}x${height}) pendant toute l’animation. Marges minimales: 16:9 = 80 px côtés, 60 px haut, 70 px bas; 9:16 = 80 px côtés, 140 px haut, 180 px bas; 1:1 = 80 px. Marque les éléments critiques avec data-mf-safe="true". Aucun élément critique ne doit être coupé ni se chevaucher. Un débordement décoratif doit porter data-mf-bleed="true" et ne peut contenir aucun élément essentiel. Les skills de composition et caméra sont des contraintes de production obligatoires.
9. AUDIO & TIMELINE :
   - Début à ${scenePlan.timeStart}s (${isFirstScene ? 'visible dès t=0s' : `tl.set('#scene_${sceneIndex}', { display: 'flex', visibility: 'visible', opacity: 0 }, ${scenePlan.timeStart})`}).
   - Sortie à ${scenePlan.timeEnd}s avec transition "${transitionType}" (${sceneIndex < totalScenes ? `puis tl.set('#scene_${sceneIndex}', { display: 'none', visibility: 'hidden', pointerEvents: 'none' }, ${scenePlan.timeEnd})` : 'et fondu final doux'}).
   - NE JAMAIS redéclarer \`const tl =\` ou \`let tl =\` (la timeline maîtresse \`tl\` existe déjà).
   - ${hasSfx ? `Utilise \`tl.call(() => playSfx('whoosh'|'pop'|'ding'|'click', 0.16), null, <timecode>)\` avec modération.` : `PAS de playSfx() (audio sans SFX).`}

Réponds UNIQUEMENT par un objet JSON valide avec ces 3 champs :
{
  "htmlContent": "<div class='scene-container' id='scene_${sceneIndex}'>...</div>",
  "customCss": "#scene_${sceneIndex} { ... }",
  "gsapTimelineCode": "..."
}
FORMAT MACHINE : minifie les trois chaînes pour limiter la sortie ; aucun saut de ligne brut dans une chaîne JSON, échappe chaque guillemet double interne et n'ajoute ni commentaire ni texte autour de l'objet.
`;

    const userPrompt = `Génère le code de production du moment ${sceneIndex}/${totalScenes} :
- Type / Format visuel : ${scenePlan.visualFormat || scenePlan.type || 'Séquence cinématique'}
- Tranche horaire : ${scenePlan.timeStart}s à ${scenePlan.timeEnd}s (Durée : ${(scenePlan.timeEnd - scenePlan.timeStart).toFixed(1)}s)
${hasVoice && scenePlan.voiceLine ? `- Voix off correspondante : "${scenePlan.voiceLine}"` : '- Mode sans voix off (narration 100% visuelle et typographique)'}
- Texte court à l'écran (optionnel, max 3-6 mots) : "${scenePlan.headline || ''}"
- Concept & mise en scène détaillée : "${scenePlan.concept || ''}"
- Brief initial (contrainte de fidélité) : ${originalPrompt || videoTitle}
${originalScript ? `- Script fourni par l’utilisateur (ne pas paraphraser ni contredire) : "${originalScript}"` : ''}
${scenePlan.purpose ? `- Intention narrative : ${scenePlan.purpose}` : ''}
${scenePlan.visualTreatment ? `- Direction visuelle du moment : ${scenePlan.visualTreatment}` : ''}
${scenePlan.productionContext ? `- Structure globale du storyboard : ${scenePlan.productionContext}` : ''}
${scenePlan.previousSummary ? `- Moment précédent (continuité sans répéter sa composition) : ${scenePlan.previousSummary}` : ''}
${scenePlan.nextSummary ? `- Moment suivant : ${scenePlan.nextSummary}` : ''}
- Scripts du projet prévus au storyboard : ${requiredScripts.map(script => `${script.file} (${script.description}) — ${script.reason || 'rôle indiqué dans le storyboard'}`).join('; ') || 'aucun script spécialisé retenu'}
- Mode de montage : ${montageMode === 'simple' ? 'MONTAGE SIMPLE (SLIDES) — privilégie des slides épurées avec images/visuels clairs, légers mouvements caméra et animations de texte simples (sans chorégraphie complexe).' : 'MONTAGE DYNAMIQUE — motion design complexe, chorégraphies GSAP riches et transitions travaillées.'}
- Transition de sortie : ${transitionType} sur ${transitionTrigger}
- Mouvement caméra : ${cameraCue ? `intention de cette scène : ${cameraCue}.` : 'choisis selon le récit : push-in ou dézoom uniquement s’il clarifie, révèle ou souligne une information ; sinon garde le cadrage stable et anime seulement les éléments nécessaires.'} Le mouvement doit rester doux, motivé et animé sur la timeline maîtresse GSAP ; aucune obligation de mouvement pour chaque scène.
- La caméra peut cibler cameraRig par scale, x, y et transformOrigin sur l'intervalle de cette scène. Garde les textes et logos dans la zone sûre pendant tout le mouvement.
- Évite de répéter le même cadrage, la même entrée, la même transition, la même métaphore visuelle ou le même agencement en cartes que dans la scène précédente. Fais varier la grammaire visuelle selon le sujet et le style de cette vidéo ; les transitions peuvent rester sobres si une transition spectaculaire n'apporte rien.
- Format : ${format} (${width}x${height})
- Fond : ${baseBg} (${isLight ? 'Clair' : 'Sombre'}), Accent : ${accentColor}
${channelBrandKit ? `- Brand Kit Chaîne "${channelBrandKit.name}" (${channelBrandKit.platform}) : couleurs ${channelBrandKit.colorPrimary || ''}/${channelBrandKit.colorSecondary || ''}, polices ${channelBrandKit.fontPrimary || ''}/${channelBrandKit.fontSecondary || ''}` : ''}
${channelBrandMarkdown ? `- Fiche Chaîne (.md) :\n${String(channelBrandMarkdown).slice(0, 1200)}` : ''}
${researchSummary ? `- Faits vérifiés (Recherche Web) :\n${researchSummary.slice(0, 900)}` : ''}
- Assets locaux approuvés pour cette scène (facultatifs, uniquement s'ils illustrent exactement le sujet) :
${availableAssetsList.join('\n') || '- Aucun asset externe approuvé. Créer les formes et éléments visuels dans la scène.'}
${repairFeedback ? `\nCORRECTION OBLIGATOIRE APRÈS VALIDATION AUTOMATIQUE : ${repairFeedback}\nRetourne une scène corrigée sans réintroduire les ressources refusées.` : ''}

Réponds UNIQUEMENT en JSON.`;

    const rawResult = await callGeminiAPI(systemPrompt, userPrompt, 0.7, preferredAi, onProviderFailure, providerAffinity, onProviderSuccess);
    const res = normalizeScenePayload(rawResult, sceneIndex);
    if (res && res.htmlContent && res.gsapTimelineCode) {
        return sanitizeSceneCode(res, sceneIndex);
    }
    throw new Error(`Réponse IA incomplète pour la scène ${sceneIndex}`);
}

function normalizeSceneTimings(scenes, totalDuration) {
    if (!Array.isArray(scenes) || !scenes.length || !Number.isFinite(Number(totalDuration)) || Number(totalDuration) <= 0) {
        return { changed: false };
    }
    const duration = Number(totalDuration);
    const sceneSlice = duration / scenes.length;
    let previousEnd = 0;
    let invalid = false;
    scenes.forEach((scene, index) => {
        if (scene.timeStart === undefined || scene.timeStart === null) scene.timeStart = Math.round(index * sceneSlice * 10) / 10;
        if (scene.timeEnd === undefined || scene.timeEnd === null) scene.timeEnd = Math.round((index + 1) * sceneSlice * 10) / 10;
        const start = Number(scene.timeStart);
        const end = Number(scene.timeEnd);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start < previousEnd - 0.05 || end > duration + 0.1) invalid = true;
        if (Number.isFinite(end)) previousEnd = end;
    });
    if (previousEnd < duration * 0.7) invalid = true;
    if (!invalid) return { changed: false };
    scenes.forEach((scene, index) => {
        scene.timeStart = Number((index * sceneSlice).toFixed(2));
        scene.timeEnd = Number(((index + 1) * sceneSlice).toFixed(2));
    });
    return { changed: true };
}

function buildSceneScriptBundle(scenes) {
    const script = (scenes || []).map((scene, index) => `(() => {\n${scene?.gsapTimelineCode || ''}\n})(); // scène ${index + 1}`).join('\n');
    try {
        new vm.Script(script, { filename: 'marvidflow-scenes-gsap.js' });
    } catch (syntaxError) {
        throw new Error(`Assemblage GSAP invalide avant écriture de la vidéo : ${syntaxError.message}`);
    }
    return script;
}

function buildSceneRepairMap(report, sceneCount) {
    const safeReport = String(report || '');
    const foundIds = [...new Set([...safeReport.matchAll(/\bscene_(\d+)\b/gi)].map(match => Number(match[1])))]
        .filter(id => id > 0 && id <= sceneCount);
    const sceneIds = foundIds.length ? foundIds : Array.from({ length: sceneCount }, (_, index) => index + 1);
    const feedback = {};
    for (const sceneId of sceneIds) {
        const marker = `[scene_${sceneId}]`;
        const relevantLines = safeReport.split(/\r?\n/).filter(line => line.includes(marker)).join('\n');
        feedback[String(sceneId)] = `L'audit visuel a refusé cette scène. Corrige les défauts listés sans changer son intention narrative ni inventer d'éléments.\n${(relevantLines || safeReport).slice(0, 2400)}`;
    }
    return { sceneIds, feedback };
}

/**
 * MOTEUR PRINCIPAL D'EXÉCUTION DU PIPELINE (PAR ÉTAPES SÉQUENTIELLES AVEC CHECKPOINTING)
 * @param {object} payload - Données du formulaire create_video.html
 * @param {function} onProgress - Callback (stepId, phaseLabel, percent, logMsg, logType, extraData)
 */
async function runAiVideoPipeline(payload, onProgress = () => { }) {
    const startTime = Date.now();
    // Restaurer le checkpoint avant de lire le prompt, la chaîne ou les options.
    // Une reprise ne transporte souvent que targetVideo et channelId ; lire les
    // champs avant cette fusion les rendait vides dans tout le pipeline.
    let resumedCheckpoint = null;
    if (payload?.resume) {
        if (!payload.targetVideo) throw new Error('Reprise impossible : chemin vidéo manquant.');
        const resumePath = path.resolve(USER_DATA_DIR, payload.targetVideo);
        const dataRoot = path.resolve(USER_DATA_DIR);
        if (resumePath !== dataRoot && !resumePath.startsWith(dataRoot + path.sep)) {
            throw new Error('Reprise impossible : le chemin vidéo sort du dossier de données.');
        }
        resumedCheckpoint = loadCheckpoint(getCheckpointPath(resumePath));
        if (!resumedCheckpoint) throw new Error('Reprise impossible : checkpoint introuvable ou illisible. Le fichier sauvegardé n’a pas été modifié.');
        if (resumedCheckpoint.payload) payload = { ...resumedCheckpoint.payload, ...payload };

        const checkpointHasPlan = Array.isArray(resumedCheckpoint.plan?.scenes) && resumedCheckpoint.plan.scenes.length > 0 || Array.isArray(resumedCheckpoint.plan?.moments) && resumedCheckpoint.plan.moments.length > 0;
        let restoredRoadmap = null;
        if (!checkpointHasPlan && payload.roadmapContent) {
            try { restoredRoadmap = parseRoadmapMarkdown(payload.roadmapContent); } catch (_) {}
        }
        if (!payload.prompt) payload.prompt = restoredRoadmap?.prompt || resumedCheckpoint.plan?.prompt || resumedCheckpoint.plan?.title || '';
        if (!payload.prompt) {
            throw new Error('Reprise arrêtée avant modification : le checkpoint ne contient pas le prompt d’origine. Relance depuis le formulaire.');
        }
    }
    const prompt = (payload.prompt || '').trim();
    const channelId = (payload.channelId || payload.channel || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '_');
    const isChannel = Boolean(channelId);
    const format = ['16:9', '9:16', '1:1'].includes(payload.format) ? payload.format : '16:9';

    // Détection de durée demandée dans le brief (ex: "20 secondes", "30s", "15 sec")
    let promptDuration = null;
    const durMatch = prompt.match(/(\d+)\s*(?:secondes?|secs?|s)\b/i);
    if (durMatch) {
        const parsed = parseInt(durMatch[1], 10);
        if (parsed >= 4 && parsed <= 120) {
            promptDuration = parsed;
        }
    }

    // Prise en compte du script horodaté fourni par l'utilisateur
    const customScript = (payload.customScript || payload.script || '').trim();
    const hasCustomScript = Boolean(payload.hasCustomScript || customScript.length > 0);

    // Extraction et liaison stricte des assets explicitement fournis par l'utilisateur
    const userUploadedAssets = Array.isArray(payload.userUploadedAssets) ? payload.userUploadedAssets : [];

    // Détection de durée depuis le dernier timestamp du script si non précisée dans le prompt
    if (!promptDuration && hasCustomScript) {
        const tsMatches = [...customScript.matchAll(/\[?\s*(\d{1,2}):(\d{2})\s*(?:-|à|to)\s*(\d{1,2}):(\d{2})\s*\]?/gi)];
        if (tsMatches.length > 0) {
            const lastMatch = tsMatches[tsMatches.length - 1];
            const endMinutes = parseInt(lastMatch[3], 10) || 0;
            const endSeconds = parseInt(lastMatch[4], 10) || 0;
            const calculatedDuration = endMinutes * 60 + endSeconds;
            if (calculatedDuration >= 4 && calculatedDuration <= 180) {
                promptDuration = calculatedDuration;
            }
        }
    }

    // Préfixe relatif des assets selon l'emplacement du fichier généré
    const assetPrefix = isChannel ? '../../01_Assets' : '../01_Assets';

    let suffix = '';
    if (isChannel) {
        suffix = channelId.includes('_') ? '_' + channelId.split('_').pop() : '-ch';
    } else {
        const rand4 = Math.floor(1000 + Math.random() * 9000);
        suffix = `-${rand4}`;
    }

    let baseRawName = extractCleanSlug(prompt, 3);
    if (!baseRawName || baseRawName === 'video' || baseRawName.length < 3) {
        baseRawName = extractCleanSlug(payload.fileName || '', 3);
    }
    if (!baseRawName || baseRawName === 'video') baseRawName = `video_${Date.now().toString().slice(-4)}`;
    baseRawName = baseRawName.replace(/\.html$/i, '');
    let finalFileName = `${baseRawName}${suffix}.html`;

    // Détection du mode Client vs Créateur / Chaîne
    const isClient = Boolean(payload.isClient || payload.clientName);
    const clientName = payload.clientName || '';

    // Chemins cibles
    const baseProjectDir = USER_DATA_DIR;
    let videosTargetDir = isClient
        ? path.join(baseProjectDir, 'Clients', clientName)
        : (isChannel
            ? path.join(baseProjectDir, '03_Chaines', channelId)
            : path.join(baseProjectDir, '04_Videos'));
    ensureDir(videosTargetDir);
    let finalFilePath = path.join(videosTargetDir, finalFileName);
    let relVideoPath = isClient
        ? `Clients/${clientName}/${finalFileName}`
        : (isChannel
            ? `03_Chaines/${channelId}/${finalFileName}`
            : `04_Videos/${finalFileName}`);

    // Prise en charge de la reprise d'une vidéo interrompue
    if (payload.resume && payload.targetVideo) {
        relVideoPath = payload.targetVideo;
        finalFilePath = path.resolve(USER_DATA_DIR, relVideoPath);
        finalFileName = path.basename(finalFilePath);
        videosTargetDir = path.dirname(finalFilePath);
    }

    const checkpointPath = getCheckpointPath(finalFilePath);
    // Une création neuve ne doit jamais hériter d'un ancien storyboard, audio,
    // d'assets ou de scènes simplement parce que le nom du fichier est identique.
    // Seule l'action explicite « reprendre » peut charger son checkpoint.
    let checkpoint = payload.resume ? (resumedCheckpoint || loadCheckpoint(checkpointPath)) : null;
    if (!checkpoint) {
        checkpoint = {
            version: 1,
            status: 'processing',
            targetVideo: relVideoPath,
            fileName: finalFileName,
            channelId: channelId || null,
            payload: { ...payload },
            plan: null,
            voice: { done: false, path: '', duration: 0 },
            assets: { done: false, downloaded: {} },
            scenes: [],
            subtitles: { done: false, cues: [] },
            currentStep: 'step_init',
            progress: 5,
            logs: []
        };
    }
    // Une reprise conserve le moteur choisi au lancement ; elle ne reprend
    // pas accidentellement le choix d'une autre création depuis l'interface.
    const preferredAi = (payload.resume ? checkpoint.payload?.preferredAi : payload.preferredAi)
        || payload.preferredAi || 'kombo';
    checkpoint.payload = { ...checkpoint.payload, ...payload, preferredAi };
    const providerAffinity = { providerId: checkpoint.providerAffinity || null };

    // Dimensions
    let width = 1920, height = 1080;
    if (format === '9:16') { width = 1080; height = 1920; }
    else if (format === '1:1') { width = 1080; height = 1080; }

    const audioSetup = payload.audioSetup || 'none';
    const montageMode = payload.montageMode === 'simple' ? 'simple' : 'dynamic';
    const audioRequirements = resolveAudioRequirements(audioSetup, prompt, payload.voiceSource);
    const { hasVoice, hasMusic, hasSfx } = audioRequirements;
    const showSubtitles = (payload.subtitles === true) && hasVoice;

    const chosenTemplate = payload.template || payload.style;
    const isUsingTemplate = Boolean(chosenTemplate && chosenTemplate !== 'none' && chosenTemplate !== 'libre');
    const normPromptPre = normalizeText(prompt);

    const voiceEngineLabel = !hasVoice
        ? 'Désactivée par la configuration ou le prompt'
        : payload.hasUserVoice
        ? 'Fichier voix importé'
        : ((payload.voiceEngine || payload.voiceSource || 'edge').toLowerCase() === 'elevenlabs' ? 'ElevenLabs' : 'Edge TTS');

    // CONSTRUCTION DE LA MATRICE VÉRIDIQUE DES ÉTAPES SÉQUENTIELLES (100% FIDÈLE À LA CONFIG)
    let stepNum = 1;
    const pipelineSteps = [
        {
            id: 'step_init',
            title: isChannel ? `${stepNum++}. Initialisation, Recherche & Plan ("${channelId}")` : `${stepNum++}. Initialisation, Recherche Web & Règles Studio`,
            desc: `Chargement des skills/règles, recherche web et cadrage de "${finalFileName}" (${format}).`,
            status: 'pending',
            statusText: 'En attente'
        }
    ];

    if (hasVoice) {
        pipelineSteps.push({
            id: 'step_voice',
            title: `${stepNum++}. Voix Off (${voiceEngineLabel}) & Calage Timeline`,
            desc: `Préparation audio vocale (${voiceEngineLabel}) et mesure exacte via FFmpeg.`,
            status: 'pending',
            statusText: 'En attente'
        });
    }

    const assetTargetsDesc = [
        'recherche contextuelle de logos, drapeaux ou cartes',
        'assets locaux et fournis par l’utilisateur',
        ...(hasMusic ? ['musique'] : []),
        ...(hasSfx ? ['SFX'] : [])
    ].join(', ');

    pipelineSteps.push({
        id: 'step_assets',
        title: `${stepNum++}. Scan & Ressources (Assets)`,
        desc: `Vérification réelle des besoins : ${assetTargetsDesc}.`,
        status: 'pending',
        statusText: 'En attente'
    });

    pipelineSteps.push({
        id: 'step_scenes',
        title: `${stepNum++}. Conception Scène par Scène (GSAP & Visuels)`,
        desc: hasVoice
            ? `Génération séquentielle ordonnée synchronisée avec la voix off.`
            : `Génération séquentielle des scènes visuelles, animations GSAP et transitions.`,
        status: 'pending',
        statusText: 'En attente'
    });

    pipelineSteps.push({
        id: 'step_final',
        title: showSubtitles ? `${stepNum++}. Sous-titres Mot-à-Mot & Validation finale` : `${stepNum++}. Assemblage & Validation finale`,
        desc: showSubtitles
            ? `Synchronisation des sous-titres mot-à-mot et vérification finale.`
            : `Écriture du fichier HTML et contrôle de cadrage/lisibilité.`,
        status: 'pending',
        statusText: 'En attente'
    });

    const isResumeRun = Boolean(payload.resume);
    if (isResumeRun) {
        const totalScenes = Math.max(1, Array.isArray(checkpoint.plan?.scenes) ? checkpoint.plan.scenes.length : 1);
        const doneScenes = Array.isArray(checkpoint.scenes) ? checkpoint.scenes.filter(scene => scene?.done).length : 0;
        // Progression fondée sur les artefacts réellement persistés : une reprise
        // ne peut jamais hériter d'un ancien 99/100 % avant l'audit final.
        checkpoint.progress = Math.min(92, Math.max(8,
            12 + (checkpoint.voice?.done ? 12 : 0) + (checkpoint.assets?.done ? 16 : 0) + Math.round(52 * doneScenes / totalScenes)
        ));
    }
    const updateStepState = (stepId, status, statusText, detail) => {
        const s = pipelineSteps.find(item => item.id === stepId);
        if (!s) return;
        if (status) s.status = status;
        if (statusText) s.statusText = statusText;
        if (detail) s.desc = detail;
    };

    const logAndSaveStep = (stepId, phaseLabel, percent, logMsg, logType = 'info') => {
        checkpoint.status = 'processing';
        checkpoint.currentStep = stepId;
        checkpoint.phaseLabel = phaseLabel;
        checkpoint.progress = isResumeRun ? Math.min(95, Math.max(checkpoint.progress || 0, percent)) : percent;
        const curIdx = pipelineSteps.findIndex(s => s.id === stepId);
        if (curIdx !== -1) {
            for (let k = 0; k < curIdx; k++) {
                if (pipelineSteps[k].status === 'active' || pipelineSteps[k].status === 'pending') {
                    pipelineSteps[k].status = 'completed';
                    if (!pipelineSteps[k].statusText || pipelineSteps[k].statusText === 'En cours...' || pipelineSteps[k].statusText === 'En attente') {
                        pipelineSteps[k].statusText = 'Terminé';
                    }
                }
            }
            pipelineSteps[curIdx].status = 'active';
            pipelineSteps[curIdx].statusText = 'En cours...';
            if (phaseLabel) pipelineSteps[curIdx].desc = phaseLabel;
        }
        checkpoint.steps = pipelineSteps;
        checkpoint.targetVideo = relVideoPath;
        checkpoint.fileName = finalFileName;
        checkpoint.lastUpdated = Date.now();
        checkpoint.logs = checkpoint.logs || [];
        checkpoint.logs.push({
            time: new Date().toTimeString().split(' ')[0],
            text: logMsg,
            type: logType
        });
        saveCheckpoint(checkpointPath, checkpoint);
        onProgress(stepId, phaseLabel, checkpoint.progress, logMsg, logType, {
            steps: pipelineSteps,
            targetVideo: relVideoPath,
            fileName: finalFileName
        });
    };

    // =========================================================================
    // ÉTAPE 1 : INITIALISATION DU FICHIER VIDÉO HTML & DU PLAN DE SCÈNES
    // =========================================================================
    const initLogMsg = isResumeRun
        ? `Reprise du pipeline pour : ${finalFileName} (à ${checkpoint.progress || 10}%)`
        : `Création / vérification du fichier vidéo : ${finalFileName}`;
    logAndSaveStep('step_init', isResumeRun ? 'Reprise du projet en cours...' : 'Initialisation du projet vidéo...', isResumeRun ? (checkpoint.progress || 10) : 8, initLogMsg, 'info');
    logAndSaveStep('step_init', 'Configuration audio vérifiée', 9,
        `Voix off : ${hasVoice ? `activée (${voiceEngineLabel})` : 'désactivée'} ; musique : ${hasMusic ? 'activée' : 'désactivée'} ; effets sonores : ${hasSfx ? 'activés' : 'désactivés'}${audioRequirements.explicitlyNoVoice ? ' (consigne sans voix détectée dans le prompt)' : ''}${audioRequirements.asksOnlyForSfx ? ' (consigne SFX uniquement détectée)' : ''}.`,
        'info');

    if (!fs.existsSync(finalFilePath)) {
        const initialDraftHtml = `<!DOCTYPE html>
<!-- STATUT TEMPORAIRE : CRÉATION EN COURS PAR L'IA -->
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <title>${baseRawName}</title>
</head>
<body>
    <script>
        window.VIDEO_CONFIG = {
            id: "vid_${Date.now()}",
            title: "${(prompt.slice(0, 40) || baseRawName).replace(/"/g, '\\"')}",
            suffix: "${suffix}",
            status: "processing",
            processUrl: "video_processus.html?video=${encodeURIComponent(relVideoPath)}",
            createdAt: ${Date.now()},
            format: "${format}",
            duration: ${(promptDuration || 20.0).toFixed(1)}
        };
        var VIDEO_CONFIG = window.VIDEO_CONFIG;
    </script>
</body>
</html>`;
        fs.writeFileSync(finalFilePath, initialDraftHtml, 'utf8');
    }

    const skillsLoadedObj = loadSkillsDirectives(prompt, customScript, payload);
    let skillsDirectives = skillsLoadedObj.text || '';
    const projectScriptCatalog = loadProjectScriptCatalog();
    if (isClient && clientName) {
        const clientSkillsDir = path.join(ROOT_DIR, 'Clients', clientName, 'skills');
        if (fs.existsSync(clientSkillsDir)) {
            try {
                const sFiles = fs.readdirSync(clientSkillsDir).filter(f => f.endsWith('.md') || f.endsWith('.txt'));
                sFiles.forEach(sf => {
                    const c = fs.readFileSync(path.join(clientSkillsDir, sf), 'utf8');
                    skillsDirectives += `\n\n--- DIRECTIVES SPÉCIFIQUES DU CLIENT ${clientName} (${sf}) ---\n${c.slice(0, 1500)}`;
                });
            } catch (e) {}
        }
    }
    if (skillsLoadedObj.loadedSources && skillsLoadedObj.loadedSources.length > 0 && !isResumeRun) {
        logAndSaveStep('step_init', 'Chargement des règles & skills du studio...', 10, `Skills chargés : ${skillsLoadedObj.loadedSources.join(', ')}`, 'info');
    }
    let templateDirectives = isUsingTemplate ? loadTemplateDirectives(chosenTemplate) : null;

    // Recherche Web : elle précède la conception du plan interne de production.
    let researchBrief = checkpoint.researchBrief || payload.researchBrief || null;
    if (!researchBrief || !researchBrief.performed) {
        logAndSaveStep('step_init', 'Recherche web factuelle en cours...', 12, `Recherche web sur : "${prompt.slice(0, 70)}"...`, 'info');
        researchBrief = await performWebResearch(prompt, customScript);
        checkpoint.researchBrief = researchBrief;
        saveCheckpoint(checkpointPath, checkpoint);
    }
    if (researchBrief?.performed) {
        const sourceCount = Array.isArray(researchBrief.sources) ? researchBrief.sources.length : 0;
        for (const provider of (researchBrief.providerStatus || [])) {
            const level = provider.status === 'error' ? 'error' : (provider.status === 'success' ? 'success' : 'warning');
            logAndSaveStep('step_init', `Recherche · ${provider.provider}`, 13, provider.message, level);
        }
        if (researchBrief.hasResults && sourceCount > 0) {
            logAndSaveStep('step_init', 'Recherche web terminée', 14, `${sourceCount} source(s) intégrée(s) au brief : ${researchBrief.sources.join(', ')}.`, 'success');
        } else {
            logAndSaveStep('step_init', 'Recherche web sans source vérifiable', 14, 'La création continue sans source exploitable. Les scènes évitent seulement les chiffres, dates et faits précis non vérifiés.', 'warning');
        }
    }

    // Si la vidéo a une voix off fournie par l'utilisateur et qu'aucun plan n'est encore créé,
    // on indexe et on transcrit d'abord la voix (avec ses silences) pour guider le plan visuel.
    if (hasVoice && payload.hasUserVoice && payload.voiceover && !checkpoint.voiceTranscript) {
        const preVoiceRel = isClient
            ? `Clients/${clientName}/voix_off/${payload.voiceover}`
            : (isChannel ? `${assetPrefix}/Voix_Off/${channelId}/${payload.voiceover}` : `${assetPrefix}/Voix_Off/${payload.voiceover}`);
        const preVoiceAbs = path.resolve(USER_DATA_DIR, preVoiceRel.replace(/^\.\.\//, ''));
        if (fs.existsSync(preVoiceAbs)) {
            logAndSaveStep('step_init', 'Transcription Whisper de la voix off fournie...', 14,
                'Analyse de la voix off et détection des espaces vides / silences avant de planifier les scènes.', 'info');
            const transcript = await transcribeVoiceWithPauses(preVoiceAbs);
            if (transcript && transcript.segments?.length) {
                checkpoint.voiceTranscript = transcript;
                payload.voiceTranscript = transcript;
                saveCheckpoint(checkpointPath, checkpoint);
                logAndSaveStep('step_init', 'Voix transcrite avec silences préservés', 14,
                    `${transcript.segments.length} segment(s) et ${transcript.pauses.length} espace(s) vide(s) détecté(s).`, 'success');
            }
        }
    }

    let plan = checkpoint.plan;

    // Plan de production interne : créé ici, dans le processus, à partir du brief,
    // des réglages utilisateur, de la recherche et des skills routés.
    if (!plan) {
        let roadmapContent = payload.roadmapContent;
        if (!roadmapContent || typeof roadmapContent !== 'string' || roadmapContent.length < 50) {
            logAndSaveStep('step_init', 'Analyse du brief et préparation du plan de production...', 15,
                'Lecture du prompt, du script, des réglages visuels et audio, puis sélection des skills et scripts adaptés.', 'info');
            const { generateRoadmap } = require('./roadmap_generator.cjs');
            const roadmapResult = await generateRoadmap({
                ...payload,
                preferredAi,
                providerAffinity,
                onProviderFailure: ({ provider, model, error }) => logAndSaveStep(
                    'step_init',
                    `Plan · ${provider}${model ? ` (${model})` : ''} en échec — bascule`,
                    16,
                    `${provider} n’a pas répondu pour le plan : ${error}. Le Kombo essaie le moteur suivant.`,
                    'warning'
                ),
                onProviderSuccess: ({ provider, model }) => {
                    checkpoint.providerAffinity = providerAffinity.providerId;
                    logAndSaveStep('step_init', `Plan · ${provider} actif`, 17,
                        `Réponse plan reçue de ${provider}${model ? ` (${model})` : ''}.`, 'info');
                },
                researchBrief,
                internalOnly: true
            });
            if (!roadmapResult?.success || typeof roadmapResult.content !== 'string') {
                throw new Error('Le directeur IA n’a pas pu préparer un plan de production exploitable.');
            }
            roadmapContent = roadmapResult.content;
            payload.loadedSkills = roadmapResult.skillsLoaded || [];
            payload.storyboardEngine = roadmapResult.engineUsed || '';
            payload.roadmapContent = roadmapContent;
            checkpoint.payload = { ...checkpoint.payload, ...payload };
            checkpoint.researchBrief = roadmapResult.researchBrief || researchBrief;
            saveCheckpoint(checkpointPath, checkpoint);
            logAndSaveStep('step_init', 'Plan de production préparé par l’IA', 18,
                `Direction générée par ${roadmapResult.engineUsed || 'le moteur IA'} : ${roadmapResult.discoveredAssetsCount || 0} asset(s) local(aux) pertinent(s) vérifié(s).`, 'success');
        }

        if (roadmapContent) {
            let parsedRoadmap;
            try {
                parsedRoadmap = parseRoadmapMarkdown(roadmapContent);
            } catch (rmErr) {
                throw new Error(`Le plan de production est illisible : ${rmErr.message}`);
            }
            if (!parsedRoadmap || !Array.isArray(parsedRoadmap.scenes) || parsedRoadmap.scenes.length === 0) {
                throw new Error('Le plan de production IA ne contient aucun moment exploitable. Aucune scène générique ne sera inventée à sa place.');
            }
            const knownScripts = new Set(projectScriptCatalog.map(script => script.file));
            parsedRoadmap.requiredScripts = (parsedRoadmap.requiredScripts || []).filter(script => knownScripts.has(script.file));
            plan = parsedRoadmap;
            checkpoint.plan = plan;
            saveCheckpoint(checkpointPath, checkpoint);
            logAndSaveStep('step_init', 'Plan de production enregistré', 19, `Plan prêt : "${plan.title}" (${plan.scenes.length} moments directeurs).`, 'success');
        }
    } else if (plan && plan.scenes && plan.scenes.length > 0) {
        logAndSaveStep('step_init', 'Plan restauré depuis le point de contrôle', 18, `[Reprise] Plan réutilisé : "${plan.title}" (${plan.scenes.length} scènes)`, 'success');
    }

    if (!plan || !Array.isArray(plan.scenes) || plan.scenes.length === 0) {
        throw new Error(isResumeRun
            ? 'La reprise est impossible : le checkpoint ne contient pas de plan de production. Le directeur IA doit régénérer le plan depuis le formulaire.'
            : 'Le directeur IA n’a pas fourni de plan de production valide. La création est interrompue sans inventer de scènes de remplacement.');
    }
    if (!userRequestsThreeD(prompt, customScript, payload.style, payload.template)) {
        const roadmapDirection = [plan.concept, plan.visualDirection?.styleName, plan.visualDirection?.style_name,
            ...(plan.moments || []).flatMap(moment => [moment.label, moment.purpose, moment.content, moment.visualTreatment]),
            ...(plan.scenes || []).flatMap(scene => [scene.visualFormat, scene.concept, scene.visualTreatment, scene.purpose]),
            ...(plan.requiredSkills || []).map(skill => typeof skill === 'string' ? skill : skill.name),
            ...(plan.requiredScripts || []).map(script => typeof script === 'string' ? script : script.file)
        ];
        if (userRequestsThreeD(...roadmapDirection)) {
            throw new Error('Le plan de production propose de la 3D alors que le prompt et le style ne la demandent pas. Aucun moteur 3D ne sera lancé.');
        }
    }
    if (Array.isArray(plan.requiredSkills) && plan.requiredSkills.length) {
        const routed = loadRequestedSkillDirectives(plan.requiredSkills, { compact: true, maxPerSkill: 2000, maxTotalChars: 9000 });
        if (routed.names.length) {
            skillsDirectives += `\n\n=== SKILLS RETENUS POUR LE PLAN DE PRODUCTION (CONDENSÉS) ===\n${routed.text}`;
            logAndSaveStep('step_init', 'Application des skills retenus pour cette vidéo', 19, `Directives ciblées chargées (${routed.text.length} caractères) : ${routed.names.join(', ')}`, 'info');
        }
    }
    const scriptDescriptions = new Map(projectScriptCatalog.map(script => [script.file, script.description]));
    plan.requiredScripts = (plan.requiredScripts || [])
        .filter(script => scriptDescriptions.has(script.file))
        .map(script => ({ ...script, description: scriptDescriptions.get(script.file) }));
    const productionContext = `Organisation: ${plan.videoStructure?.type || 'progression selon le brief'}; raison: ${plan.videoStructure?.reason || plan.concept || ''}; gestion du script: ${plan.videoStructure?.script_handling || ''}`;
    plan.scenes = plan.scenes.map((scene, index, all) => ({
        ...scene,
        purpose: plan.moments?.[index]?.purpose || scene.purpose || '',
        visualTreatment: plan.moments?.[index]?.visualTreatment || scene.visualTreatment || '',
        productionContext,
        previousSummary: plan.moments?.[index - 1] ? `${plan.moments[index - 1].label}: ${plan.moments[index - 1].purpose}. ${plan.moments[index - 1].visualTreatment}` : '',
        nextSummary: plan.moments?.[index + 1] ? `${plan.moments[index + 1].label}: ${plan.moments[index + 1].purpose}. ${plan.moments[index + 1].visualTreatment}` : ''
    }));

    // =========================================================================
    // ÉTAPE 2 : GESTION DE LA VOIX OFF & CALAGE TIMELINE
    // =========================================================================
    if (hasVoice) {
        plan.narration = String(plan.narration || plan.scenes.map(scene => scene.voiceLine || '').filter(Boolean).join(' ')).trim();
        if (!plan.narration) {
            throw new Error('La voix off est activée, mais le storyboard ne contient aucune narration. La génération est arrêtée.');
        }
    }
    let generatedVoiceRelPath = '';
    let voiceDurationSeconds = plan.targetDuration || 18.0;

    if (hasVoice) {
        if (checkpoint.voice && checkpoint.voice.done && checkpoint.voice.path && fs.existsSync(path.resolve(USER_DATA_DIR, checkpoint.voice.path.replace(/^\.\.\//, '')))) {
            generatedVoiceRelPath = checkpoint.voice.path;
            voiceDurationSeconds = checkpoint.voice.duration || 18.0;
            logAndSaveStep('step_voice', 'Voix off déjà existante (Reprise)', 38, `[Reprise] Voix off réutilisée : ${generatedVoiceRelPath} (${voiceDurationSeconds.toFixed(1)}s)`, 'success');
        } else if (payload.hasUserVoice && payload.voiceover) {
            logAndSaveStep('step_voice', 'Indexation de la voix off fournie...', 28, `Utilisation du fichier audio fourni : ${payload.voiceover}`, 'info');
            generatedVoiceRelPath = isClient
                ? `Clients/${clientName}/voix_off/${payload.voiceover}`
                : (isChannel
                    ? `${assetPrefix}/Voix_Off/${channelId}/${payload.voiceover}`
                    : `${assetPrefix}/Voix_Off/${payload.voiceover}`);

            const fullVoicePath = path.resolve(USER_DATA_DIR, generatedVoiceRelPath.replace(/^\.\.\//, ''));
            if (!fs.existsSync(fullVoicePath)) throw new Error(`Fichier de voix off introuvable : ${payload.voiceover}`);
            const exactDur = await getAudioDuration(fullVoicePath);
            if (exactDur) voiceDurationSeconds = exactDur;
            checkpoint.voice = { done: true, path: generatedVoiceRelPath, duration: voiceDurationSeconds };
            saveCheckpoint(checkpointPath, checkpoint);
            logAndSaveStep('step_voice', 'Voix off fournie indexée et mesurée !', 38, `Durée mesurée : ${voiceDurationSeconds.toFixed(1)}s`, 'success');
        } else {
            const engineToUse = (payload.voiceEngine || payload.voiceSource || 'edge').toLowerCase() === 'elevenlabs' ? 'elevenlabs' : 'edge';
            logAndSaveStep('step_voice', `Synthèse vocale IA (${engineToUse.toUpperCase()})...`, 28, `07_Scripts/generate_voice.cjs : génération de la narration vocale via ${engineToUse}...`, 'info');
            try {
                const voiceDir = isChannel ? path.join(USER_DATA_DIR, '01_Assets', 'Voix_Off', channelId) : path.join(USER_DATA_DIR, '01_Assets', 'Voix_Off');
                ensureDir(voiceDir);
                const voiceFile = `narration_${baseRawName}${suffix}.mp3`;
                const fullVoicePath = path.join(voiceDir, voiceFile);

                const { generateVoice } = require('./generate_voice.cjs');
                const ttsRes = await generateVoice({
                    text: plan.narration,
                    engine: engineToUse,
                    voice: payload.voiceId,
                    out: fullVoicePath
                });

                if (ttsRes && fs.existsSync(fullVoicePath)) {
                    generatedVoiceRelPath = isChannel
                        ? `${assetPrefix}/Voix_Off/${channelId}/${voiceFile}`
                        : `${assetPrefix}/Voix_Off/${voiceFile}`;

                    const exactDur = await getAudioDuration(fullVoicePath);
                    if (exactDur && exactDur > 2.0) {
                        voiceDurationSeconds = exactDur;
                    } else {
                        const wordsCount = (plan.narration || '').split(/\s+/).length;
                        voiceDurationSeconds = Math.max(8.0, Math.round((wordsCount / 2.5) * 10) / 10);
                    }
                    checkpoint.voice = { done: true, path: generatedVoiceRelPath, duration: voiceDurationSeconds };
                    if (!checkpoint.voiceTranscript) {
                        const ttsTranscript = await transcribeVoiceWithPauses(fullVoicePath);
                        if (ttsTranscript && ttsTranscript.segments?.length) {
                            checkpoint.voiceTranscript = ttsTranscript;
                            logAndSaveStep('step_voice', 'Transcription Whisper & silences analysés', 39,
                                `${ttsTranscript.segments.length} segment(s) et ${ttsTranscript.pauses.length} pause(s) détecté(s) avant génération des scènes.`, 'info');
                        }
                    }
                    saveCheckpoint(checkpointPath, checkpoint);
                    logAndSaveStep('step_voice', 'Voix off générée et mesurée avec succès !', 38, `Voix générée : ${voiceFile} (${voiceDurationSeconds.toFixed(1)}s)`, 'success');
                } else {
                    throw new Error('Le moteur vocal n’a pas créé le fichier audio attendu.');
                }
            } catch (voiceErr) {
                console.warn("[Voice TTS Warning] :", voiceErr.message);
                throw new Error(`Échec de la génération de la voix off : ${voiceErr.message}. La vidéo est interrompue.`);
            }
        }
    }

    if (hasVoice && !generatedVoiceRelPath) {
        throw new Error('La voix off était requise, mais aucun fichier audio valide n’a été produit. La vidéo est interrompue.');
    }

    // Durée totale calibrée
    let totalVideoDuration = hasVoice
        ? Math.max(8.0, Math.ceil(voiceDurationSeconds + 1.0))
        : (promptDuration || plan.targetDuration || 20.0);

    checkpoint.totalVideoDuration = totalVideoDuration;
    saveCheckpoint(checkpointPath, checkpoint);

    // Musique d'ambiance sur-mesure (réflexion thématique + téléchargement varié via fetch_music.cjs / Openverse, jamais la même boucle figée)
    let musicRelPath = '';
    if (hasMusic) {
        if (payload.music) {
            musicRelPath = isChannel ? `${assetPrefix}/Musiques/${channelId}/${payload.music}` : `${assetPrefix}/Musiques/${payload.music}`;
        } else {
            try {
                const { fetchMusic } = require('./fetch_music.cjs');
                const musicHistoryPath = path.join(require('os').tmpdir(), 'marvidflow_last_music.txt');
                const lastMusic = fs.existsSync(musicHistoryPath) ? fs.readFileSync(musicHistoryPath, 'utf8').trim() : '';
                const moodHint = (plan && (plan.musicQuery || plan.musicMood)) || (prompt || 'documentary inspiring');
                const fetchedMusic = await fetchMusic({
                    query: plan?.musicQuery || moodHint,
                    mood: plan?.musicMood || 'documentary',
                    openverse: Boolean(plan?.musicQuery),
                    exclude: lastMusic ? [lastMusic] : []
                });
                if (fetchedMusic && fetchedMusic.relPath) {
                    const fileName = path.basename(fetchedMusic.relPath);
                    musicRelPath = `${assetPrefix}/Musiques/${fileName}`;
                    try { fs.writeFileSync(musicHistoryPath, fileName, 'utf8'); } catch (_) {}
                }
            } catch (musicErr) {
                throw new Error(`La musique demandée n’a pas pu être préparée : ${musicErr.message}. La vidéo est interrompue.`);
            }
            if (!musicRelPath) {
                throw new Error('La musique a été demandée, mais aucune piste valide n’a été trouvée. La vidéo est interrompue.');
            }
        }
        const selectedMusicPath = path.resolve(USER_DATA_DIR, musicRelPath.replace(/^\.\.\//, ''));
        if (!fs.existsSync(selectedMusicPath)) {
            throw new Error(`La piste musicale sélectionnée est introuvable : ${path.basename(selectedMusicPath)}. La vidéo est interrompue.`);
        }
    }

    // =========================================================================
    // ÉTAPE 3 : GESTION DES ASSETS & TÉLÉCHARGEMENTS
    // =========================================================================
    let downloadedLogoPath = '';
    let downloadedFlagPath = '';
    let downloadedMapPath = '';
    let downloadedWebCapturePath = '';
    const downloadedFootballLogos = [];

    if (checkpoint.assets && checkpoint.assets.done) {
        downloadedLogoPath = checkpoint.assets.downloaded?.logo || '';
        downloadedFlagPath = checkpoint.assets.downloaded?.flag || '';
        downloadedMapPath = checkpoint.assets.downloaded?.map || '';
        downloadedWebCapturePath = checkpoint.assets.downloaded?.web || '';
        const cachedAssetNames = [
            downloadedLogoPath && path.basename(downloadedLogoPath),
            downloadedFlagPath && path.basename(downloadedFlagPath),
            downloadedMapPath && path.basename(downloadedMapPath),
            downloadedWebCapturePath && path.basename(downloadedWebCapturePath)
        ].filter(Boolean);
        logAndSaveStep('step_assets', 'Étape assets déjà validée — reprise du cache', 50,
            `Aucun nouveau téléchargement : checkpoint déjà validé. Ressources réutilisées : ${cachedAssetNames.join(', ') || 'aucun asset externe requis'}.`, 'info');
    } else {
        logAndSaveStep('step_assets', 'Analyse des ressources nécessaires', 42,
            `Contrôle des besoins du plan, des fichiers fournis et des ressources déjà présentes avant tout téléchargement.`, 'info');

        // Capture Web
        let detectedUrl = null;
        let detectedDomain = null;
        const urlMatch = prompt.match(/https?:\/\/[^\s\)\],;]+/i);
        if (urlMatch) {
            detectedUrl = urlMatch[0];
            try { detectedDomain = new URL(detectedUrl).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { }
        } else {
            const domainMatch = prompt.match(/\b([a-zA-Z0-9-]+\.(?:com|io|fr|org|net|co|ai|dev|app|tech|me))\b/i);
            if (domainMatch) {
                detectedDomain = domainMatch[1].toLowerCase();
                detectedUrl = `https://${detectedDomain}`;
            }
        }

        if (detectedUrl) {
            try {
                const webSlug = extractCleanSlug(detectedDomain || 'website', 2);
                const webImgName = `web_${webSlug}${suffix}.png`;
                const webImgDir = isChannel ? path.join(ROOT_DIR, '01_Assets', 'Images', channelId) : path.join(ROOT_DIR, '01_Assets', 'Images');
                ensureDir(webImgDir);
                const webImgFull = path.join(webImgDir, webImgName);
                const webCaptureWasCached = fs.existsSync(webImgFull);
                if (!webCaptureWasCached) {
                    const recordScript = path.join(ROOT_DIR, '07_Scripts', 'record_web.cjs').replace(/\\/g, '/');
                    const safeWebImgFull = webImgFull.replace(/\\/g, '/');
                    await execAsync(`node "${recordScript}" --url "${detectedUrl}" --mode image --out "${safeWebImgFull}"`, 35000);
                }
                if (fs.existsSync(webImgFull)) {
                    downloadedWebCapturePath = isChannel ? `${assetPrefix}/Images/${channelId}/${webImgName}` : `${assetPrefix}/Images/${webImgName}`;
                    logAndSaveStep('step_assets', 'Capture HD du site web prête !', 44,
                        `${webCaptureWasCached ? 'Capture locale réutilisée' : 'Nouvelle capture effectuée'} : ${downloadedWebCapturePath}`, 'success');
                }
            } catch (webErr) {
                console.warn("Erreur record_web :", webErr.message);
            }
        }

        // =========================================================================
        // LOGOS DE MARQUES & PRODUITS : Moteur multi-marques (prompt + narration + script)
        // =========================================================================
        const downloadedBrandLogos = [];
        // Seuls les noms/domaines écrits par l'utilisateur autorisent une
        // recherche de marque. Un storyboard IA ne peut pas introduire sa marque.
        let brandDomain = detectedDomain;
        const brandAliases = {
            'chatgpt': 'chatgpt.com',
            'openai': 'openai.com',
            'claude': 'anthropic.com',
            'anthropic': 'anthropic.com',
            'ebay': 'ebay.com',
            'paypal': 'paypal.com',
            'spacex': 'spacex.com',
            'tesla': 'tesla.com',
            'nasa': 'nasa.gov',
            'twitter': 'twitter.com',
            'apple': 'apple.com',
            'google': 'google.com',
            'microsoft': 'microsoft.com',
            'amazon': 'amazon.com',
            'meta': 'meta.com',
            'netflix': 'netflix.com',
            'nvidia': 'nvidia.com',
            'stripe': 'stripe.com'
        };

        const localLogosDir = path.join(USER_DATA_DIR, '01_Assets', 'Logos');
        const fullNarrativeText = normalizeText(`${prompt} ${customScript || ''}`);
        const promptWords = [...new Set(fullNarrativeText.split(/[^a-z0-9_-]+/).filter(w => w.length >= 3))];

        // Scanner uniquement les marques explicitement mentionnées par l'utilisateur.
        const brandTargets = new Set();
        if (brandDomain) brandTargets.add(brandDomain);
        promptWords.forEach(w => { if (brandAliases[w]) brandTargets.add(brandAliases[w]); });
        if (/\b(?:logo|marque|twitter|reseau social)\b.{0,24}\bx\b|\bx\b.{0,24}\b(?:logo|marque|twitter)\b/i.test(fullNarrativeText)) {
            brandTargets.add('x.com');
        }

        const existingFiles = fs.existsSync(localLogosDir) ? fs.readdirSync(localLogosDir) : [];
        for (const targetDom of brandTargets) {
            const cSlug = targetDom.replace(/\.(?:com|net|org|io|gov|fr|co|ai|dev|app|so)$/i, '').toLowerCase().replace(/[\s_]/g, '-');
            let matchedRel = '';
            let logoOrigin = '';

            // 1. Scan local
            const localMatch = existingFiles.find(f => {
                const base = f.toLowerCase().replace(/\.[^.]+$/, '');
                return base === cSlug || base === `${cSlug}_wordmark` || base === `${cSlug}_symbol` || base === `${cSlug}_logo` || base.startsWith(cSlug + '_') || f.toLowerCase().startsWith(targetDom.replace(/\./g, '_'));
            });
            if (localMatch) {
                matchedRel = `${assetPrefix}/Logos/${localMatch}`;
                logoOrigin = 'asset déjà présent dans la bibliothèque locale';
            } else {
                logoOrigin = 'téléchargeur spécialisé ou cache du téléchargeur';
                // 2. Téléchargement Iconify logos -> simple-icons -> brandfetch.cjs
                const targetSvgPath = path.join(USER_DATA_DIR, '01_Assets', 'Logos', `${cSlug}.svg`);
                try {
                    let ok = await downloadIconifySvg(cSlug, targetSvgPath);
                    if (!ok) ok = await downloadIconifySimpleIcon(cSlug, targetSvgPath);
                    if (ok && fs.existsSync(targetSvgPath)) {
                        matchedRel = `${assetPrefix}/Logos/${cSlug}.svg`;
                    }
                } catch (e) { }

                if (!matchedRel) {
                    try {
                        const brandScript = path.join(ROOT_DIR, '07_Scripts', 'brandfetch.cjs').replace(/\\/g, '/');
                        await execAsync(`node "${brandScript}" ${targetDom}`, 15000);
                        const cleanDom = targetDom.replace(/\./g, '_');
                        const candidates = [
                            path.join(USER_DATA_DIR, '01_Assets', 'Logos', `${cSlug}.svg`),
                            path.join(USER_DATA_DIR, '01_Assets', 'Logos', `${cSlug}_symbol.svg`),
                            path.join(USER_DATA_DIR, '01_Assets', 'Logos', `${cleanDom}_favicon.png`),
                            path.join(USER_DATA_DIR, '01_Assets', 'Logos', `${cSlug}_favicon.png`)
                        ];
                        for (const cand of candidates) {
                            if (fs.existsSync(cand)) {
                                matchedRel = `${assetPrefix}/Logos/${path.basename(cand)}`;
                                break;
                            }
                        }
                    } catch (e) { }
                }
            }

            if (matchedRel) {
                if (!downloadedLogoPath) downloadedLogoPath = matchedRel;
                if (!downloadedBrandLogos.some(b => b.path === matchedRel)) {
                    downloadedBrandLogos.push({ name: cSlug, path: matchedRel });
                }
                logAndSaveStep('step_assets', `Logo officiel "${cSlug}" prêt !`, 47,
                    `Origine : ${logoOrigin}. Fichier : ${matchedRel}`, 'success');
            }
        }

        // Blasons de football : les clubs détectés sont téléchargés et leur réussite est vérifiée.
        const clubMap = [
                { keys: ['real madrid', 'real', 'clasico', 'classico'], query: 'Real Madrid' },
                { keys: ['barcelona', 'barca', 'barcelone', 'clasico', 'classico'], query: 'Barcelona' },
                { keys: ['manchester city', 'man city'], query: 'Manchester City' },
                { keys: ['manchester united', 'man united'], query: 'Manchester United' },
                { keys: ['bayern munich', 'bayern'], query: 'Bayern Munich' },
                { keys: ['psg', 'paris saint germain'], query: 'PSG' },
                { keys: ['arsenal'], query: 'Arsenal' },
                { keys: ['liverpool'], query: 'Liverpool' },
                { keys: ['chelsea'], query: 'Chelsea' },
                { keys: ['juventus'], query: 'Juventus' },
                { keys: ['dortmund'], query: 'Dortmund' },
                { keys: ['inter'], query: 'Inter' },
                { keys: ['ac milan', 'milan'], query: 'AC Milan' },
                { keys: ['atletico'], query: 'Atletico Madrid' }
        ];
        const fullPromptAndScript = normalizeText(`${prompt} ${customScript}`);
        const requestedClubs = clubMap.filter(club => club.keys.some(k => new RegExp(`\\b${k}\\b`, 'i').test(fullPromptAndScript)));
        if (requestedClubs.length > 0) {
            const { fetchFootballLogo } = require('./fetch_football_logo.cjs');
            const footballLogoDir = path.join(USER_DATA_DIR, '01_Assets', 'Logos', 'Football');
            for (const club of requestedClubs) {
                logAndSaveStep('step_assets', `Recherche du blason : ${club.query}`, 44, `Source locale football-logos puis téléchargement vérifié si nécessaire.`, 'info');
                try {
                    const fbRes = await fetchFootballLogo(club.query, { outputDir: footballLogoDir });
                    const fileExists = Boolean(fbRes?.localPath && fs.existsSync(fbRes.localPath));
                    const fileSize = fileExists ? fs.statSync(fbRes.localPath).size : 0;
                    if (!fileExists || fileSize < 1000) {
                        throw new Error('Le fichier du blason est absent ou trop petit pour être valide.');
                    }
                    const clubSlug = path.basename(fbRes.localPath);
                    const relPath = `${assetPrefix}/Logos/Football/${clubSlug}`;
                    if (!downloadedFootballLogos.some(f => f.path === relPath)) {
                        downloadedFootballLogos.push({ name: club.query, path: relPath, size: fileSize, fromCache: Boolean(fbRes.fromCache) });
                    }
                    logAndSaveStep('step_assets', `Blason prêt : ${club.query}`, 47, `${fbRes.fromCache ? 'Cache local' : 'Téléchargement confirmé'} ; ${fileSize} octets ; ${relPath}`, 'success');
                } catch (assetErr) {
                    logAndSaveStep('step_assets', `Échec du blason : ${club.query}`, 47, `Le blason demandé n’a pas été obtenu : ${assetErr.message}`, 'error');
                    throw new Error(`Asset obligatoire indisponible (${club.query}) : ${assetErr.message}. La vidéo est interrompue au lieu d’inventer un blason.`);
                }
            }
        } else {
            logAndSaveStep('step_assets', 'Aucun blason de club identifié', 44, 'Aucun club reconnu dans le prompt ou le plan de production ; aucun téléchargement de logo sportif lancé.', 'info');
        }

        // Drapeaux
        let flagTarget = null;
        if (/\b(?:drapeau|flag|embleme national|symbole national)\b/i.test(normPromptPre)) {
            const flagKeywords = ['france', 'japon', 'japan', 'usa', 'états-unis', 'suisse', 'switzerland', 'allemagne', 'germany', 'brésil', 'italie', 'espagne', 'canada', 'maroc', 'sénégal'];
            for (const fk of flagKeywords) {
                if (new RegExp(`\\b${fk}\\b`, 'i').test(normPromptPre)) { flagTarget = fk; break; }
            }
        }
        if (flagTarget) {
            try {
                const flagRes = await fetchFlag(flagTarget);
                if (flagRes && (flagRes.svgPath || flagRes.pngPath)) {
                    downloadedFlagPath = `${assetPrefix}/Flags/${path.basename(flagRes.svgPath || flagRes.pngPath)}`;
                    logAndSaveStep('step_assets', 'Drapeau officiel prêt !', 48, `Drapeau : ${downloadedFlagPath}`, 'success');
                }
            } catch (e) { }
        }

        // Cartes
        let mapQuery = null;
        let mapStyle = 'dark';
        if (!mapQuery && /\b(?:carte|map|satellite|geographie|plan de ville|cartographie)\b/i.test(normPromptPre)) {
            mapQuery = flagTarget || prompt.split(/[,:.]/)[0];
        }
        if (mapQuery) {
            try {
                const mapOut = path.join(ROOT_DIR, '01_Assets', 'Maps', `map_${sanitizeFilename(mapQuery)}${suffix}.png`);
                ensureDir(path.dirname(mapOut));
                const mapWasCached = fs.existsSync(mapOut);
                if (!mapWasCached) {
                    const safeMapScript = path.join(ROOT_DIR, '07_Scripts', 'fetch_map.cjs').replace(/\\/g, '/');
                    const safeMapOut = mapOut.replace(/\\/g, '/');
                    await execAsync(`node "${safeMapScript}" --query "${mapQuery}" --style "${mapStyle}" --out "${safeMapOut}"`, 25000);
                }
                if (fs.existsSync(mapOut)) {
                    downloadedMapPath = `${assetPrefix}/Maps/${path.basename(mapOut)}`;
                    logAndSaveStep('step_assets', 'Carte géographique prête !', 50,
                        `${mapWasCached ? 'Carte locale réutilisée' : 'Nouvelle carte générée'} : ${downloadedMapPath}`, 'success');
                }
            } catch (e) { }
        }

        const preparedAssetCount = downloadedBrandLogos.length + downloadedFootballLogos.length +
            Number(Boolean(downloadedLogoPath && downloadedBrandLogos.length === 0)) +
            Number(Boolean(downloadedFlagPath)) + Number(Boolean(downloadedMapPath)) + Number(Boolean(downloadedWebCapturePath));
        const totalUsableAssets = preparedAssetCount + userUploadedAssets.length;
        logAndSaveStep('step_assets',
            totalUsableAssets > 0 ? `${totalUsableAssets} ressource(s) prête(s)` : 'Aucune ressource externe requise',
            50,
            totalUsableAssets > 0
                ? `${preparedAssetCount} asset(s) externe(s) téléchargé(s)/réutilisé(s) ; ${userUploadedAssets.length} asset(s) fourni(s) par l’utilisateur.`
                : `Aucun téléchargement externe requis pour ce sujet (0 fichier téléchargé).`,
            'info');
        updateStepState(
            'step_assets',
            totalUsableAssets > 0 ? 'completed' : 'skipped',
            totalUsableAssets > 0 ? `${totalUsableAssets} prêt(s)` : 'Aucun requis',
            totalUsableAssets > 0
                ? `${preparedAssetCount} téléchargé(s)/réutilisé(s), ${userUploadedAssets.length} fourni(s).`
                : 'Aucun téléchargement externe requis pour cette vidéo.'
        );
        checkpoint.assets = {
            done: true,
            downloaded: {
                logo: downloadedLogoPath,
                brandLogos: downloadedBrandLogos,
                flag: downloadedFlagPath,
                map: downloadedMapPath,
                web: downloadedWebCapturePath,
                footballLogos: downloadedFootballLogos
            }
        };
        saveCheckpoint(checkpointPath, checkpoint);
    }

    // Liste des assets formatée pour les prompts des scènes (téléchargements + scan 01_Assets/ + uploads)
    const availableAssetsList = [];
    const savedFootballLogos = checkpoint.assets?.downloaded?.footballLogos || downloadedFootballLogos;
    if (downloadedWebCapturePath) availableAssetsList.push(`- Capture HD du site : "${downloadedWebCapturePath}"`);
    const mergedBrands = checkpoint.assets?.downloaded?.brandLogos || downloadedBrandLogos;
    if (mergedBrands.length > 0) {
        mergedBrands.forEach(b => availableAssetsList.push(`- Candidat logo vérifié "${b.name}" : "${b.path}" (facultatif ; uniquement si cette marque est le sujet précis de cette scène).`));
    } else if (downloadedLogoPath) {
        availableAssetsList.push(`- Logo officiel de marque disponible : "${downloadedLogoPath}"`);
    }
    if (downloadedFlagPath) availableAssetsList.push(`- Drapeau national : "${downloadedFlagPath}"`);
    if (downloadedMapPath) availableAssetsList.push(`- Carte géographique : "${downloadedMapPath}"`);
    savedFootballLogos.forEach(fb => availableAssetsList.push(`- Candidat blason "${fb.name}" : "${fb.path}" (facultatif ; uniquement si ce club est le sujet précis de cette scène).`));

    // Scan intelligent des assets déjà présents dans 01_Assets/ (joueurs, icônes curseurs, 3D, vidéos, images)
    const localScan = scanRelevantLocalAssets(prompt, customScript, payload, assetPrefix);
    const localAssetNames = localScan.matchedAssets.map(asset => asset.name);
    logAndSaveStep('step_assets', localAssetNames.length ? 'Assets locaux pertinents repérés' : 'Aucun asset local pertinent à ajouter', 50,
        localAssetNames.length
            ? `${localAssetNames.length} asset(s) local(aux) retenu(s) après scan : ${localAssetNames.slice(0, 8).join(', ')}.`
            : 'Le scan du dossier 01_Assets n’a trouvé aucun fichier lié au sujet. La composition utilisera des visuels originaux ou des ressources externes si elles sont nécessaires.',
        localAssetNames.length ? 'success' : 'info');
    localScan.formattedLines.forEach(line => {
        if (!availableAssetsList.some(existing => existing.includes(line.split('" : "')[1] || line))) {
            availableAssetsList.push(line);
        }
    });

    // Les B-rolls explicitement retenus au storyboard sont recherchés dans le
    // stock Coverr du projet, puis réellement téléchargés et vérifiés. Une
    // demande 3D reste entièrement modélisée dans Three.js et n'est pas
    // remplacée par une vidéo 2D de stock.
    const plannedBrolls = Array.isArray(plan.brolls) ? plan.brolls : [];
    if (plannedBrolls.length && !/\b3d\b|three\s*\.?js/i.test(prompt)) {
        for (const [brollIndex, broll] of plannedBrolls.entries()) {
            const query = String(broll.query || broll.searchQuery || '').trim();
            if (!query) continue;
            const queryWords = normalizeText(query).split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !['cinematic', 'footage', 'video', 'stock'].includes(w));
            const videoBrief = normalizeText(`${prompt} ${customScript} ${(plan.scenes || []).map(scene => `${scene.concept || ''} ${scene.headline || ''}`).join(' ')}`);
            const queryAliases = { crowd: ['foule', 'passants'], pedestrians: ['foule', 'passants'], walking: ['marche', 'marcher'], street: ['route', 'rue', 'avenue'], road: ['route', 'rue'], city: ['ville', 'urbain', 'avenue'] };
            const queryGrounded = queryWords.some(word => videoBrief.includes(word) || (queryAliases[word] || []).some(alias => videoBrief.includes(alias)));
            if (!queryGrounded) {
                logAndSaveStep('step_assets', 'B-roll hors sujet écarté', 50, `La recherche « ${query} » n’est pas reliée aux termes du brief ; aucun téléchargement n’est lancé.`, 'warning');
                continue;
            }
            const localBroll = localScan.matchedAssets.find(asset => /\.(?:mp4|webm)$/i.test(asset.name) && queryWords.some(word => normalizeText(asset.name).includes(word)));
            if (localBroll) {
                logAndSaveStep('step_assets', 'B-roll local pertinent réutilisé', 50, `${localBroll.name} correspond à la recherche du plan « ${query} » ; aucun téléchargement doublon.`, 'success');
                continue;
            }
            try {
                const { searchCoverrVideos, downloadCoverrVideo } = require('./coverr.cjs');
                const search = await searchCoverrVideos(query, { pageSize: 8, isVertical: format === '9:16' });
                const querySet = new Set(queryWords);
                const ranked = search.videos.map(video => {
                    const text = normalizeText(`${video.title} ${video.description} ${(video.tags || []).join(' ')}`);
                    return { video, score: [...querySet].filter(word => text.includes(word)).length };
                }).sort((a, b) => b.score - a.score);
                const selected = ranked.find(item => item.score >= Math.min(2, querySet.size))?.video;
                if (!selected?.url_download) {
                    logAndSaveStep('step_assets', 'B-roll correspondant introuvable', 50, `Aucun résultat Coverr suffisamment proche de « ${query} » ; aucun plan sans rapport ne sera utilisé.`, 'warning');
                    continue;
                }
                const brollDir = path.join(USER_DATA_DIR, '01_Assets', 'Videos', 'Broll');
                ensureDir(brollDir);
                const brollName = `${sanitizeFilename(query)}-${selected.id || brollIndex}.mp4`;
                const brollPath = path.join(brollDir, brollName);
                const wasCached = fs.existsSync(brollPath) && fs.statSync(brollPath).size > 10000;
                if (!wasCached) await downloadCoverrVideo(selected.url_download, brollPath);
                if (!fs.existsSync(brollPath) || fs.statSync(brollPath).size < 10000) throw new Error('Le téléchargement est absent ou incomplet.');
                const relative = `${assetPrefix}/Videos/Broll/${brollName}`;
                availableAssetsList.push(`- B-roll Coverr vérifié (${selected.title}, source Coverr.co) : "${relative}" (facultatif ; uniquement pour une scène décrivant précisément : ${query}).`);
                logAndSaveStep('step_assets', 'B-roll pertinent prêt', 50, `${wasCached ? 'Cache local' : 'Téléchargement vérifié'} ; ${selected.title} ; source Coverr.co ; ${relative}`, 'success');
            } catch (brollError) {
                logAndSaveStep('step_assets', 'B-roll externe non disponible', 50, `Recherche « ${query} » non aboutie : ${brollError.message}. Aucun asset hors sujet n’est substitué.`, 'warning');
            }
        }
    }

    // Couleurs & Design
    const userBgType = payload.backgroundType;
    const isAiDecidedBg = (!userBgType || userBgType === 'auto' || userBgType === 'ai' || userBgType === 'libre');
    let stageBackgroundCss = '#090d16';
    let isLight = false;

    if (isAiDecidedBg) {
        stageBackgroundCss = extractCssValue(plan.background?.global || '#090d16');
        const cssLower = stageBackgroundCss.toLowerCase();
        isLight = isColorLight(stageBackgroundCss) || cssLower.includes('#ffffff') || cssLower.includes('#faf8f5') || cssLower.includes('#f4f0e6');
    } else if (userBgType === 'white') {
        stageBackgroundCss = '#faf8f5';
        isLight = true;
    } else if (userBgType === 'black') {
        stageBackgroundCss = '#000000';
        isLight = false;
    } else if (userBgType === 'solid') {
        stageBackgroundCss = payload.backgroundColor || '#111827';
        isLight = isColorLight(stageBackgroundCss);
    } else if (userBgType === 'gradient') {
        stageBackgroundCss = extractCssValue(payload.backgroundGradient || 'linear-gradient(135deg, #ffffff 0%, #ff6600 100%)');
        const gradColors = Array.isArray(payload.gradientColors) && payload.gradientColors.length > 0
            ? payload.gradientColors
            : ['#ffffff', '#ff6600'];
        const hasLight = gradColors.some(c => {
            const hex = String(c).toLowerCase().trim();
            return hex === '#ffffff' || hex === '#fff' || isColorLight(hex);
        });
        isLight = hasLight || stageBackgroundCss.toLowerCase().includes('#ffffff') || stageBackgroundCss.toLowerCase().includes('#fff');
    } else {
        stageBackgroundCss = extractCssValue(plan.background?.global || '#090d16');
        isLight = isColorLight(stageBackgroundCss);
    }

    let baseBg = extractCssValue(stageBackgroundCss);
    const mainTextColor = isLight ? '#09090b' : '#ffffff';
    const mutedTextColor = isLight ? '#475569' : '#94a3b8';
    const cardBgColor = isLight ? 'rgba(255, 255, 255, 0.90)' : '#0d1117';
    const cardBorderColor = isLight ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.12)';
    const accentColor = (Array.isArray(payload.gradientColors) && payload.gradientColors[1]) || plan.theme?.accentColor || '#f59e0b';
    const fontTitle = plan.theme?.fontTitle || payload.font || 'Outfit';
    const fontBody = plan.theme?.fontBody || payload.font || 'Inter';

    // =========================================================================
    // PRÉPARATION DU SOUND DESIGN SFX (UNIQUEMENT SI ACTIVÉ)
    // =========================================================================
    let sfxMap = {};
    if (hasSfx) {
        try {
            logAndSaveStep('step_assets', 'Préparation des Effets Sonores (SFX)...', 48, 'Mise en cache des bruitages haute fidélité...', 'info');
            sfxMap = await ensureSfxCollection(['whoosh', 'pop', 'click', 'ding', 'keyboard'], videosTargetDir);
            const missingSfx = Object.entries(sfxMap).filter(([, relativePath]) =>
                !fs.existsSync(path.resolve(videosTargetDir, relativePath))
            ).map(([name]) => name);
            if (missingSfx.length > 0) {
                throw new Error(`Fichiers SFX absents après préparation : ${missingSfx.join(', ')}`);
            }
        } catch (sfxErr) {
            throw new Error(`Les effets sonores demandés n’ont pas pu être préparés : ${sfxErr.message}. La vidéo est interrompue.`);
        }
        if (!sfxMap || Object.keys(sfxMap).length === 0) {
            throw new Error('Les effets sonores ont été demandés, mais aucun fichier valide n’a été préparé. La vidéo est interrompue.');
        }
        logAndSaveStep('step_assets', 'Effets sonores vérifiés', 50,
            `${Object.keys(sfxMap).length} fichiers SFX présents sur disque et prêts pour les scènes.`, 'success');
    }

    // =========================================================================
    // ÉTAPE 4 : DÉCOUPAGE ET GÉNÉRATION SCÈNE PAR SCÈNE (AVEC REPRISE)
    // =========================================================================
    checkpoint.scenes = Array.isArray(checkpoint.scenes) ? checkpoint.scenes : [];
    const totalScenes = plan.scenes && plan.scenes.length ? plan.scenes.length : 3;

    // Calibrer les timecodes sur la durée réelle. Certains storyboards IA
    // renvoient la même tranche pour toutes les scènes (ex. 0–4 s) ; des
    // plages qui se chevauchent ne peuvent pas piloter une timeline correcte.
    const timingNormalization = normalizeSceneTimings(plan.scenes, totalVideoDuration);
    if (timingNormalization.changed) {
        checkpoint.scenes = Array.isArray(checkpoint.scenes)
            ? checkpoint.scenes.map(scene => scene ? { ...scene, done: false } : scene)
            : [];
        checkpoint.plan = plan;
        saveCheckpoint(checkpointPath, checkpoint);
        logAndSaveStep('step_init', 'Timecodes du plan recalés', 20,
            `Les plages du plan se chevauchaient ou ne couvraient pas la durée ${totalVideoDuration}s. Les ${totalScenes} moments ont été répartis sans chevauchement sur la durée totale.`, 'warning');
    }

    const needsThreeD = userRequestsThreeD(prompt, customScript, payload.style, payload.template);
    const userRequestedOnScreenText = /\b(?:texte|titre|slogan|mot(?:s)? a l['’ ]?ecran|afficher|inscription|legende|typographie)\b/i.test(normalizeText(prompt));
    if (!userRequestedOnScreenText && !hasVoice) {
        plan.scenes.forEach(scene => {
            scene.headline = '';
            scene.subtitle = '';
            scene.concept = String(scene.concept || '').replace(/\s*\(?\*{0,2}Texte écran\*{0,2}\s*:\s*[^)]*\)?/gi, '').trim();
        });
    }
    const threeSceneConfigs = needsThreeD ? plan.scenes.map((sc, idx) => ({
        id: idx + 1,
        start: Number(sc.timeStart || 0),
        end: Number(sc.timeEnd || totalVideoDuration),
        accent: plan.theme?.accentColor || '#2563eb'
    })) : [];
    if (needsThreeD) {
        logAndSaveStep('step_assets', 'Moteur Three.js préparé', 52,
            'Chaque scène recevra un canvas dédié et un vrai monde géométrique Three.js, synchronisé sur sa tranche de timeline.', 'success');
    }
    const briefForThreeModel = `${prompt} ${plan.concept || ''} ${(plan.scenes || []).map(scene => `${scene.concept || ''} ${scene.visualFormat || ''}`).join(' ')}`;
    let proceduralThreeSceneSource = '';
    if (needsThreeD && /personn|humain|human|avatar|foule|passant|crowd|walk|march/i.test(briefForThreeModel)) {
        logAndSaveStep('step_assets', 'Modèle 3D du sujet en construction', 53,
            'Exécution de image2threejs.cjs pour créer le personnage articulé Three.js demandé ; aucune image ou fiche décorative ne le remplacera.', 'info');
        const threeGenerator = require('./image2threejs.cjs');
        proceduralThreeSceneSource = threeGenerator.generateComponentSource('character', {
            top: plan.theme?.accentColor || '#2563eb'
        });
        if (!proceduralThreeSceneSource.includes('function createProceduralCharacter')) {
            throw new Error('Le générateur image2threejs.cjs n’a pas produit le modèle 3D attendu.');
        }
        if (!plan.requiredScripts.some(script => script.file === 'image2threejs.cjs')) {
            plan.requiredScripts.push({ file: 'image2threejs.cjs', description: 'Générateur procédural 3D Three.js', reason: 'Modèle articulé du personnage demandé dans le brief.' });
        }
        logAndSaveStep('step_assets', 'Modèle 3D articulé prêt', 54,
            'Le générateur a produit un personnage 3D articulé ; le décor et la foule sont construits en géométrie Three.js.', 'success');
    }

    for (let sIdx = 0; sIdx < totalScenes; sIdx++) {
        const scNum = sIdx + 1;
        const currentScPlan = plan.scenes[sIdx];
        const scenePercent = Math.min(92, Math.round(52 + (sIdx / totalScenes) * 38));

        if (checkpoint.scenes[sIdx] && checkpoint.scenes[sIdx].done) {
            logAndSaveStep('step_scenes', `Scène ${scNum}/${totalScenes} déjà prête (Reprise)`, scenePercent, `[Reprise] Scène ${scNum} conservée (${currentScPlan.timeStart}s -> ${currentScPlan.timeEnd}s)`, 'info');
            continue;
        }

        const sceneStepLog = needsThreeD
            ? `Construction de la scène 3D ${scNum} [${currentScPlan.timeStart}s -> ${currentScPlan.timeEnd}s] : objets WebGL, décor et animation...`
            : hasVoice
            ? `Conception motion design de la scène ${scNum} [${currentScPlan.timeStart}s -> ${currentScPlan.timeEnd}s] calée sur la voix off...`
            : `Conception motion design de la scène ${scNum} [${currentScPlan.timeStart}s -> ${currentScPlan.timeEnd}s]...`;
        logAndSaveStep('step_scenes', `Génération de la scène ${scNum}/${totalScenes}...`, scenePercent, sceneStepLog, 'info');

        let sceneCode = null;
        const sceneAssets = filterAssetsForScene(availableAssetsList, currentScPlan);
        const explicitBrandNames = /\b(?:twitter|openai|chatgpt|claude|anthropic|ebay|paypal|spacex|tesla|nasa|apple|google|microsoft|amazon|meta|netflix|nvidia|stripe|nike|rolex|spotify|x|real madrid|barcelona|barça|bayern(?: munich)?|juventus|juve|ac milan|inter(?: milan)?|manchester city|manchester united|liverpool|arsenal|chelsea|psg|paris saint-germain)\b/i;
        const explicitLogoRequest = /\b(?:logo|logotype|blason|embleme|marque)\b/i.test(prompt);
        const approvedFootballLogo = explicitBrandNames.test(prompt)
            && /(?:Logos[\\/]Football|blason|logo)/i.test(sceneAssets.lines.join('\n'));
        const allowLogos = (explicitLogoRequest && explicitBrandNames.test(prompt))
            || approvedFootballLogo
            || Boolean(payload.channelBrandKit);
        const auditFeedback = checkpoint.sceneRepairFeedback?.[String(scNum)] || '';
        let repairFeedback = auditFeedback;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                sceneCode = await generateSceneCodeWithGemini({
                    sceneIndex: scNum,
                    totalScenes,
                    scenePlan: currentScPlan,
                    theme: plan.theme,
                    baseBg,
                    isLight,
                    format,
                    width,
                    height,
                    accentColor,
                    availableAssetsList: sceneAssets.lines,
                    skillsDirectives,
                    templateDirectives,
                    researchSummary: researchBrief?.summary || '',
                    requiredScripts: plan.requiredScripts || [],
                    channelBrandKit: payload.channelBrandKit || null,
                    channelBrandMarkdown: payload.channelBrandMarkdown || '',
                    montageMode,
                    hasVoice,
                    hasSfx,
                    preferredAi,
                    providerAffinity,
                    onProviderFailure: ({ provider, model, error }) => logAndSaveStep(
                        'step_scenes',
                        preferredAi === 'kombo'
                            ? `Scène ${scNum}/${totalScenes} · ${provider} indisponible, bascule...`
                            : `Scène ${scNum}/${totalScenes} · ${provider} en échec`,
                        scenePercent,
                        preferredAi === 'kombo'
                            ? `[Scène ${scNum}/${totalScenes}] ${provider}${model ? ` (${model})` : ''} n’a pas répondu : ${error}. Bascule automatique sur le moteur suivant.`
                            : `[Scène ${scNum}/${totalScenes}] ${provider}${model ? ` (${model})` : ''} a échoué : ${error}.`,
                        'warning'
                    ),
                    onProviderSuccess: ({ provider, model }) => {
                        checkpoint.providerAffinity = providerAffinity.providerId;
                        logAndSaveStep('step_scenes', `Scène ${scNum}/${totalScenes} · ${provider} actif`, scenePercent,
                            `[Scène ${scNum}/${totalScenes}] Réponse reçue de ${provider}${model ? ` (${model})` : ''}.`, 'success');
                    },
                    videoTitle: plan.title || payload.prompt,
                    originalPrompt: prompt,
                    originalScript: customScript,
                    requiresThreeD: needsThreeD,
                    allowLogos,
                    repairFeedback
                });

                const violations = getUnapprovedAssetReferences(sceneCode, sceneAssets.paths, allowLogos);
                if (needsThreeD && /<img\b|background(?:-image)?\s*:[^;]*url\s*\(/i.test(`${sceneCode.htmlContent || ''}\n${sceneCode.customCss || ''}`)) {
                    violations.push('image décorative utilisée à la place du rendu 3D demandé');
                }
                if (violations.length === 0) break;
                repairFeedback = `La validation a refusé ces éléments non autorisés/incomplets : ${violations.join('; ')}. Supprime-les. ${needsThreeD ? 'La scène doit contenir le vrai sujet 3D.' : ''}`;
                sceneCode = null;
                if (attempt === 1) throw new Error(repairFeedback);
                logAndSaveStep('step_scenes', `Correction automatique de la scène ${scNum}`, scenePercent,
                    `Le premier résultat a été refusé par le contrôle d'assets/rendu : ${violations.join('; ')}. Nouvelle demande ciblée à l'IA.`, 'warning');
            } catch (scErr) {
                if (attempt === 1 || !repairFeedback || (auditFeedback && attempt === 0)) {
                    throw new Error(`Échec de génération de la scène ${scNum}/${totalScenes} : ${scErr.message}. La vidéo est interrompue, aucune scène de remplacement ne sera inventée.`);
                }
            }
        }

        if (!sceneCode || !sceneCode.htmlContent) {
            throw new Error(`La scène ${scNum}/${totalScenes} est vide ou invalide. La vidéo est interrompue, aucune scène de remplacement ne sera créée.`);
        }

        // Sanitisation
        let safeSceneHtml = (sceneCode.htmlContent || '').replace(/style=(["'])(.*?)\1/gi, (match, quote, styleStr) => {
            return `style=${quote}${styleStr.replace(/!important/gi, '')}${quote}`;
        });
        if (needsThreeD) safeSceneHtml = ensureThreeCanvas(safeSceneHtml, scNum);
        let safeSceneCss = (sceneCode.customCss || '').replace(/!important/gi, '');

        checkpoint.scenes[sIdx] = {
            id: scNum,
            timeStart: currentScPlan.timeStart,
            timeEnd: currentScPlan.timeEnd,
            headline: currentScPlan.headline,
            htmlContent: safeSceneHtml,
            customCss: safeSceneCss,
            gsapTimelineCode: sceneCode.gsapTimelineCode || '',
            done: true
        };
        if (checkpoint.sceneRepairFeedback) {
            delete checkpoint.sceneRepairFeedback[String(scNum)];
            if (Object.keys(checkpoint.sceneRepairFeedback).length === 0) delete checkpoint.sceneRepairFeedback;
        }

        saveCheckpoint(checkpointPath, checkpoint);
        const sceneDoneLog = hasVoice
            ? `✓ Scène ${scNum} intégrée et synchronisée avec la voix off.`
            : `✓ Scène ${scNum} intégrée sur la timeline (${currentScPlan.timeStart}s -> ${currentScPlan.timeEnd}s).`;
        logAndSaveStep('step_scenes', `Scène ${scNum}/${totalScenes} générée avec succès !`, scenePercent + 2, sceneDoneLog, 'success');
    }

    // =========================================================================
    // ÉTAPE 5 : SOUS-TITRES (SI ACTIVÉS) & FINALISATION
    // =========================================================================
    const finalMsg = showSubtitles
        ? 'Calcul des sous-titres mot-à-mot et écriture du fichier vidéo...'
        : 'Assemblage de la composition et écriture du fichier vidéo...';
    logAndSaveStep('step_final', showSubtitles ? 'Synchronisation des sous-titres et assemblage final...' : 'Assemblage final de la composition...', 93, finalMsg, 'info');

    let subtitleCues = [];
    if (showSubtitles) {
        const rawText = plan.narration;
        const speechStart = 0.35;
        const speechEnd = Math.max(speechStart + 1.2, voiceDurationSeconds - 0.25);
        const availableDuration = speechEnd - speechStart;

        const sentences = rawText.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [rawText];
        const allSegments = [];

        sentences.forEach(sent => {
            const trimmed = sent.trim();
            if (!trimmed) return;
            const words = trimmed.split(/\s+/).filter(Boolean);
            if (words.length <= 5) {
                allSegments.push(words);
            } else {
                let idx = 0;
                while (idx < words.length) {
                    const remaining = words.length - idx;
                    let chunkSize = 4;
                    if (remaining === 5) chunkSize = 3;
                    allSegments.push(words.slice(idx, idx + chunkSize));
                    idx += chunkSize;
                }
            }
        });

        const charWeight = (w) => Math.max(w.length, 2);
        const totalChars = allSegments.reduce((acc, seg) => acc + seg.reduce((a, w) => a + charWeight(w), 0), 0);
        let currentSec = speechStart;

        allSegments.forEach(groupWords => {
            const groupChars = groupWords.reduce((a, w) => a + charWeight(w), 0);
            const groupRatio = groupChars / totalChars;
            const groupDuration = groupRatio * availableDuration;
            const groupStart = Math.round(currentSec * 100) / 100;
            const groupEnd = Math.round((currentSec + groupDuration) * 100) / 100;

            let runningWordTime = groupStart;
            const wordsWithTiming = groupWords.map(w => {
                const wRatio = charWeight(w) / groupChars;
                const wDur = groupDuration * wRatio;
                const wStart = Math.round(runningWordTime * 100) / 100;
                const wEnd = Math.round((runningWordTime + wDur) * 100) / 100;
                runningWordTime += wDur;
                return { word: w, start: wStart, end: wEnd };
            });

            subtitleCues.push({
                start: groupStart,
                end: groupEnd,
                text: groupWords.join(' '),
                words: wordsWithTiming
            });

            currentSec = groupEnd;
        });
    }

    // Configuration des styles de sous-titres
    const subPos = payload.subtitlePosition || 'bottom';
    let subPosCss = 'bottom: 70px;';
    if (subPos === 'top') subPosCss = 'top: 80px;';
    else if (subPos === 'center') subPosCss = 'top: 50%; transform: translate(-50%, -50%);';

    const subFont = payload.subtitleCustomFont || payload.subtitleFont || 'Inter';
    const subBaseColor = payload.subtitleBaseColor || (isLight ? '#000000' : '#ffffff');
    const subAccentColor = payload.subtitleAccentColor || accentColor;
    const subBg = payload.subtitleBg !== false;
    const subBgColor = payload.subtitleBgColor || (isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(0, 0, 0, 0.85)');
    const subRadius = payload.subtitleRadius !== undefined ? payload.subtitleRadius : 8;
    const subGlow = Boolean(payload.subtitleGlow);
    const subType = payload.subtitleType || 'type-wordbyword';

    const subBgStyle = subBg ? `background: ${subBgColor};`: 'background: transparent;';
    const subGlowStyle = subGlow ? `text-shadow: 0 0 16px ${subAccentColor};`: '';

    // Rassemblement du code de toutes les scènes générées
    const allScenesHtml = checkpoint.scenes.map(s => s.htmlContent).join('\n');
    const allScenesCss = checkpoint.scenes.map(s => s.customCss).join('\n');
    const allScenesGsap = buildSceneScriptBundle(checkpoint.scenes);
    const studioPort = Number(process.env.ACTIVE_STUDIO_PORT || process.env.PORT) || 3000;
    const localGsapUrl = `http://localhost:${studioPort}/node_modules/gsap/dist/gsap.min.js`;

    const finalHtml = `<!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <title>${plan.title}</title>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <!-- Google Fonts -->
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@600;700;800;900&family=Inter:wght@400;500;600;700;800&family=Playfair+Display:ital,wght@1,600;1,700&family=JetBrains+Mono:wght@600;700;800&family=Montserrat:wght@800;900&display=swap" rel="stylesheet">
    <!-- GSAP embarqué avec l'application : pas de CDN requis pour la timeline -->
    <script src="${localGsapUrl}"></script>
    <!-- AnimeJS 3.2.2 (Support universel micro-animations, ressorts & compteurs) -->
    <script src="https://cdn.jsdelivr.net/npm/animejs@3.2.2/lib/anime.min.js"></script>
    <!-- Tailwind CSS CDN -->
    <script src="https://cdn.tailwindcss.com"></script>
    <!-- Flag Icons CSS (Drapeaux vectoriels parfaits partout sans lettres brutes) -->
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/lipis/flag-icons@7.2.3/css/flag-icons.min.css"/>
    <!-- Lucide Icons (Composants graphiques shadcn / UI) -->
    <script src="https://unpkg.com/lucide@latest"></script>
    <!-- Iconify Web Component (200 000+ logos & icônes officielles) -->
    <script src="https://code.iconify.design/iconify-icon/2.1.0/iconify-icon.min.js"></script>
    <!-- Three.js r128 & GLTFLoader (Rendu 3D WebGL temps réel 60 FPS sans Blender) -->
    <script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
    <script src="https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/loaders/GLTFLoader.js"></script>
    <script>
        // Configuration Tailwind avec Design Tokens shadcn/ui
        if (typeof tailwind !== 'undefined') {
            tailwind.config = {
                darkMode: 'class',
                theme: {
                    extend: {
                        colors: {
                            border: "hsl(var(--border))",
                            background: "hsl(var(--background))",
                            foreground: "hsl(var(--foreground))",
                            card: {
                                DEFAULT: "hsl(var(--card))",
                                foreground: "hsl(var(--card-foreground))"
                            },
                            primary: {
                                DEFAULT: "hsl(var(--primary))",
                                foreground: "hsl(var(--primary-foreground))"
                            },
                            muted: {
                                DEFAULT: "hsl(var(--muted))",
                                foreground: "hsl(var(--muted-foreground))"
                            },
                            accent: {
                                DEFAULT: "hsl(var(--accent))",
                                foreground: "hsl(var(--accent-foreground))"
                            }
                        },
                        borderRadius: {
                            lg: "var(--radius)",
                            md: "calc(var(--radius) - 2px)",
                            sm: "calc(var(--radius) - 4px)"
                        }
                    }
                }
            };
        }
    </script>
    <style>
        :root {
            /* Design Tokens Officiels shadcn/ui */
            --background: ${isLight ? '0 0% 100%' : '240 10% 3.9%'};
            --foreground: ${isLight ? '240 10% 3.9%' : '0 0% 98%'};
            --card: ${isLight ? '0 0% 100%' : '240 10% 4.9%'};
            --card-foreground: ${isLight ? '240 10% 3.9%' : '0 0% 98%'};
            --primary: ${isLight ? '240 10% 3.9%' : '0 0% 98%'};
            --primary-foreground: ${isLight ? '0 0% 98%' : '240 5.9% 10%'};
            --muted: ${isLight ? '240 4.8% 95.9%' : '240 3.7% 15.9%'};
            --muted-foreground: ${isLight ? '240 3.8% 46.1%' : '240 5% 64.9%'};
            --border: ${isLight ? '240 5.9% 90%' : '240 3.7% 15.9%'};
            --radius: 0.75rem;

            --bg-base: ${baseBg};
            --text-main: ${mainTextColor};
            --text-muted: ${mutedTextColor};
            --card-bg: ${cardBgColor};
            --card-border: ${cardBorderColor};
            --accent: ${accentColor};
            --font-title: '${fontTitle}', sans-serif;
            --font-body: '${fontBody}', sans-serif;
        }

        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
            user-select: none;
            scrollbar-width: none !important;
            -ms-overflow-style: none !important;
        }

        *::-webkit-scrollbar {
            display: none !important;
            width: 0 !important;
            height: 0 !important;
        }

        html, body {
            width: 100%;
            height: 100%;
            overflow: hidden !important;
            scrollbar-width: none !important;
            -ms-overflow-style: none !important;
            background: #000000;
            font-family: var(--font-body);
            color: var(--text-main);
        }

        /* EFFETS ACETERNITY & MAGIC UI (Poids Plume CSS) */
        .bg-dot-grid {
            background-image: radial-gradient(rgba(255, 255, 255, 0.12) 1px, transparent 1px);
            background-size: 28px 28px;
        }
        .bg-line-grid {
            background-image: linear-gradient(to right, rgba(255, 255, 255, 0.04) 1px, transparent 1px),
                              linear-gradient(to bottom, rgba(255, 255, 255, 0.04) 1px, transparent 1px);
            background-size: 40px 40px;
        }
        .border-beam {
            position: relative;
            overflow: hidden;
        }
        .border-beam::after {
            content: '';
            position: absolute;
            inset: 0;
            border: 1px solid transparent;
            border-radius: inherit;
            background: linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.45) 50%, transparent 100%) border-box;
            -webkit-mask: linear-gradient(#fff 0 0) padding-box, linear-gradient(#fff 0 0);
            -webkit-mask-composite: xor;
            mask-composite: exclude;
        }
        .text-shimmer {
            background: linear-gradient(110deg, #a1a1aa 40%, #ffffff 50%, #a1a1aa 60%);
            background-size: 200% 100%;
            -webkit-background-clip: text;
            -webkit-text-fill-color: transparent;
            animation: text-shimmer-run 3.5s ease-in-out infinite;
        }
        @keyframes text-shimmer-run {
            0% { background-position: 200% 0; }
            100% { background-position: -200% 0; }
        }

        /* CADRE MAÎTRE DU STAGE */
        #stage {
            width: ${width}px;
            height: ${height}px;
            position: absolute;
            left: 50%;
            top: 50%;
            transform: translate(-50%, -50%);
            overflow: hidden !important;
            scrollbar-width: none !important;
            -ms-overflow-style: none !important;
            background: var(--bg-base);
        }

        /* NORMALISATION LUCIDE ICONS & ICONIFY */
        [data-lucide], svg.lucide {
            display: inline-block;
            vertical-align: middle;
            stroke-width: 2;
        }
        iconify-icon {
            display: inline-block;
            vertical-align: middle;
        }

        /* CAMÉRA GLOBALE (Travelling continu & Flou de Mouvement Directionnel) */
        #cameraRig {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            transform-origin: center center;
            filter: url(#cameraMotionBlur);
            will-change: transform, filter;
        }

        /* SOUS-TITRES DYNAMIQUES (Style Hormozi) */
        #subtitlesTrack {
            position: absolute;
            left: 50%;
            transform: translateX(-50%);
            ${subPosCss}
            z-index: 999;
            display: flex;
            justify-content: center;
            align-items: center;
            pointer-events: none;
            width: 90%;
            max-width: 1100px;
        }

        .subtitle-box {
            font-family: '${subFont}', sans-serif;
            font-size: ${format === '9:16' ? '2.4rem' : '2.6rem'};
            font-weight: 800;
            color: ${subBaseColor};
            padding: 12px 24px;
            border-radius: ${subRadius}px;
            ${subBgStyle}
            ${subGlowStyle}
            text-align: center;
            line-height: 1.25;
            letter-spacing: -0.01em;
            display: inline-block;
            box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
            opacity: 0;
            transition: opacity 0.04s ease-out;
        }

        .sub-word {
            display: inline-block;
            margin: 0 4px;
            color: ${subBaseColor};
            font-size: 1em;
            transform: none !important;
            transition: color 0.08s ease;
        }

        .sub-word.active-word {
            color: ${subAccentColor} !important;
            font-weight: 800;
        }

        /* STRUCTURE DES SCÈNES */
        .scene-container {
            position: absolute;
            inset: 0;
            width: 100%;
            height: 100%;
            opacity: 0;
            visibility: hidden;
            display: none;
            pointer-events: none;
        }
        #scene_1 {
            opacity: 1;
            visibility: visible;
            display: flex;
            pointer-events: auto;
        }

        /* STYLES DE TOUTES LES SCÈNES */
        ${allScenesCss}
        ${threeSceneConfigs.map(cfg => `#scene_${cfg.id} > canvas.marvid-three-canvas { position:absolute!important; inset:0!important; width:100%!important; height:100%!important; z-index:1!important; pointer-events:none!important; }`).join('\n')}
    </style>
</head>
<body>

    <!-- FILTRE SVG CAMERA MOTION BLUR DÉTERMINISTE 60FPS -->
    <svg style="position: absolute; width: 0; height: 0; overflow: hidden;" aria-hidden="true">
        <defs>
            <filter id="cameraMotionBlur">
                <feGaussianBlur id="cameraBlurFilter" in="SourceGraphic" stdDeviation="0,0" />
            </filter>
        </defs>
    </svg>

    <div id="stage" data-duration="${totalVideoDuration.toFixed(1)}" data-fps="30" data-width="${width}" data-height="${height}">
        
        <div id="cameraRig">
            ${allScenesHtml}
        </div>

        ${showSubtitles ? `
        <div id="subtitlesTrack">
            <div class="subtitle-box" id="subtitleBox"></div>
        </div>` : ''}

        ${generatedVoiceRelPath ? `<audio id="voiceTrack" src="${generatedVoiceRelPath}" preload="auto"></audio>` : ''}
        ${musicRelPath ? `<audio id="musicTrack" src="${musicRelPath}" preload="auto"></audio>` : ''}

    </div>

    <script>
        window.VIDEO_CONFIG = {
            id: "vid_${Date.now()}",
            title: "${plan.title.replace(/"/g, '\\"')}",
            prompt: "${prompt.replace(/"/g, '\\"')}",
            suffix: "${suffix}",
            status: "completed",
            format: "${format}",
            duration: ${totalVideoDuration.toFixed(1)},
            fps: 30,
            visualRequirements: {
                requiresThreeD: ${needsThreeD},
                threeSceneIds: ${JSON.stringify(threeSceneConfigs.map(sc => String(sc.id)))}
            },
            audio: {
                voiceover: "${generatedVoiceRelPath}",
                music: "${musicRelPath}",
                soundDesign: ${Boolean(hasSfx)},
                musicVolume: 0.15,
                setup: "${audioSetup}"
            },
            styling: {
                titleFont: "'${fontTitle}', sans-serif",
                subtitleFont: "'${fontBody}', sans-serif",
                accentColor: "${accentColor}"
            },
            options: {
                showSubtitles: ${showSubtitles},
                subtitleType: "${payload.subtitleType || 'type-wordbyword'}",
                subtitleFont: "${payload.subtitleCustomFont || payload.subtitleFont || 'Inter'}",
                subtitleBaseColor: "${payload.subtitleBaseColor || (isLight ? '#000000' : '#ffffff')}",
                subtitleAccentColor: "${payload.subtitleAccentColor || accentColor}",
                subtitleGlow: ${Boolean(payload.subtitleGlow)},
                subtitleBg: ${Boolean(payload.subtitleBg)},
                subtitleBgColor: "${payload.subtitleBgColor || (isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(0, 0, 0, 0.85)')}",
                subtitleRadius: "${payload.subtitleRadius || '8'}",
                subtitlePosition: "${payload.subtitlePosition || 'bottom'}",
                showTitles: true
            },
            subtitleCues: ${JSON.stringify(subtitleCues)},
            subtitles: ${JSON.stringify(subtitleCues)},
            segments: [
                ${(plan.scenes || []).map((sc, i) => `{
                    id: ${i + 1},
                    image: "",
                    label: "${(sc.headline || '').replace(/"/g, '\\"')}",
                    start: ${sc.timeStart !== undefined ? sc.timeStart : Math.round((i * totalVideoDuration / (plan.scenes.length || 3)) * 10) / 10},
                    end: ${sc.timeEnd !== undefined ? sc.timeEnd : Math.round(((i + 1) * totalVideoDuration / (plan.scenes.length || 3)) * 10) / 10},
                    title: "${(sc.headline || '').replace(/"/g, '\\"')}",
                    subtitle: "${(sc.subtitle || '').replace(/"/g, '\\"')}"
                }`).join(',\n                ')}
            ]
        };
        var VIDEO_CONFIG = window.VIDEO_CONFIG;

        const isIframeMode = window.self !== window.top;
        const stage = document.getElementById('stage');
        const cameraRig = document.getElementById('cameraRig');
        const voiceAudio = document.getElementById('voiceTrack');
        const musicAudio = document.getElementById('musicTrack');
        const subtitleBox = document.getElementById('subtitleBox');

        function handleResize() {
            if (isIframeMode) return;
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const scale = Math.min(vw / ${width}, vh / ${height}) * 0.95;
            stage.style.transform = \`translate(-50%, -50%) scale(\${scale})\`;
        }
        window.addEventListener('resize', handleResize);
        handleResize();

        window.__animeTimelines = [];
        try { if (window.lucide) lucide.createIcons(); } catch(e) {}
        setTimeout(() => { try { if (window.lucide) lucide.createIcons(); } catch(e) {} }, 50);

        // SYSTÈME DE SOUND DESIGN HYBRIDE (Openverse & Earshot, calibré très discret sous la voix)
        window.SFX_MAP = ${JSON.stringify(sfxMap || {})};
        window.playSfx = ${hasSfx ? `function(name, volume = 0.16) {
            try {
                const map = window.SFX_MAP || {};
                const src = map[name] || \`../01_Assets/SFX/\${name}.mp3\`;
                const audio = new Audio(src);
                // Plafond strict pour éviter qu'un bruitage ne couvre la narration parlée
                audio.volume = Math.min(0.18, Math.max(0, volume) * 0.32);
                audio.play().catch(() => {});
            } catch(e) {}
        }` : `function() {}`};

        // HELPER FLOU DE MOUVEMENT DE CAMÉRA DÉTERMINISTE (Directional Whip-Pan & Crash Zoom)
        window.applyCameraMotionBlur = function(type = 'horizontal', duration = 0.32, startTime = 0, intensity = 26) {
            const filterEl = document.getElementById('cameraBlurFilter');
            if (!filterEl || typeof tl === 'undefined') return;
            let stdVal = \`\${intensity},0\`;
            if (type === 'vertical') stdVal = \`0,\${intensity}\`;
            else if (type === 'zoom' || type === 'both') stdVal = \`\${Math.round(intensity * 0.65)},\${Math.round(intensity * 0.65)}\`;
            tl.fromTo('#cameraBlurFilter',
                { attr: { stdDeviation: '0,0' } },
                { attr: { stdDeviation: stdVal }, duration: duration / 2, ease: 'power2.in', yoyo: true, repeat: 1 },
                startTime
            );
        };

        ${proceduralThreeSceneSource}
        window.__MARVID_WEBGL_RENDERERS = [];
        if (window.THREE && THREE.WebGLRenderer) {
            const __NativeWebGLRenderer = THREE.WebGLRenderer;
            THREE.WebGLRenderer = new Proxy(__NativeWebGLRenderer, {
                construct(target, args) {
                    const renderer = Reflect.construct(target, args, target);
                    const record = { canvasId: renderer.domElement?.id || args[0]?.canvas?.id || '', renders: 0, meshes: 0 };
                    const renderNative = renderer.render.bind(renderer);
                    renderer.render = (scene, camera) => {
                        let meshCount = 0;
                        if (scene && scene.traverse) scene.traverse(node => { if (node && node.isMesh) meshCount++; });
                        renderNative(scene, camera);
                        record.renders++;
                        record.meshes = meshCount;
                    };
                    window.__MARVID_WEBGL_RENDERERS.push(record);
                    return renderer;
                }
            });
        }
        const tl = gsap.timeline({ paused: false });
        window.tl = tl;
        // Garde-fou GSAP : si une scène appelle tl.call(fn, time) sans null en 2e argument,
        // convertir automatiquement le 2e argument non-tableau en position pour éviter CreateListFromArrayLike.
        const __nativeTlCall = tl.call.bind(tl);
        tl.call = (callback, params, position) => {
            if (params !== null && params !== undefined && !Array.isArray(params)) {
                return __nativeTlCall(callback, null, params);
            }
            return __nativeTlCall(callback, params, position);
        };

        // Animations GSAP des scènes
        try {
            ${allScenesGsap}
        } catch(e) {
            window.__MARVID_SCENE_RUNTIME_ERROR = String(e?.stack || e);
            console.error("Erreur GSAP :", e);
            throw e;
        }

        ${needsThreeD ? buildThreeSceneRuntime(threeSceneConfigs, width, height, `${prompt} ${plan.concept || ''} ${(plan.scenes || []).map(sc => sc.concept || '').join(' ')}`) : ''}

        // Dégel et lancement garanti de la timeline maîtresse
        if (typeof gsap !== 'undefined' && gsap.globalTimeline && gsap.globalTimeline.paused()) {
            gsap.globalTimeline.resume();
        }
        if (!isIframeMode) {
            tl.play();
        }

        // Moteur de sous-titres
        const cues = VIDEO_CONFIG.subtitles || [];
        const isWordByWord = ('${subType}' === 'type-wordbyword');

        if (subtitleBox && cues.length > 0) {
            cues.forEach(cue => {
                tl.call(() => {
                    renderSubtitleGroup(cue);
                }, null, cue.start);

                if (isWordByWord && cue.words && cue.words.length > 0) {
                    cue.words.forEach(w => {
                        tl.call(() => {
                            highlightWord(w.word);
                        }, null, w.start);
                    });
                }

                tl.call(() => {
                    hideSubtitleGroup();
                }, null, cue.end);
            });
        }

        function renderSubtitleGroup(cue) {
            if (!subtitleBox) return;
            if (!isWordByWord) {
                subtitleBox.textContent = cue.text;
                subtitleBox.style.opacity = '1';
                return;
            }
            subtitleBox.innerHTML = '';
            (cue.words || []).forEach(wObj => {
                const sp = document.createElement('span');
                sp.className = 'sub-word';
                sp.dataset.word = wObj.word;
                sp.textContent = wObj.word + ' ';
                subtitleBox.appendChild(sp);
            });
            subtitleBox.style.opacity = '1';
        }

        function highlightWord(wordText) {
            if (!subtitleBox || !isWordByWord) return;
            const spans = subtitleBox.querySelectorAll('.sub-word');
            spans.forEach(sp => {
                if (sp.dataset.word === wordText) {
                    sp.classList.add('active-word');
                }
            });
        }

        function hideSubtitleGroup() {
            if (subtitleBox) subtitleBox.style.opacity = '0';
        }

        // Synchronisation audio
        let audioContext = null;
        let isAudioPlaying = false;

        function initAudioContext() {
            if (!audioContext) {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (AudioCtx) audioContext = new AudioCtx();
            }
            if (audioContext && audioContext.state === 'suspended') {
                audioContext.resume();
            }
        }

        window.syncAudioTimeline = function(timeInSeconds, isPlaying) {
            initAudioContext();
            const totalDur = ${totalVideoDuration.toFixed(1)};
            if (timeInSeconds >= totalDur) {
                if (voiceAudio && !voiceAudio.paused) voiceAudio.pause();
                if (musicAudio && !musicAudio.paused) musicAudio.pause();
                return;
            }
            if (voiceAudio && voiceAudio.src) {
                const vDur = (voiceAudio.duration && !Number.isNaN(voiceAudio.duration)) ? voiceAudio.duration : totalDur;
                if (isPlaying) {
                    if (timeInSeconds < vDur) {
                        if (Math.abs(voiceAudio.currentTime - timeInSeconds) > 0.8) {
                            voiceAudio.currentTime = Math.max(0, timeInSeconds);
                        }
                        if (voiceAudio.paused && !voiceAudio.ended) {
                            voiceAudio.play().catch(() => {});
                        }
                    } else if (!voiceAudio.paused) {
                        voiceAudio.pause();
                    }
                } else {
                    if (!voiceAudio.paused) voiceAudio.pause();
                    if (Math.abs(voiceAudio.currentTime - timeInSeconds) > 0.08) {
                        voiceAudio.currentTime = Math.max(0, Math.min(timeInSeconds, vDur - 0.05));
                    }
                }
            }

            if (musicAudio && musicAudio.src) {
                musicAudio.volume = VIDEO_CONFIG.audio.musicVolume || 0.15;
                const mDur = (musicAudio.duration && !Number.isNaN(musicAudio.duration)) ? musicAudio.duration : 100;
                const expectedM = timeInSeconds % mDur;
                if (isPlaying) {
                    if (Math.abs(musicAudio.currentTime - expectedM) > 0.8) {
                        musicAudio.currentTime = Math.max(0, expectedM);
                    }
                    if (musicAudio.paused && !musicAudio.ended) {
                        musicAudio.play().catch(() => {});
                    }
                } else {
                    if (!musicAudio.paused) musicAudio.pause();
                    if (Math.abs(musicAudio.currentTime - expectedM) > 0.08) {
                        musicAudio.currentTime = Math.max(0, expectedM);
                    }
                }
            }
        };

        function startStandaloneAudio() {
            if (isIframeMode) return;
            initAudioContext();
            if (voiceAudio) voiceAudio.play().catch(() => {});
            if (musicAudio) {
                musicAudio.volume = VIDEO_CONFIG.audio.musicVolume || 0.15;
                musicAudio.play().catch(() => {});
            }
        }

        if (!isIframeMode) {
            window.addEventListener('click', () => {
                initAudioContext();
                if (tl.paused()) {
                    tl.play();
                    startStandaloneAudio();
                }
            }, { once: true });
            startStandaloneAudio();
        }

        window.__timeline = {
            duration: () => ${totalVideoDuration.toFixed(1)},
            seek: (t, isUserSeeking = false) => {
                tl.seek(t, false);
                if (window.__animeTimelines && window.__animeTimelines.length > 0) {
                    window.__animeTimelines.forEach(atl => {
                        try { atl.seek(t * 1000); } catch(e) {}
                    });
                }
                if (isUserSeeking) {
                    window.syncAudioTimeline(t, false);
                }
            },
            pause: () => {
                tl.pause();
                if (window.__animeTimelines && window.__animeTimelines.length > 0) {
                    window.__animeTimelines.forEach(atl => {
                        try { atl.pause(); } catch(e) {}
                    });
                }
                window.syncAudioTimeline(tl.time(), false);
            },
            play: () => {
                if (typeof gsap !== 'undefined' && gsap.globalTimeline && gsap.globalTimeline.paused()) {
                    gsap.globalTimeline.resume();
                }
                tl.play();
                if (window.__animeTimelines && window.__animeTimelines.length > 0) {
                    window.__animeTimelines.forEach(atl => {
                        try { atl.play(); } catch(e) {}
                    });
                }
                window.syncAudioTimeline(tl.time(), true);
            }
        };
    </script>
</body>
</html>`;

    fs.writeFileSync(finalFilePath, finalHtml, 'utf8');

    // Assemblage automatique de la bande-son master (_master_soundtrack.wav) pour render.cjs et le Studio
    if (hasVoice || hasMusic) {
        try {
            const masterSoundtrackDir = path.join(USER_DATA_DIR, '01_Assets', 'Audio_Mix');
            ensureDir(masterSoundtrackDir);
            const masterSoundtrackPath = path.join(masterSoundtrackDir, finalFileName.replace(/\.html$/i, '_master_soundtrack.wav'));

            const voiceFullPath = (hasVoice && generatedVoiceRelPath)
                ? path.join(USER_DATA_DIR, generatedVoiceRelPath.replace(/^\.\.\//, ''))
                : (payload.voiceover ? path.join(USER_DATA_DIR, '01_Assets', 'Voix_Off', payload.voiceover) : '');

            const musicFullPath = (hasMusic && musicRelPath)
                ? path.join(USER_DATA_DIR, musicRelPath.replace(/^\.\.\//, ''))
                : '';

            const buildSoundtrackScript = path.join(__dirname, 'build_soundtrack.cjs');
            if (!fs.existsSync(buildSoundtrackScript)) throw new Error('Le script de mixage audio est introuvable.');
            if ((hasVoice && !fs.existsSync(voiceFullPath)) || (hasMusic && !fs.existsSync(musicFullPath))) {
                throw new Error('Un fichier audio demandé est introuvable avant le mixage.');
            }
            if (fs.existsSync(buildSoundtrackScript) && (fs.existsSync(voiceFullPath) || fs.existsSync(musicFullPath))) {
                let cmd = `node "${buildSoundtrackScript}" --out "${masterSoundtrackPath}" --duration ${totalVideoDuration.toFixed(2)} --fade-out 2.2`;
                if (fs.existsSync(voiceFullPath)) cmd += ` --voice "${voiceFullPath}"`;
                if (fs.existsSync(musicFullPath)) cmd += ` --music "${musicFullPath}"`;
                execSync(cmd, { stdio: 'ignore' });
                console.log(`[AI Director] Bande-son master assemblée avec succès : ${path.basename(masterSoundtrackPath)}`);
            }
        } catch (audioMuxErr) {
            throw new Error(`Le mixage audio final a échoué : ${audioMuxErr.message}. La vidéo est interrompue.`);
        }
    }

    if (!fs.existsSync(finalFilePath)) {
        throw new Error('Le fichier final n’existe pas après écriture. La création ne peut pas être déclarée terminée.');
    }
    const finalFileStats = fs.statSync(finalFilePath);
    if (!finalFileStats.isFile() || finalFileStats.size < 100) {
        throw new Error('Le fichier final est absent ou incomplet. La création ne peut pas être déclarée terminée.');
    }
    const savedHtmlHead = fs.readFileSync(finalFilePath, 'utf8').slice(0, 1200);
    if (!/<html\b/i.test(savedHtmlHead) || savedHtmlHead.includes('STATUT TEMPORAIRE : CRÉATION EN COURS PAR L\'IA')) {
        throw new Error('Le fichier final n’a pas passé la vérification de contenu HTML. La création est interrompue.');
    }

    logAndSaveStep('step_final', 'Contrôle de lisibilité et de contraste…', 98,
        'Analyse WCAG AA des textes sur la composition finale.', 'info');
    await new Promise((resolve, reject) => {
        const checkerPath = path.join(__dirname, 'check-contrast.cjs');
        execFile(process.execPath, [checkerPath, relVideoPath], {
            timeout: 90000,
            windowsHide: true,
            maxBuffer: 1024 * 1024,
            env: process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env
        }, (checkErr, stdout, stderr) => {
            const report = [stdout, stderr].filter(Boolean).join('\n').trim();
            if (checkErr) {
                // Une vraie erreur visuelle invalide uniquement les scènes citées
                // dans le rapport et garde le diagnostic comme consigne de reprise.
                const isSceneContentFailure = /(?:probl[eè]me\(s\) de contraste|contr[oô]le du cadre refus[eé]|validation 3d refus[eé]|aucun mod[eè]le webgl r[eé]ellement dessin[eé])/i.test(report);
                if (Array.isArray(checkpoint.scenes) && isSceneContentFailure) {
                    const repairMap = buildSceneRepairMap(report, checkpoint.scenes.length);
                    const targetIds = repairMap.sceneIds;
                    checkpoint.sceneRepairFeedback = { ...(checkpoint.sceneRepairFeedback || {}), ...repairMap.feedback };
                    checkpoint.scenes = checkpoint.scenes.map((scene, index) => {
                        const sceneId = index + 1;
                        return scene && targetIds.includes(sceneId) ? { ...scene, done: false } : scene;
                    });
                    checkpoint.finalAuditFailedAt = new Date().toISOString();
                    saveCheckpoint(checkpointPath, checkpoint);
                    logAndSaveStep('step_final', 'Scènes concernées à corriger', 99,
                        `Le contrôle a refusé la composition. ${targetIds.length} scène(s) concernée(s) seront régénérées avec le diagnostic précis à la reprise.`, 'warning');
                }
                logAndSaveStep('step_final', 'Validation visuelle refusée ou contrôle indisponible', 99,
                    report || `Le contrôle automatique n’a pas pu s’exécuter : ${checkErr.message}`, 'warning');
                reject(new Error(`La validation finale a échoué : ${report || checkErr.message}. La création ne peut pas être déclarée terminée.`));
            } else {
                logAndSaveStep('step_final', 'Contraste WCAG AA vérifié', 99,
                    report || 'Contrôle de contraste terminé sans défaut détecté.', 'success');
                resolve();
            }
        });
    });

    logAndSaveStep('step_final', 'Vérification de la composition écrite', 99,
        `Fichier HTML présent et vérifié (${finalFileStats.size} octets) : ${relVideoPath}.`, 'info');
    const completionMessage = `Composition HTML vérifiée et prête pour le Studio : ${relVideoPath}.`;
    checkpoint.status = 'completed';
    checkpoint.progress = 100;
    checkpoint.phaseLabel = 'Composition HTML vérifiée';
    checkpoint.currentStep = 'step_final';
    checkpoint.lastUpdated = Date.now();
    checkpoint.logs.push({ time: new Date().toTimeString().split(' ')[0], text: completionMessage, type: 'success' });
    saveCheckpoint(checkpointPath, checkpoint);
    onProgress('step_final', checkpoint.phaseLabel, 100, completionMessage, 'success', {
        steps: pipelineSteps,
        targetVideo: relVideoPath,
        fileName: finalFileName
    });

    return {
        success: true,
        fileName: finalFileName,
        filePath: finalFilePath,
        videoUrl: relVideoPath,
        duration: totalVideoDuration,
        title: plan.title
    };
}

module.exports = {
    runAiVideoPipeline,
    parseTimestampedScript,
    getCheckpointPath,
    loadCheckpoint,
    sanitizeSceneCode,
    normalizeSceneTimings,
    buildSceneScriptBundle,
    buildSceneRepairMap
};
