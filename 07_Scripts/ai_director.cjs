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
const { exec, execFile, execSync } = require('child_process');
const { fetchFlag } = require('./fetch_flag.cjs');
const { parseRoadmapMarkdown, getRoadmap, extractCssValue } = require('./roadmap_generator.cjs');
const { ensureSfxCollection } = require('./fetch_sfx.cjs');
const {
    normalizeText,
    loadCondensedRulesAndSkills,
    scanRelevantLocalAssets,
    performWebResearch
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
        exec(cmd, { timeout }, (err, stdout, stderr) => {
            if (err) return resolve({ success: false, err });
            resolve({ success: true, stdout, stderr });
        });
    });
}

const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = process.env.VIBE_USER_DATA
    ? path.join(process.env.VIBE_USER_DATA, 'api_config.json')
    : path.join(ROOT_DIR, '07_Scripts', 'api_config.json');

// Helper pour charger les directives des skills de conception et physique 2D (condensé via video_context.cjs)
function loadSkillsDirectives(prompt = '', customScript = '', payload = {}) {
    try {
        return loadCondensedRulesAndSkills(prompt, customScript, payload);
    } catch (e) {
        console.warn('Erreur chargement skills:', e.message);
        return { text: '', loadedSources: [] };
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
const { callAiKombo } = require('./ai_kombo.cjs');
async function callGeminiAPI(systemPrompt, userPrompt, temperature = 0.7, preferredAi = null) {
    return await callAiKombo(systemPrompt, userPrompt, temperature, preferredAi);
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
    const fullPath = path.isAbsolute(videoPath) ? videoPath : path.resolve(ROOT_DIR, videoPath);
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

// Constructeur de scène de secours (fallback résilient en cas d'indisponibilité de l'API)
function buildFallbackScene(sceneIndex, totalScenes, scenePlan, format, accentColor, availableAssetsList, isLight = false, planTitle = '') {
    const isFirstScene = (sceneIndex === 1);
    const start = scenePlan.timeStart || 0;
    const end = scenePlan.timeEnd || (start + 4);

    // Nettoyer le titre (ne jamais afficher un nom de format technique comme "Title Card Cinématographique")
    const rawHeadline = (scenePlan.headline || '').trim();
    const isTechLabel = /title card|split screen|hero stat|dashboard|call to action/i.test(rawHeadline);
    const headline = (!rawHeadline || isTechLabel)
        ? (planTitle || `SÉQUENCE ${sceneIndex}`).slice(0, 42)
        : rawHeadline;
    const headlineAccent = scenePlan.headlineAccent || '';
    const subtitle = (scenePlan.voiceLine || scenePlan.subtitle || '').slice(0, 90);
    const textMain = isLight ? '#09090b' : '#ffffff';
    const textMuted = isLight ? '#475569' : '#94a3b8';

    // Extraire les logos / blasons / drapeaux / cartes disponibles
    const logoUrls = availableAssetsList
        .filter(a => /logo|blason|club/i.test(a))
        .map(a => a.match(/"([^"]+)"/)?.[1])
        .filter(Boolean);
    const flagAsset = availableAssetsList.find(a => /drapeau/i.test(a))?.match(/"([^"]+)"/)?.[1];
    const mapAsset = availableAssetsList.find(a => /carte/i.test(a))?.match(/"([^"]+)"/)?.[1];

    let mediaHtml = '';
    if (logoUrls.length >= 2) {
        mediaHtml = `
        <div class="scene-duel-${sceneIndex}" style="display:flex; align-items:center; justify-content:center; gap:48px; margin-bottom:28px;">
            <img src="${logoUrls[0]}" alt="Logo 1" style="width:150px; height:150px; object-fit:contain; filter:drop-shadow(0 12px 24px rgba(0,0,0,0.35));">
            <span style="font-size:2.4rem; font-weight:900; color:${accentColor}; letter-spacing:0.08em;">VS</span>
            <img src="${logoUrls[1]}" alt="Logo 2" style="width:150px; height:150px; object-fit:contain; filter:drop-shadow(0 12px 24px rgba(0,0,0,0.35));">
        </div>`;
    } else if (logoUrls.length === 1) {
        mediaHtml = `<img src="${logoUrls[0]}" class="scene-logo-${sceneIndex}" alt="Logo" style="width:140px; height:140px; object-fit:contain; margin-bottom:24px; filter:drop-shadow(0 10px 25px rgba(0,0,0,0.35));">`;
    } else if (flagAsset) {
        mediaHtml = `<img src="${flagAsset}" class="scene-flag-${sceneIndex}" alt="Flag" style="width:130px; height:auto; margin-bottom:22px; border-radius:8px; box-shadow:0 12px 25px rgba(0,0,0,0.35);">`;
    } else if (mapAsset) {
        mediaHtml = `<img src="${mapAsset}" class="scene-map-${sceneIndex}" alt="Map" style="width:65%; max-height:340px; object-fit:cover; border-radius:14px; margin-bottom:22px; box-shadow:0 18px 35px rgba(0,0,0,0.4);">`;
    }

    const htmlContent = `
        <div class="scene-container" id="scene_${sceneIndex}">
            <div class="scene-content-${sceneIndex}">
                ${mediaHtml}
                <h2 class="scene-title-${sceneIndex}">
                    <span class="title-main">${headline}</span>
                    ${headlineAccent ? `<span class="title-accent" style="color:${accentColor};"> ${headlineAccent}</span>` : ''}
                </h2>
                ${subtitle ? `<p class="scene-sub-${sceneIndex}">${subtitle}</p>` : ''}
            </div>
        </div>`;

    const customCss = `
        #scene_${sceneIndex} {
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 60px 80px;
            color: ${textMain};
        }
        .scene-content-${sceneIndex} {
            display: flex;
            flex-direction: column;
            align-items: center;
            text-align: center;
            max-width: 1100px;
            width: 100%;
        }
        .scene-title-${sceneIndex} {
            font-family: var(--font-title);
            font-size: ${format === '9:16' ? '3.4rem' : '4.2rem'};
            font-weight: 900;
            color: ${textMain};
            line-height: 1.08;
            letter-spacing: -0.02em;
            margin-bottom: 14px;
        }
        .scene-sub-${sceneIndex} {
            font-size: 1.35rem;
            color: ${textMuted};
            max-width: 780px;
            line-height: 1.45;
        }`;

    const outTime = Math.max(start + 0.5, end - 0.35);
    const gsapTimelineCode = `
        ${isFirstScene ? `
        tl.set('#scene_${sceneIndex}', { display: 'flex', opacity: 1, visibility: 'visible', pointerEvents: 'auto' }, 0);
        tl.from('#scene_${sceneIndex} img', { scale: 0.8, opacity: 0, duration: 0.65, stagger: 0.12, ease: 'back.out(1.5)' }, 0.05);
        tl.from('#scene_${sceneIndex} .scene-title-${sceneIndex}', { y: 40, opacity: 0, duration: 0.7, ease: 'power3.out' }, 0.15);
        ${subtitle ? `tl.from('#scene_${sceneIndex} .scene-sub-${sceneIndex}', { y: 20, opacity: 0, duration: 0.55, ease: 'power2.out' }, 0.35);` : ''}
        ` : `
        tl.set('#scene_${sceneIndex}', { display: 'flex', opacity: 0, visibility: 'visible', pointerEvents: 'auto' }, ${start});
        tl.to('#scene_${sceneIndex}', { opacity: 1, duration: 0.3, ease: 'power2.out' }, ${start});
        tl.from('#scene_${sceneIndex} img', { scale: 0.85, opacity: 0, duration: 0.6, stagger: 0.1, ease: 'back.out(1.4)' }, ${(start + 0.1).toFixed(2)});
        tl.from('#scene_${sceneIndex} .scene-title-${sceneIndex}', { y: 35, opacity: 0, duration: 0.65, ease: 'power3.out' }, ${(start + 0.15).toFixed(2)});
        ${subtitle ? `tl.from('#scene_${sceneIndex} .scene-sub-${sceneIndex}', { y: 18, opacity: 0, duration: 0.5, ease: 'power2.out' }, ${(start + 0.3).toFixed(2)});` : ''}
        `}
        ${sceneIndex < totalScenes ? `
        tl.to('#scene_${sceneIndex}', { opacity: 0, x: -120, duration: 0.3, ease: 'power2.in' }, ${outTime.toFixed(2)});
        tl.fromTo('#cameraBlurFilter', { attr: { stdDeviation: '0,0' } }, { attr: { stdDeviation: '22,0' }, duration: 0.15, ease: 'power2.in', yoyo: true, repeat: 1 }, ${outTime.toFixed(2)});
        tl.set('#scene_${sceneIndex}', { display: 'none', visibility: 'hidden', pointerEvents: 'none' }, ${end.toFixed(2)});
        ` : ''}
    `;

    return {
        htmlContent,
        customCss,
        gsapTimelineCode
    };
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
    if (/3d|three\.?js|maison|chambre|personnage|walk|salon|voiture|smartphone 3d|isometric|objet 3d/i.test(text)) {
        tools.push('image2threejs.cjs (génération procédurale 3D sans GLB, zéro latence, rig natif GSAP)');
        skills.push('threejs_3d (caméra third-person over-the-shoulder, CatmullRomCurve3, zéro collision/clipping, pas de fond cosmos)');
        visualStrategy = '3d_immersion';
    } else if (/modele 3d|gltf|glb|poly haven|khronos/i.test(text)) {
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
    channelBrandKit = null,
    hasVoice = true,
    hasSfx = true,
    preferredAi = null
}) {
    const isFirstScene = (sceneIndex === 1);
    const transitionType = scenePlan.transitionOut?.type || (sceneIndex < totalScenes ? 'object_zoom_portal' : 'cinematic_dissolve');
    const transitionTrigger = scenePlan.transitionOut?.triggerElement || 'element-cle';

    const systemPrompt = `Tu es l'Expert Motion Designer et Réalisateur Vidéo en chef de MarvidFlow.
Code la Scène ${sceneIndex}/${totalScenes} d'une composition vidéo cinématique, percutante et fidèle aux règles du studio.

${skillsDirectives ? `${skillsDirectives}\n` : ''}
${templateDirectives ? `STYLE TEMPLATE "${templateDirectives.fileName}" À RESPECTER :\nCSS référence:\n${templateDirectives.styleSnippet.slice(0, 1200)}\n` : ''}

CONTRAINTES TECHNIQUES STRICTES :
1. FOND & CONTRASTE : Fond actif "${baseBg}" (${isLight ? 'THÈME CLAIR : texte principal #09090b, cartes blanches translucides' : 'THÈME SOMBRE : texte principal #ffffff, cartes sombres #0d1117'}), couleur d'accent "${accentColor}".
2. STRUCTURE DOM : Retourne UNIQUEMENT \`<div class="scene-container" id="scene_${sceneIndex}">...</div>\`. INTERDICTION de créer \`id="cameraRig"\`, \`id="cameraBlurFilter"\` ou \`<filter id="cameraMotionBlur">\` dans la scène (ils existent déjà dans le wrapper parent).
3. ZÉRO BOUTON WEB / ÉTIQUETTE / FOOTER : Aucun \`<button>\`, aucun badge \`[ Scène X ]\` / \`.pill-badge\`, aucune date inventée.
4. ASSETS RÉELS : Utilise en priorité les chemins exacts fournis dans "Assets disponibles" (logos SVG/PNG, drapeaux, cartes, vidéos \`<video data-start="..." data-end="..." data-duration="..." muted loop playsinline preload="auto">\`, curseurs main \`01_Assets/Icones/*.svg\`, Three.js \`<canvas id="three_scene_${sceneIndex}">\`). Jamais de logo dessiné en SVG maison si un fichier réel existe, jamais d'halo flou géant ou anneau pointillé autour d'un logo.
5. AUDIO & TIMELINE :
   - Début à ${scenePlan.timeStart}s (${isFirstScene ? 'visible dès t=0s' : `tl.set('#scene_${sceneIndex}', { display: 'flex', visibility: 'visible', opacity: 0 }, ${scenePlan.timeStart})`}).
   - Sortie à ${scenePlan.timeEnd}s avec transition "${transitionType}" (${sceneIndex < totalScenes ? `puis tl.set('#scene_${sceneIndex}', { display: 'none', visibility: 'hidden', pointerEvents: 'none' }, ${scenePlan.timeEnd})` : 'et fondu final doux'}).
   - NE JAMAIS redéclarer \`const tl =\` ou \`let tl =\` (la timeline maîtresse \`tl\` existe déjà).
   - ${hasSfx ? `Utilise \`tl.call(() => playSfx('whoosh'|'pop'|'ding'|'click', 0.16), null, <timecode>)\` avec modération.` : `PAS de playSfx() (audio sans SFX).`}

Réponds UNIQUEMENT par un objet JSON valide avec ces 3 champs :
{
  "htmlContent": "<div class='scene-container' id='scene_${sceneIndex}'>...</div>",
  "customCss": "#scene_${sceneIndex} { ... }",
  "gsapTimelineCode": "..."
}`;

    const userPrompt = `Génère le code complet de la Scène ${sceneIndex}/${totalScenes} :
- Type / Format visuel : ${scenePlan.visualFormat || scenePlan.type || 'Séquence cinématique'}
- Tranche horaire : ${scenePlan.timeStart}s à ${scenePlan.timeEnd}s (Durée : ${(scenePlan.timeEnd - scenePlan.timeStart).toFixed(1)}s)
${hasVoice && scenePlan.voiceLine ? `- Voix off correspondante : "${scenePlan.voiceLine}"` : '- Mode sans voix off (narration 100% visuelle et typographique)'}
- Texte court à l'écran (optionnel, max 3-6 mots) : "${scenePlan.headline || ''}"
- Concept & mise en scène détaillée : "${scenePlan.concept || ''}"
- Transition de sortie : ${transitionType} sur ${transitionTrigger}
- Format : ${format} (${width}x${height})
- Fond : ${baseBg} (${isLight ? 'Clair' : 'Sombre'}), Accent : ${accentColor}
${channelBrandKit ? `- Brand Kit Chaîne "${channelBrandKit.name}" (${channelBrandKit.platform}) : couleurs ${channelBrandKit.colorPrimary || ''}/${channelBrandKit.colorSecondary || ''}, polices ${channelBrandKit.fontPrimary || ''}/${channelBrandKit.fontSecondary || ''}` : ''}
${researchSummary ? `- Faits vérifiés (Recherche Web) :\n${researchSummary.slice(0, 900)}` : ''}
- Assets disponibles à intégrer (utiliser les URLs exactes) :
${availableAssetsList.join('\n') || '- Composants vectoriels SVG / Three.js / Typographie cinétique.'}

Réponds UNIQUEMENT en JSON.`;

    const res = await callGeminiAPI(systemPrompt, userPrompt, 0.7, preferredAi);
    if (res && res.htmlContent && res.gsapTimelineCode) {
        return sanitizeSceneCode(res, sceneIndex);
    }
    throw new Error(`Réponse IA incomplète pour la scène ${sceneIndex}`);
}

/**
 * MOTEUR PRINCIPAL D'EXÉCUTION DU PIPELINE (PAR ÉTAPES SÉQUENTIELLES AVEC CHECKPOINTING)
 * @param {object} payload - Données du formulaire create_video.html
 * @param {function} onProgress - Callback (stepId, phaseLabel, percent, logMsg, logType, extraData)
 */
async function runAiVideoPipeline(payload, onProgress = () => { }) {
    const startTime = Date.now();
    const prompt = (payload.prompt || '').trim();
    const channelId = (payload.channelId || payload.channel || '').trim().replace(/[^a-zA-Z0-9_\-]/g, '_');
    const isChannel = Boolean(channelId);
    const format = ['16:9', '9:16', '1:1'].includes(payload.format) ? payload.format : '16:9';
    const preferredAi = payload.preferredAi || null;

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
    const baseProjectDir = ROOT_DIR;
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
        finalFilePath = path.resolve(ROOT_DIR, relVideoPath);
        finalFileName = path.basename(finalFilePath);
        videosTargetDir = path.dirname(finalFilePath);
    }

    const checkpointPath = getCheckpointPath(finalFilePath);
    let checkpoint = loadCheckpoint(checkpointPath);
    if (checkpoint && checkpoint.payload) {
        payload = { ...checkpoint.payload, ...payload };
    }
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

    // Dimensions
    let width = 1920, height = 1080;
    if (format === '9:16') { width = 1080; height = 1920; }
    else if (format === '1:1') { width = 1080; height = 1080; }

    const audioSetup = payload.audioSetup || 'none';
    const hasVoice = (audioSetup === 'voice_only' || audioSetup === 'full_mix');
    const hasMusic = (audioSetup === 'music_only' || audioSetup === 'full_mix');
    const hasSfx = (audioSetup === 'full_mix') || /effet[s]?\s*sonore|sfx|bruitage/i.test(prompt);
    const showSubtitles = (payload.subtitles === true) && hasVoice;

    const chosenTemplate = payload.template || payload.style;
    const isUsingTemplate = Boolean(chosenTemplate && chosenTemplate !== 'none' && chosenTemplate !== 'libre');
    const normPromptPre = normalizeText(prompt);

    const voiceEngineLabel = payload.hasUserVoice
        ? 'Fichier voix importé'
        : ((payload.voiceEngine || payload.voiceSource || 'edge').toLowerCase() === 'elevenlabs' ? 'ElevenLabs' : 'Edge TTS');

    // CONSTRUCTION DE LA MATRICE VÉRIDIQUE DES ÉTAPES SÉQUENTIELLES (100% FIDÈLE À LA CONFIG)
    let stepNum = 1;
    const pipelineSteps = [
        {
            id: 'step_init',
            title: isChannel ? `${stepNum++}. Initialisation, Recherche & Plan ("${channelId}")` : `${stepNum++}. Initialisation, Recherche Web & Règles Studio`,
            desc: `Chargement des skills/règles, recherche web et cadrage de "${finalFileName}" (${format}).`
        }
    ];

    if (hasVoice) {
        pipelineSteps.push({
            id: 'step_voice',
            title: `${stepNum++}. Voix Off (${voiceEngineLabel}) & Calage Timeline`,
            desc: `Préparation audio vocale (${voiceEngineLabel}) et mesure exacte via FFmpeg.`
        });
    }

    const assetTargetsDesc = [
        'logos officiels',
        'assets locaux 01_Assets/',
        ...(hasMusic ? ['musique'] : []),
        ...(hasSfx ? ['SFX'] : [])
    ].join(', ');

    pipelineSteps.push({
        id: 'step_assets',
        title: `${stepNum++}. Scan & Téléchargement des Assets`,
        desc: `Résolution : ${assetTargetsDesc}.`
    });

    pipelineSteps.push({
        id: 'step_scenes',
        title: `${stepNum++}. Conception Scène par Scène (GSAP & Visuels)`,
        desc: hasVoice
            ? `Génération séquentielle ordonnée synchronisée avec la voix off.`
            : `Génération séquentielle des scènes visuelles, animations GSAP et transitions.`
    });

    pipelineSteps.push({
        id: 'step_final',
        title: showSubtitles ? `${stepNum++}. Sous-titres Mot-à-Mot & Assemblage Studio` : `${stepNum++}. Assemblage Final & Ouverture Studio`,
        desc: showSubtitles
            ? `Synchronisation des sous-titres mot-à-mot et écriture du fichier final.`
            : `Assemblage complet de la composition et préparation du lecteur Studio.`
    });

    const isResumeRun = Boolean(payload.resume);
    const logAndSaveStep = (stepId, phaseLabel, percent, logMsg, logType = 'info') => {
        checkpoint.status = 'processing';
        checkpoint.currentStep = stepId;
        checkpoint.phaseLabel = phaseLabel;
        checkpoint.progress = isResumeRun ? Math.max(checkpoint.progress || 0, percent) : percent;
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

    // Recherche Web (réutilise celle du storyboard ou l'exécute en direct)
    let researchBrief = checkpoint.researchBrief || payload.researchBrief || null;
    if (!researchBrief || !researchBrief.performed) {
        logAndSaveStep('step_init', 'Recherche web factuelle en cours...', 12, `Recherche web sur : "${prompt.slice(0, 70)}"...`, 'info');
        researchBrief = await performWebResearch(prompt, customScript);
        checkpoint.researchBrief = researchBrief;
        saveCheckpoint(checkpointPath, checkpoint);
        if (researchBrief.hasResults) {
            logAndSaveStep('step_init', 'Données web vérifiées !', 14, `Recherche web réussie (${researchBrief.sources.join(', ') || 'données vérifiées'})`, 'success');
        }
    }

    let plan = checkpoint.plan;

    // VÉRIFICATION PRIORITAIRE : Feuille de route validée par l'utilisateur
    if (!plan) {
        let roadmapContent = payload.roadmapContent;
        if (!roadmapContent || typeof roadmapContent !== 'string' || roadmapContent.length < 50) {
            const currentRoadmap = getRoadmap();
            if (currentRoadmap && currentRoadmap.exists && currentRoadmap.content && currentRoadmap.content.length > 50 && !currentRoadmap.content.startsWith('<!-- FEUILLE DE ROUTE RÉINITIALISÉE')) {
                roadmapContent = currentRoadmap.content;
            }
        }

        if (roadmapContent) {
            try {
                const parsedRoadmap = parseRoadmapMarkdown(roadmapContent);
                if (parsedRoadmap && parsedRoadmap.scenes && parsedRoadmap.scenes.length > 0) {
                    plan = parsedRoadmap;
                    checkpoint.plan = plan;
                    saveCheckpoint(checkpointPath, checkpoint);
                    logAndSaveStep('step_init', 'Plan narratif issu du storyboard validé !', 18, `Storyboard appliqué : "${plan.title}" (${plan.scenes.length} scènes)`, 'success');
                }
            } catch (rmErr) {
                console.warn("[Roadmap Parse Warning]:", rmErr.message);
            }
        }
    } else if (plan && plan.scenes && plan.scenes.length > 0) {
        logAndSaveStep('step_init', 'Plan restauré depuis le point de contrôle', 18, `[Reprise] Plan réutilisé : "${plan.title}" (${plan.scenes.length} scènes)`, 'success');
    }

    if (!plan || !plan.scenes || plan.scenes.length === 0) {
        // Inventaire dynamique en mémoire des outils du projet sans fichier résiduel
        const discoveredResources = inspectRelevantToolsAndSkills(prompt, customScript);
        logAndSaveStep('step_init', 'Inventaire en mémoire des outils & conception narrative...', 12, 
            `Outils sélectionnés : ${discoveredResources.tools.join(', ') || 'Motion design vectoriel natif'}. Compétences : ${discoveredResources.skills.join(', ')}`, 'info');

        const parsedScriptScenes = hasCustomScript ? parseTimestampedScript(customScript, promptDuration || 20.0) : [];

        const systemPrompt = `Tu es le Directeur Créatif et Motion Designer en chef de AutoFrame.
Tu dois analyser le brief utilisateur, intégrer les outils et skills du projet sélectionnés en mémoire, et concevoir un plan narratif original, asymétrique et cinématographique.

${discoveredResources.tools.length > 0 ? `OUTILS DU PROJET SÉLECTIONNÉS EN MÉMOIRE POUR CE BRIEF :\n- ${discoveredResources.tools.join('\n- ')}\n` : ''}
${discoveredResources.skills.length > 0 ? `SKILLS ET COMPÉTENCES MOBILISÉES :\n- ${discoveredResources.skills.join('\n- ')}\n` : ''}
${skillsDirectives ? `DIRECTIVES SKILLS OFFICIELS :\n${skillsDirectives}\n` : ''}

RÈGLES MAÎTRESSES DE CONCEPTION & TRANSITIONS (ANTI-RÉPÉTITION) :
1. DÉCOUPAGE ORGANIQUE ASYMÉTRIQUE :
   - BANNISSEMENT ABSOLU des découpages rigides uniformes (ex: 4 scènes égales de 5 secondes).
   - Le rythme cinématographique varie naturellement :
     * Hook d'accroche : 2.0s à 3.5s intenses.
     * Démonstration / Tension narrative : 5.0s à 8.0s.
     * Respiration ou Climax : 3.0s à 4.0s.
2. FIN DU STORYBOARD CLICHÉ (PAS DE TITRE/SOUS-TITRE OBLIGATOIRE SUR TOUT) :
   - Une scène d'action, de visite 3D ou d'illustration pure DOIT être visuelle (zéro titre parasite, zéro sous-titre si l'image parle d'elle-même).
   - Les titres sont réservés aux scènes d'accroche ou de conclusion percutante.
3. TRANSITIONS MOTIVÉES ENTRE SCÈNES (CHAMP "transitionOut" OBLIGATOIRE) :
   Pour chaque scène vers la suivante, choisis une transition cinématographique spécifique et motivée :
   * "object_zoom_portal" : Zoom plongeant rapide sur un objet (logo, mot clé, étoile, œil, écran) qui grandit (scale 1.0 -> 15.0) et dévoile la scène suivante.
   * "whip_slide" : Balayage directionnel énergique entraîné par le déplacement rapide d'un objet.
   * "match_cut" : Raccord visuel direct basé sur la continuité géométrique ou colorimétrique d'une forme.
   * "hard_cut" : Coupure nette instantanée sur un temps fort musical ou une phrase percutante.
   * "j_cut" / "l_cut" : Décalage audio-visuel d'anticipation.
   * "cinematic_dissolve" : Fondu croisé réservé aux scènes lentes et contemplatives.
   INTERDICTION d'utiliser un simple fondu noir fade-out standard sur toutes les scènes !
4. CHARTE 60-30-10 & COULEURS : 60% fond, 30% surfaces/texte secondaire, 10% une seule couleur d'accent vive signature.
5. ZÉRO ÉTIQUETTE POWERPOINT & ZÉRO BOUTON WEB : Pas de conteneurs didactiques, pas de faux boutons d'action.
6. ZÉRO SCÈNE MORTE SANS VIE : Chaque scène doit posséder une impulsion continue (dérive caméra, micro-mouvements). Les éléments de cards sont animés en séquence décalée.
7. AUDIO & FONDU MUSICAL : Voix stable et immédiate dès 0s, ducking de la musique et fondu de fin obligatoire sur la musique.

9. ILLUSTRATION SYSTÉMATIQUE DES MARQUES, PRODUITS & SUJETS CITÉS :
   - Dès que la voix off ou le script mentionne une marque ou entité reconnaissable (ex: PayPal, eBay, Compaq, NASA, Tesla, SpaceX, Stripe, OpenAI...), tu DOIS afficher son **logo officiel téléchargé** en **grand format bien lisible** pour que le spectateur l'identifie instantanément sans se demander « c'est qui ? ».
   - Si aucun logo officiel n'existe pour l'entité ou si le style visuel ne s'y prête pas, adopte un **traitement éditorial typographique assumé et élégant** (jamais un logo approximatif bricolé ni une case vide).
10. CADRAGE EN CARD, CARTES SVG FLUIDES & RIGGING SANS DÉRIVE :
   - Portrait ou image en card : placer l'image À L'INTÉRIEUR de .card (overflow: hidden) avec object-fit: cover et léger zoom (scale >= 1.05) afin qu'aucun bord coupé brut n'apparaisse.
   - Cartes SVG / trajectoires animées : ne jamais appliquer vector-effect: non-scaling-stroke sur des centaines de polygones zoomés (pré-rastériser la carte de fond sur canvas ou séparer le svg de routes), répéter svgOrigin dans fromVars ET toVars de fromTo() pour éviter tout décalage -R, -R.
11. ZÉRO FILTRE SVG PLEIN ÉCRAN & ZÉRO display: none SUR balise video : utiliser visibility: hidden pour les scènes hors-champ afin de garantir une fluidité CapCut 60 FPS.
12. COMPRÉHENSION AVANT LA DURÉE (SCRIPT FLUIDE OU ANIMATION DOUCE, ZÉRO TROU DE VOIX) :
    - Ne JAMAIS sacrifier la compréhension pour rentrer dans une durée courte arbitraire, MAIS ne JAMAIS hacher ou couper une voix off par des silences artificiels ni créer de décalage entre parole et visuel.
    - Pour laisser au spectateur le temps de comprendre naturellement : soit rédiger dès le départ une narration plus riche, développée et posée (rallonger le script et donc targetDuration de façon fluide), soit concevoir des animations plus douces avec moins d'éléments simultanés à l'écran.
13. EXACTITUDE CHRONOLOGIQUE & ÂGE HISTORIQUE DES PHOTOS + MUSIQUE SUR-MESURE :
    - Toute photo d'archive ou portrait d'une personnalité DOIT correspondre à l'âge et à l'année exacte évoquée dans la scène (ex : photo jeune ou d'époque pour 2008 ou les débuts, jamais un portrait anachronique ultérieur).
    - Réfléchir au ton exact du sujet pour renseigner musicMood et musicQuery (mots-clés précis pour télécharger une vraie musique originale adaptée, jamais toujours la même boucle par défaut ni une synthèse bâclée).

Réponds UNIQUEMENT par un objet JSON valide avec cette structure exacte :
{
  "title": "Titre percutant de la vidéo",
  "slug": "2 a 3 mots cles courts (ex: saas_dashboard, rolex_submariner)",
  "pitch": "Résumé en une phrase",
  "targetDuration": ${(promptDuration || 20.0).toFixed(1)},
  "visualStrategy": "${discoveredResources.visualStrategy}",
  "musicMood": "tech|suspense|documentary|epic|chill|sports|dramatic|funny",
  "musicQuery": "2 a 4 mots cles en anglais decrivant la musique ideale pour ce sujet",
  "background": {
    "type": "black",
    "global": "#000000",
    "textMain": "#ffffff",
    "textMuted": "#94a3b8"
  },
  "theme": {
    "primaryColor": "#000000",
    "secondaryColor": "#111116",
    "accentColor": "#f59e0b",
    "fontTitle": "Outfit",
    "fontBody": "Inter"
  },
  "narration": "Texte complet de la voix off narrative en français",
  "toolsNeeded": {
    "voiceTts": true,
    "brandLogo": false,
    "brandDomain": "",
    "map": false,
    "mapQuery": "",
    "mapStyle": "dark",
    "flag": false,
    "country": "",
    "threeJsProcedural": ${discoveredResources.visualStrategy === '3d_immersion'}
  },
  "scenes": [
    {
      "id": 1,
      "type": "cinematic_hook",
      "timeStart": 0.0,
      "timeEnd": 3.5,
      "headline": "TITRE OU VIDE SI SCÈNE PUREMENT VISUELLE",
      "headlineAccent": "MOT-CLÉ OU VIDE",
      "subtitle": "Sous-titre ou vide",
      "voiceLine": "Texte dit par la voix off pendant cette tranche horaire",
      "concept": "Concept visuel fort et description de l'action",
      "transitionOut": {
        "type": "object_zoom_portal",
        "triggerElement": "element_cle",
        "description": "La caméra plonge dans l'élément central pour ouvrir la scène 2"
      }
    }
  ]
}`;

        const userPromptText = `PROJET VIDÉO À STRUCTURER :
- Brief : "${prompt}"
- Format : ${format} (${width}x${height})
- Durée ciblée : ${promptDuration ? promptDuration + ' secondes' : '15 à 20 secondes'}
- Audio : ${audioSetup}
- Style : ${chosenTemplate || 'Libre'}
- Chaîne : ${channelId || 'Aucune'}

${hasCustomScript ? `
SCRIPT HORODATÉ FOURNI PAR L'UTILISATEUR :
"""
${customScript}
"""
Veille à ce que chaque scène dans "scenes" reprenne exactement les tranches de temps et paroles du script !
` : ''}`;

        try {
            plan = await callGeminiAPI(systemPrompt, userPromptText, 0.7, preferredAi);
        } catch (geminiError) {
            console.warn("[Plan Gen Fallback]:", geminiError.message);
            let fallbackNarration = `${prompt}. Découvrez cette histoire fascinante en quelques secondes.`;
            if (hasCustomScript) {
                const voiceLines = customScript.split('\n')
                    .filter(l => /^(?:voix|voice|narrateur)\s*:/i.test(l.trim()))
                    .map(l => l.replace(/^(?:voix|voice|narrateur)\s*:\s*/i, '').trim());
                if (voiceLines.length > 0) fallbackNarration = voiceLines.join(' ');
            }

            plan = {
                title: prompt.slice(0, 45) || baseRawName,
                slug: baseRawName,
                pitch: prompt || 'Composition vidéo dynamique',
                targetDuration: promptDuration || 20.0,
                visualStrategy: discoveredResources.visualStrategy,
                background: { type: payload.backgroundType || 'black', global: '#000000', textMain: '#ffffff', textMuted: '#94a3b8' },
                theme: { primaryColor: '#000000', secondaryColor: '#121217', accentColor: '#f59e0b', fontTitle: 'Outfit', fontBody: 'Inter' },
                narration: fallbackNarration,
                toolsNeeded: {
                    voiceTts: hasVoice,
                    brandLogo: /logo|marque|apple|nike|tesla|google|meta|amazon|rolex/i.test(prompt),
                    brandDomain: /nike/i.test(prompt) ? 'nike.com' : (/rolex/i.test(prompt) ? 'rolex.com' : (/apple/i.test(prompt) ? 'apple.com' : '')),
                    map: /carte|map|pays|ville|paris|tokyo|france/i.test(prompt),
                    mapQuery: 'Paris, France',
                    flag: /suisse|france|japon|etats-unis|usa|bresil|allemagne|chine/i.test(prompt),
                    country: 'France',
                    threeJsProcedural: discoveredResources.visualStrategy === '3d_immersion'
                },
                scenes: [
                    { 
                        id: 1, 
                        type: "cinematic_hook",
                        timeStart: 0.0, 
                        timeEnd: 4.0, 
                        headline: "DÉCOUVREZ L'HISTOIRE", 
                        headlineAccent: "L'HISTOIRE", 
                        subtitle: "Ce que personne n'avait anticipé", 
                        voiceLine: fallbackNarration.slice(0, 60), 
                        concept: "Accroche visuelle et typographique percutante",
                        transitionOut: { type: "object_zoom_portal", triggerElement: "logo_central", description: "Zoom avant dynamique dans le symbole" }
                    },
                    { 
                        id: 2, 
                        type: "dynamic_tension",
                        timeStart: 4.0, 
                        timeEnd: 11.0, 
                        headline: "L'IMPACT FONDAMENTAL", 
                        headlineAccent: "FONDAMENTAL", 
                        subtitle: "Une transformation radicale", 
                        voiceLine: fallbackNarration.slice(60, 120), 
                        concept: "Démonstration visuelle et schémas dynamiques",
                        transitionOut: { type: "whip_slide", triggerElement: "flux_donnees", description: "Balayage rapide vers la conclusion" }
                    },
                    { 
                        id: 3, 
                        type: "concluding_climax",
                        timeStart: 11.0, 
                        timeEnd: (promptDuration || 16.0), 
                        headline: "LE FUTUR COMMENCE", 
                        headlineAccent: "MAINTENANT", 
                        subtitle: "La conclusion incontournable", 
                        voiceLine: fallbackNarration.slice(120), 
                        concept: "Conclusion cinématique avec call-to-action signature",
                        transitionOut: { type: "cinematic_dissolve", triggerElement: "fond", description: "Fondu final élégant" }
                    }
                ]
            };
        }

        // Si l'utilisateur avait fourni un script horodaté rigoureux, forcer les scènes découpées
        if (parsedScriptScenes.length > 0 && plan && Array.isArray(plan.scenes)) {
            plan.scenes = parsedScriptScenes.map((ps, idx) => {
                const existing = plan.scenes[idx] || {};
                return {
                    id: ps.id,
                    timeStart: ps.timeStart,
                    timeEnd: ps.timeEnd,
                    duration: ps.duration,
                    headline: existing.headline || ps.visualConcept.slice(0, 35) || `SCÈNE ${ps.id}`,
                    headlineAccent: existing.headlineAccent || '',
                    subtitle: existing.subtitle || ps.visualConcept,
                    voiceLine: ps.voiceLine,
                    concept: ps.visualConcept || existing.concept || ''
                };
            });
        }

        checkpoint.plan = plan;
        saveCheckpoint(checkpointPath, checkpoint);
        logAndSaveStep('step_init', 'Plan narratif validé avec succès !', 22, `Plan validé : "${plan.title}" (${plan.scenes.length} scènes découpées)`, 'success');
    }

    // =========================================================================
    // ÉTAPE 2 : GESTION DE LA VOIX OFF & CALAGE TIMELINE
    // =========================================================================
    let generatedVoiceRelPath = '';
    let voiceDurationSeconds = plan.targetDuration || 18.0;

    if (hasVoice) {
        if (checkpoint.voice && checkpoint.voice.done && checkpoint.voice.path && fs.existsSync(path.resolve(ROOT_DIR, checkpoint.voice.path))) {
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

            const fullVoicePath = path.resolve(ROOT_DIR, generatedVoiceRelPath);
            const exactDur = await getAudioDuration(fullVoicePath);
            if (exactDur) voiceDurationSeconds = exactDur;
            checkpoint.voice = { done: true, path: generatedVoiceRelPath, duration: voiceDurationSeconds };
            saveCheckpoint(checkpointPath, checkpoint);
            logAndSaveStep('step_voice', 'Voix off fournie indexée et mesurée !', 38, `Durée mesurée : ${voiceDurationSeconds.toFixed(1)}s`, 'success');
        } else {
            const engineToUse = (payload.voiceEngine || payload.voiceSource || 'edge').toLowerCase() === 'elevenlabs' ? 'elevenlabs' : 'edge';
            logAndSaveStep('step_voice', `Synthèse vocale IA (${engineToUse.toUpperCase()})...`, 28, `07_Scripts/generate_voice.cjs : génération de la narration vocale via ${engineToUse}...`, 'info');
            try {
                const voiceDir = isChannel ? path.join(ROOT_DIR, '01_Assets', 'Voix_Off', channelId) : path.join(ROOT_DIR, '01_Assets', 'Voix_Off');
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
                    saveCheckpoint(checkpointPath, checkpoint);
                    logAndSaveStep('step_voice', 'Voix off générée et mesurée avec succès !', 38, `Voix générée : ${voiceFile} (${voiceDurationSeconds.toFixed(1)}s)`, 'success');
                }
            } catch (voiceErr) {
                console.warn("[Voice TTS Warning] :", voiceErr.message);
                logAndSaveStep('step_voice', 'Voix off synthétisée en mode résilient.', 38, `Mode résilient : ${voiceErr.message}`, 'warning');
            }
        }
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
                console.warn('[Music Fetch Warning] :', musicErr.message);
            }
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
        logAndSaveStep('step_assets', 'Assets déjà indexés (Reprise)', 50, `[Reprise] Médias et logos déjà disponibles.`, 'info');
    } else {
        logAndSaveStep('step_assets', 'Vérification et récupération des assets nécessaires...', 42, `Inspection des logos, cartes géographiques et drapeaux...`, 'info');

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
                if (!fs.existsSync(webImgFull)) {
                    const recordScript = path.join(ROOT_DIR, '07_Scripts', 'record_web.cjs').replace(/\\/g, '/');
                    const safeWebImgFull = webImgFull.replace(/\\/g, '/');
                    await execAsync(`node "${recordScript}" --url "${detectedUrl}" --mode image --out "${safeWebImgFull}"`, 35000);
                }
                if (fs.existsSync(webImgFull)) {
                    downloadedWebCapturePath = isChannel ? `${assetPrefix}/Images/${channelId}/${webImgName}` : `${assetPrefix}/Images/${webImgName}`;
                    logAndSaveStep('step_assets', 'Capture HD du site web prête !', 44, `Capture enregistrée : ${downloadedWebCapturePath}`, 'success');
                }
            } catch (webErr) {
                console.warn("Erreur record_web :", webErr.message);
            }
        }

        // =========================================================================
        // LOGOS DE MARQUES & PRODUITS : Moteur multi-marques (prompt + narration + script)
        // =========================================================================
        const downloadedBrandLogos = [];
        let brandDomain = plan.toolsNeeded?.brandDomain || detectedDomain;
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

        const localLogosDir = path.join(ROOT_DIR, '01_Assets', 'Logos');
        const fullNarrativeText = normalizeText(`${prompt} ${plan.narration || ''} ${customScript || ''}`);
        const promptWords = [...new Set(fullNarrativeText.split(/[^a-z0-9_-]+/).filter(w => w.length >= 3))];

        // Scanner uniquement les marques explicitement mentionnées (alias connus, domaines explicites, toolsNeeded)
        const brandTargets = new Set();
        if (brandDomain) brandTargets.add(brandDomain);
        promptWords.forEach(w => { if (brandAliases[w]) brandTargets.add(brandAliases[w]); });

        const existingFiles = fs.existsSync(localLogosDir) ? fs.readdirSync(localLogosDir) : [];
        for (const targetDom of brandTargets) {
            const cSlug = targetDom.replace(/\.(?:com|net|org|io|gov|fr|co|ai|dev|app|so)$/i, '').toLowerCase().replace(/[\s_]/g, '-');
            let matchedRel = '';

            // 1. Scan local
            const localMatch = existingFiles.find(f => {
                const base = f.toLowerCase().replace(/\.[^.]+$/, '');
                return base === cSlug || base === `${cSlug}_wordmark` || base === `${cSlug}_symbol` || base === `${cSlug}_logo` || base.startsWith(cSlug + '_') || f.toLowerCase().startsWith(targetDom.replace(/\./g, '_'));
            });
            if (localMatch) {
                matchedRel = `${assetPrefix}/Logos/${localMatch}`;
            } else {
                // 2. Téléchargement Iconify logos -> simple-icons -> brandfetch.cjs
                const targetSvgPath = path.join(ROOT_DIR, '01_Assets', 'Logos', `${cSlug}.svg`);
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
                            path.join(ROOT_DIR, '01_Assets', 'Logos', `${cSlug}.svg`),
                            path.join(ROOT_DIR, '01_Assets', 'Logos', `${cSlug}_symbol.svg`),
                            path.join(ROOT_DIR, '01_Assets', 'Logos', `${cleanDom}_favicon.png`),
                            path.join(ROOT_DIR, '01_Assets', 'Logos', `${cSlug}_favicon.png`)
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
                logAndSaveStep('step_assets', `Logo officiel "${cSlug}" prêt !`, 47, `Logo : ${matchedRel}`, 'success');
            }
        }

        // Blasons de Football (normalisation sans accents : barca == barça, classico -> real + barcelona)
        try {
            const { fetchFootballLogo } = require('./fetch_football_logo.cjs');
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
            const fullPromptAndScript = normalizeText(`${prompt} ${customScript} ${plan.title || ''} ${plan.narration || ''}`);
            for (const club of clubMap) {
                if (club.keys.some(k => new RegExp(`\\b${k}\\b`, 'i').test(fullPromptAndScript))) {
                    try {
                        const fbRes = await fetchFootballLogo(club.query);
                        if (fbRes && fbRes.localPath && fs.existsSync(path.join(ROOT_DIR, fbRes.localPath))) {
                            const clubSlug = path.basename(fbRes.localPath);
                            const relPath = `${assetPrefix}/Logos/Football/${clubSlug}`;
                            if (!downloadedFootballLogos.some(f => f.path === relPath)) {
                                downloadedFootballLogos.push({ name: club.query, path: relPath });
                                logAndSaveStep('step_assets', `Blason "${club.query}" prêt !`, 47, `Blason club : ${relPath}`, 'success');
                            }
                        }
                    } catch (e) { }
                }
            }
        } catch (e) { }

        // Drapeaux
        let flagTarget = plan.toolsNeeded?.country;
        if (!flagTarget) {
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
        let mapQuery = plan.toolsNeeded?.mapQuery;
        let mapStyle = plan.toolsNeeded?.mapStyle || 'dark';
        if (!mapQuery && /carte|map|satellite|géographie|pays|territoire|capitale|ville/i.test(normPromptPre)) {
            mapQuery = flagTarget || prompt.split(/[,:.]/)[0];
        }
        if (mapQuery) {
            try {
                const mapOut = path.join(ROOT_DIR, '01_Assets', 'Maps', `map_${sanitizeFilename(mapQuery)}${suffix}.png`);
                ensureDir(path.dirname(mapOut));
                if (!fs.existsSync(mapOut)) {
                    const safeMapScript = path.join(ROOT_DIR, '07_Scripts', 'fetch_map.cjs').replace(/\\/g, '/');
                    const safeMapOut = mapOut.replace(/\\/g, '/');
                    await execAsync(`node "${safeMapScript}" --query "${mapQuery}" --style "${mapStyle}" --out "${safeMapOut}"`, 25000);
                }
                if (fs.existsSync(mapOut)) {
                    downloadedMapPath = `${assetPrefix}/Maps/${path.basename(mapOut)}`;
                    logAndSaveStep('step_assets', 'Carte géographique prête !', 50, `Carte satellite : ${downloadedMapPath}`, 'success');
                }
            } catch (e) { }
        }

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
        mergedBrands.forEach(b => availableAssetsList.push(`- Logo officiel "${b.name}" : "${b.path}" -> Afficher EN GRAND et bien visible.`));
    } else if (downloadedLogoPath) {
        availableAssetsList.push(`- Logo officiel de marque disponible : "${downloadedLogoPath}"`);
    }
    if (downloadedFlagPath) availableAssetsList.push(`- Drapeau national : "${downloadedFlagPath}"`);
    if (downloadedMapPath) availableAssetsList.push(`- Carte géographique : "${downloadedMapPath}"`);
    savedFootballLogos.forEach(fb => availableAssetsList.push(`- Blason officiel club "${fb.name}" : "${fb.path}" -> Afficher EN GRAND et bien visible.`));

    // Scan intelligent des assets déjà présents dans 01_Assets/ (joueurs, icônes curseurs, 3D, vidéos, images)
    const localScan = scanRelevantLocalAssets(prompt, customScript, payload, assetPrefix);
    localScan.formattedLines.forEach(line => {
        if (!availableAssetsList.some(existing => existing.includes(line.split('" : "')[1] || line))) {
            availableAssetsList.push(line);
        }
    });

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
            sfxMap = await ensureSfxCollection(['whoosh', 'pop', 'click', 'ding', 'keyboard']);
        } catch (sfxErr) {
            console.warn('[AI Director] Avertissement SFX:', sfxErr.message);
        }
    }

    // =========================================================================
    // ÉTAPE 4 : DÉCOUPAGE ET GÉNÉRATION SCÈNE PAR SCÈNE (AVEC REPRISE)
    // =========================================================================
    checkpoint.scenes = Array.isArray(checkpoint.scenes) ? checkpoint.scenes : [];
    const totalScenes = plan.scenes && plan.scenes.length ? plan.scenes.length : 3;

    // Calibrer les timecodes de chaque scène sur la durée totale réelle
    const sceneSlice = totalVideoDuration / totalScenes;
    plan.scenes.forEach((sc, idx) => {
        if (sc.timeStart === undefined || sc.timeStart === null) {
            sc.timeStart = Math.round(idx * sceneSlice * 10) / 10;
        }
        if (sc.timeEnd === undefined || sc.timeEnd === null) {
            sc.timeEnd = Math.round((idx + 1) * sceneSlice * 10) / 10;
        }
    });

    for (let sIdx = 0; sIdx < totalScenes; sIdx++) {
        const scNum = sIdx + 1;
        const currentScPlan = plan.scenes[sIdx];
        const scenePercent = Math.min(92, Math.round(52 + (sIdx / totalScenes) * 38));

        if (checkpoint.scenes[sIdx] && checkpoint.scenes[sIdx].done) {
            logAndSaveStep('step_scenes', `Scène ${scNum}/${totalScenes} déjà prête (Reprise)`, scenePercent, `[Reprise] Scène ${scNum} conservée (${currentScPlan.timeStart}s -> ${currentScPlan.timeEnd}s)`, 'info');
            continue;
        }

        const sceneStepLog = hasVoice
            ? `Conception motion design de la scène ${scNum} [${currentScPlan.timeStart}s -> ${currentScPlan.timeEnd}s] calée sur la voix off...`
            : `Conception motion design de la scène ${scNum} [${currentScPlan.timeStart}s -> ${currentScPlan.timeEnd}s]...`;
        logAndSaveStep('step_scenes', `Génération de la scène ${scNum}/${totalScenes}...`, scenePercent, sceneStepLog, 'info');

        let sceneCode = null;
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
                availableAssetsList,
                skillsDirectives,
                templateDirectives,
                researchSummary: researchBrief?.summary || '',
                channelBrandKit: payload.channelBrandKit || null,
                hasVoice,
                hasSfx,
                preferredAi
            });
        } catch (scErr) {
            console.warn(`[Scene ${scNum} Fallback] :`, scErr.message);
            logAndSaveStep('step_scenes', `Scène ${scNum}/${totalScenes} en mode secours...`, scenePercent, `⚠️ Scène ${scNum} : bascule sur générateur visuel de secours (${scErr.message})`, 'warning');
            sceneCode = buildFallbackScene(scNum, totalScenes, currentScPlan, format, accentColor, availableAssetsList, isLight, plan.title);
        }

        if (!sceneCode || !sceneCode.htmlContent) {
            sceneCode = buildFallbackScene(scNum, totalScenes, currentScPlan, format, accentColor, availableAssetsList, isLight, plan.title);
        }

        // Sanitisation
        let safeSceneHtml = (sceneCode.htmlContent || '').replace(/style=(["'])(.*?)\1/gi, (match, quote, styleStr) => {
            return `style=${quote}${styleStr.replace(/!important/gi, '')}${quote}`;
        });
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
        const rawText = plan.narration || `${prompt}. Composition créée avec AutoFrame.`;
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
    const allScenesGsap = checkpoint.scenes.map(s => s.gsapTimelineCode).join('\n');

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
    <!-- GSAP 3.12.5 -->
    <script src="https://cdnjs.cloudflare.com/ajax/libs/gsap/3.12.5/gsap.min.js"></script>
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
            audio: {
                voiceover: "${generatedVoiceRelPath}",
                music: "${musicRelPath}",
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
                    id: ${sc.id || i + 1},
                    image: "${downloadedWebCapturePath || downloadedLogoPath || ''}",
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

        const tl = gsap.timeline({ paused: false });
        window.tl = tl;

        // Continuous Camera Motion
        tl.to(cameraRig, { scale: 1.05, duration: ${totalVideoDuration.toFixed(1)}, ease: "none" }, 0);

        // Animations GSAP des scènes
        try {
            ${allScenesGsap}
        } catch(e) {
            console.error("Erreur GSAP :", e);
        }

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
            const masterSoundtrackDir = path.join(ROOT_DIR, '01_Assets', 'Audio_Mix');
            ensureDir(masterSoundtrackDir);
            const masterSoundtrackPath = path.join(masterSoundtrackDir, finalFileName.replace(/\.html$/i, '_master_soundtrack.wav'));

            const voiceFullPath = (hasVoice && generatedVoiceRelPath)
                ? path.join(ROOT_DIR, generatedVoiceRelPath.replace(/^\.\.\//, ''))
                : (payload.voiceover ? path.join(ROOT_DIR, '01_Assets', 'Voix_Off', payload.voiceover) : '');

            const musicFullPath = (hasMusic && musicRelPath)
                ? path.join(ROOT_DIR, musicRelPath.replace(/^\.\.\//, ''))
                : '';

            const buildSoundtrackScript = path.join(__dirname, 'build_soundtrack.cjs');
            if (fs.existsSync(buildSoundtrackScript) && (fs.existsSync(voiceFullPath) || fs.existsSync(musicFullPath))) {
                let cmd = `node "${buildSoundtrackScript}" --out "${masterSoundtrackPath}" --duration ${totalVideoDuration.toFixed(2)} --fade-out 2.2`;
                if (fs.existsSync(voiceFullPath)) cmd += ` --voice "${voiceFullPath}"`;
                if (fs.existsSync(musicFullPath)) cmd += ` --music "${musicFullPath}"`;
                execSync(cmd, { stdio: 'ignore' });
                console.log(`[AI Director] Bande-son master assemblée avec succès : ${path.basename(masterSoundtrackPath)}`);
            }
        } catch (audioMuxErr) {
            console.warn('[AI Director] Avertissement assemblage soundtrack master :', audioMuxErr.message);
        }
    }

    checkpoint.status = 'completed';
    checkpoint.progress = 100;
    saveCheckpoint(checkpointPath, checkpoint);

    logAndSaveStep('step_final', 'Composition 100% prête pour le Studio !', 100, `✓ Vidéo finalisée : ${relVideoPath}. Accès au Studio prêt.`, 'success');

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
    loadCheckpoint
};
