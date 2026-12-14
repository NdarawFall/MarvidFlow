/**
 * 07_Scripts/video_context.cjs
 * Contexte unifié de création vidéo MarvidFlow :
 *  1. Chargement condensé et fidèle des Règles (.agents/rules/) & Skills (.agents/skills/, 00_Skills/)
 *  2. Scan intelligent des Assets locaux réels (01_Assets/, 02_Composants/, 06_Templates/)
 *  3. Recherche Web réelle (Gemini Google Search Grounding + Wikipedia + TheSportsDB + DuckDuckGo)
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const ROOT_DIR = path.resolve(__dirname, '..');
const USER_DATA_DIR = process.env.VIBE_USER_DATA || ROOT_DIR;

function normalizeText(str) {
    if (!str || typeof str !== 'string') return '';
    return str
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim();
}

function resolveAudioRequirements(audioSetup, prompt = '') {
    const normalizedPrompt = normalizeText(prompt);
    const normalizedSetup = ['none', 'voice_only', 'music_only', 'full_mix'].includes(audioSetup)
        ? audioSetup
        : 'none';
    const explicitlyNoVoice = /\b(?:sans|pas de|aucune?|without|no)\s+(?:voix(?:\s+off)?|voice(?:\s*over)?|narration)\b/.test(normalizedPrompt);
    const mentionsSfx = /\b(?:sfx|sound effects?|effets? sonores?|bruitages?)\b/.test(normalizedPrompt);
    const asksOnlyForSfx = /\b(?:juste|seulement|uniquement|only)\b.{0,32}\b(?:sfx|sound effects?|effets? sonores?|bruitages?)\b/.test(normalizedPrompt);
    const configuredVoice = normalizedSetup === 'voice_only' || normalizedSetup === 'full_mix';
    const configuredMusic = normalizedSetup === 'music_only' || normalizedSetup === 'full_mix';

    return {
        hasVoice: configuredVoice && !explicitlyNoVoice,
        hasMusic: configuredMusic && !asksOnlyForSfx,
        hasSfx: normalizedSetup === 'full_mix' || mentionsSfx,
        explicitlyNoVoice,
        asksOnlyForSfx,
        normalizedSetup
    };
}

function getResolvedConfigPath() {
    const userConfig = process.env.VIBE_USER_DATA ? path.join(process.env.VIBE_USER_DATA, 'api_config.json') : '';
    if (userConfig && fs.existsSync(userConfig)) return userConfig;
    return path.join(ROOT_DIR, '07_Scripts', 'api_config.json');
}

function loadApiConfigSafe() {
    try {
        const p = getResolvedConfigPath();
        if (fs.existsSync(p)) {
            return JSON.parse(fs.readFileSync(p, 'utf8'));
        }
    } catch (_) {}
    return {};
}

/**
 * Extrait les sections/lignes les plus denses d'un fichier Markdown dans un budget strict de caractères
 */
function condenseMarkdown(mdText, maxChars = 1400) {
    if (!mdText || typeof mdText !== 'string') return '';
    // Retirer frontmatter YAML et gros blocs de code verbeux
    let cleaned = mdText
        .replace(/^---[\s\S]*?---\s*/m, '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/\r\n/g, '\n');

    const lines = cleaned.split('\n');
    const kept = [];
    for (const line of lines) {
        const t = line.trim();
        if (!t) continue;
        if (/^(?:#{1,4}\s+|[-*]\s+|\d+\.\s+|>\s*\[!)/.test(t)) {
            kept.push(t);
        }
    }
    const joined = kept.join('\n');
    if (joined.length <= maxChars) return joined;
    return joined.slice(0, maxChars) + '\n...';
}

/**
 * 1. Charge et condense dynamiquement les règles et skills réels du projet
 * (Respecte les limites de tokens de Gemini, Groq et OpenRouter tout en gardant 100% des contraintes)
 */
function loadCondensedRulesAndSkills(prompt = '', customScript = '', payload = {}) {
    const text = normalizeText(`${prompt} ${customScript} ${payload.style || ''} ${payload.template || ''}`);
    const loadedSources = [];
    const sections = [];

    // A. Invariants critiques de la matrice & contrat studio (.agents/rules/)
    const matrixPath = path.join(ROOT_DIR, '.agents', 'rules', '02-video-creation-matrix.md');
    const studioContractPath = path.join(ROOT_DIR, '.agents', 'rules', '04-studio-and-rendering-contract.md');
    if (!fs.existsSync(matrixPath) || !fs.existsSync(studioContractPath)) {
        throw new Error('Les règles de création vidéo requises sont absentes du dossier de l’application.');
    }
    if (fs.existsSync(matrixPath)) loadedSources.push('02-video-creation-matrix.md');
    if (fs.existsSync(studioContractPath)) loadedSources.push('04-studio-and-rendering-contract.md');

    sections.push(`=== RÈGLES MAÎTRESSES DU PROJET (.agents/rules/02 & 04) ===
- INTERDICTION ABSOLUE des étiquettes PowerPoint / scolaires ([ Étape 01 ], [ Scène 1 ], .tag-pill, .hud-telemetry, .pill-badge) et des faux boutons cliquables web (<button>Commencer</button>, "Ajouter à l'agenda") ou footers légaux ("Tous droits réservés"). Une vidéo est un film cinématique, JAMAIS un site web ou un slide.
- ZÉRO MUR DE TEXTE : 3 à 7 mots d'impact max à l'écran par bloc visuel, ou un chiffre clé / comparaison visuelle. Jamais plus de 2 couleurs dans un même titre/bloc texte (Règle 23).
- CHARTE 60-30-10 & CONTRASTE : 60% fond dominant, 30% surfaces/cartes, 10% accent unique. Fond clair -> texte foncé (#09090b), fond sombre -> texte blanc (#ffffff).
- PURETÉ DES LOGOS & PORTRAITS : Jamais dessiner de logo en SVG maison — utiliser les fichiers officiels de 01_Assets/Logos/ ou Iconify en GRAND format net, SANS halo flou géant ni anneau orbital pointillé (Règle 34). Tout portrait détouré dans une card overflow:hidden avec object-fit:cover + scale>=1.05.
- VARIÉTÉ SCÉNARISTIQUE (Règle 36) : Zéro scènes jumelles. Alterner cadrages (hero reveal, split-screen duel, data/stats animées, UI/carte/3D, climax).
- ANIMATIONS & CAMÉRA : Entrées séquencées (stagger 0.08s, courbes S power3.out / back.out), dérive continue caméra, zéro scène morte. Utiliser le #cameraRig et #cameraBlurFilter EXISTANTS du conteneur parent (NE JAMAIS recréer id="cameraRig" ou id="cameraBlurFilter" dans une scène).
- ISOLATION DES SCÈNES & TIMELINE : #scene_1 visible à t=0s (JAMAIS !important sur #scene_1). Masquer les scènes terminées via tl.set('#scene_X', { visibility: 'hidden', opacity: 0, pointerEvents: 'none' }, tEnd). Ne JAMAIS redéclarer "const tl = ..." (tl est global).
- CONTRAT STUDIO (<video> & audio) : Toute balise <video> doit avoir data-start, data-end, data-duration, muted, loop, playsinline, preload="auto" et ne pas utiliser display:none (préférer visibility:hidden). Ne pas appeler video.play() en mode iframe.`);

    // B. Skills de conception vidéo (Joseph Edit Skills + My_Skills)
    const josephPath = path.join(ROOT_DIR, '.agents', 'skills', 'Joseph_Edit_Skills', 'SKILL.md');
    if (!fs.existsSync(josephPath)) throw new Error('Le skill Joseph_Edit_Skills requis est absent du dossier de l’application.');
    loadedSources.push('Joseph_Edit_Skills');
    const josephRaw = fs.readFileSync(josephPath, 'utf8');
    sections.push(`=== SKILL: JOSEPH EDIT SKILLS (Direction Artistique) ===\n${condenseMarkdown(josephRaw, 1500)}`);

    const mySkillsDir = path.join(ROOT_DIR, '.agents', 'skills', 'My_Skills');
    const coreMySkills = ['Camera', 'design_composition', 'gsap_templates', 'text_animation', 'montage_storytelling'];
    if (/3d|three|isometric|objet|voiture|chambre|stade|ballon 3d|webgl|glb/i.test(text)) {
        coreMySkills.push('threejs_3d');
    }
    if (/curseur|souris|clic|click|drag|interface|ui|saas|app|dashboard|site|web/i.test(text)) {
        coreMySkills.push('hand_cursor');
    }
    if (payload.audioSetup !== 'none') {
        coreMySkills.push('sound_design');
    }

    for (const skillName of coreMySkills) {
        const sp = path.join(mySkillsDir, skillName, 'SKILL.md');
        if (!fs.existsSync(sp)) throw new Error(`Le skill ${skillName} requis par cette création est absent du dossier de l’application.`);
        loadedSources.push(`My_Skills/${skillName}`);
        const raw = fs.readFileSync(sp, 'utf8');
        const budget = skillName === 'design_composition' ? 1200 : 850;
        sections.push(`=== SKILL: ${skillName.toUpperCase()} ===\n${condenseMarkdown(raw, budget)}`);
    }

    // C. Composants & Templates disponibles sur disque
    const compDir = path.join(ROOT_DIR, '02_Composants');
    const compNames = fs.existsSync(compDir)
        ? fs.readdirSync(compDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name)
        : [];
    const tplDir = path.join(ROOT_DIR, '06_Templates');
    const tplNames = fs.existsSync(tplDir)
        ? fs.readdirSync(tplDir).filter(f => f.endsWith('.html')).map(f => f.replace(/\.html$/, ''))
        : [];

    if (compNames.length > 0 || tplNames.length > 0) {
        sections.push(`=== RESSOURCES DISPONIBLES DANS LE PROJET ===
- Composants 02_Composants/ : ${compNames.join(', ')}
- Templates 06_Templates/ : ${tplNames.join(', ')}`);
    }

    return {
        text: sections.join('\n\n'),
        loadedSources
    };
}

/**
 * 2. Scanne 01_Assets/ pour retrouver les vrais assets locaux pertinents (logos, clubs, joueurs, icônes, vidéos, 3D, images)
 */
function scanRelevantLocalAssets(prompt = '', customScript = '', payload = {}, assetPrefix = '../01_Assets') {
    const rawQuery = `${prompt} ${customScript} ${payload.channelId || ''} ${payload.style || ''}`;
    const normQuery = normalizeText(rawQuery);
    const stopWords = new Set([
        'creer', 'cree', 'faire', 'fais', 'video', 'animation', 'motion', 'design', 'pour', 'avec',
        'dans', 'sur', 'une', 'des', 'les', 'par', 'fait', 'montre', 'annoncer', 'venir', 'environs',
        'environ', 'secondes', 'seconde', 'utilise', 'vrai', 'vraie', 'vrais', 'recherches', 'recherche',
        'assets', 'images', 'logos', 'logo', 'voix', 'musique', 'effets', 'sonores', 'juste', 'besoin',
        'expliquer', 'presentation', 'nouvelle', 'nouveau', 'tout', 'tous', 'plus', 'sans', 'entre'
    ]);

    const tokens = [...new Set(
        normQuery
            .replace(/[^a-z0-9_-]+/g, ' ')
            .split(/\s+/)
            .filter(w => w.length >= 3 && !stopWords.has(w) && !/^\d+s?$/.test(w))
    )];

    // Alias connus (football & marques tech)
    const extraMatchers = [];
    if (/\bbarca\b|\bbarcelona\b|\bfc barcelone\b|\bbarcelone\b|\bclasico\b|\bclassico\b/.test(normQuery)) {
        extraMatchers.push('barcelona');
    }
    if (/\breal\b|\breal madrid\b|\bmadrid\b|\bclasico\b|\bclassico\b/.test(normQuery)) {
        extraMatchers.push('real-madrid');
    }
    if (/\bpsg\b|\bparis saint germain\b/.test(normQuery)) extraMatchers.push('paris-saint-germain');
    if (/\bbayern\b/.test(normQuery)) extraMatchers.push('bayern-munchen');
    if (/\bman city\b|\bmanchester city\b/.test(normQuery)) extraMatchers.push('manchester-city');
    if (/\batletico\b/.test(normQuery)) extraMatchers.push('atletico-madrid');
    if (/\bdortmund\b/.test(normQuery)) extraMatchers.push('borussia-dortmund');
    if (/\binter\b/.test(normQuery)) extraMatchers.push('inter');
    if (/\bmilan\b/.test(normQuery)) extraMatchers.push('milan');
    if (/\barsenal\b/.test(normQuery)) extraMatchers.push('arsenal');
    if (/\bliverpool\b/.test(normQuery)) extraMatchers.push('liverpool');
    if (/\bclaude\b/.test(normQuery)) extraMatchers.push('anthropic', 'claude');
    if (/\bchatgpt\b|\bopenai\b/.test(normQuery)) extraMatchers.push('openai', 'chatgpt');

    const allTerms = [...new Set([...tokens, ...extraMatchers])];

    const assetsRoot = path.join(USER_DATA_DIR, '01_Assets');
    const matched = [];
    const seenRel = new Set();

    const walk = (dir, relBase, depth = 0) => {
        if (depth > 3 || !fs.existsSync(dir)) return;
        let entries = [];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch (_) {
            return;
        }
        for (const ent of entries) {
            if (ent.name.startsWith('.')) continue;
            const full = path.join(dir, ent.name);
            const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
            if (ent.isDirectory()) {
                // Ignorer Voix_Off et Audio_Mix lors du scan visuel générique
                if (depth === 0 && ['Voix_Off', 'Audio_Mix', 'Temp', 'Libs'].includes(ent.name)) continue;
                walk(full, rel, depth + 1);
            } else {
                const ext = path.extname(ent.name).toLowerCase();
                if (!['.svg', '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.webm', '.glb', '.gltf'].includes(ext)) continue;
                if (ent.name.endsWith('.b64')) continue;

                const normName = normalizeText(ent.name.replace(/\.[^.]+$/, ''));
                const normRel = normalizeText(rel);

                let score = 0;
                // Bonus direct si asset appartient à la chaîne
                if (payload.channelId && normRel.includes(normalizeText(payload.channelId))) {
                    score += 3;
                }
                for (const term of allTerms) {
                    if (normName === term) score += 10;
                    else if (normName.includes(term) || term.includes(normName)) score += 5;
                    else if (normRel.includes(term)) score += 2;
                }
                // Toujours proposer les curseurs main si interaction UI / SaaS / app
                if (/Icones\/(openhand|closedhand|pointinghand)/i.test(rel) && /curseur|clic|ui|saas|app|dashboard|site|web/i.test(normQuery)) {
                    score += 4;
                }
                // Toujours proposer les modèles 3D si 3D détecté
                if (rel.startsWith('3D/') && (ext === '.glb' || ext === '.gltf') && /3d|objet|camera|chaise|studio/i.test(normQuery)) {
                    score += 4;
                }

                if (score > 0 && !seenRel.has(rel)) {
                    seenRel.add(rel);
                    matched.push({
                        rel,
                        url: `${assetPrefix}/${rel}`,
                        name: ent.name,
                        folder: rel.split('/')[0],
                        ext,
                        score
                    });
                }
            }
        }
    };

    walk(assetsRoot, '');

    // Trier par pertinence et limiter pour garder un prompt propre
    matched.sort((a, b) => b.score - a.score);
    const topMatched = matched.slice(0, 18);

    // Ajouter les assets explicitement uploadés par l'utilisateur
    const userAssets = Array.isArray(payload.userUploadedAssets) ? payload.userUploadedAssets : [];
    const formattedLines = [];

    userAssets.forEach(u => {
        const cleanUrl = u.relativePath ? `${assetPrefix}/${u.relativePath.replace(/^01_Assets[\\/]/i, '')}` : (u.url || '');
        if (cleanUrl) {
            formattedLines.push(`- [UPLOAD UTILISATEUR - PRIORITÉ 1] (${u.category || 'Media'}) "${u.name || path.basename(cleanUrl)}" : "${cleanUrl}"`);
        }
    });

    topMatched.forEach(m => {
        formattedLines.push(`- [ASSET LOCAL ${m.folder}] "${m.name}" : "${m.url}"`);
    });

    return {
        matchedAssets: topMatched,
        formattedLines
    };
}

/**
 * Lit uniquement le catalogue descriptif des scripts dans l'architecture du projet.
 * Les fichiers exécutables ne sont jamais ouverts pour construire ce catalogue.
 */
function loadProjectScriptCatalog() {
    const architecturePath = path.join(ROOT_DIR, '.agents', 'rules', '01-project-architecture.md');
    if (!fs.existsSync(architecturePath)) {
        throw new Error('Catalogue des scripts introuvable : .agents/rules/01-project-architecture.md');
    }

    const lines = fs.readFileSync(architecturePath, 'utf8').split(/\r?\n/);
    const start = lines.findIndex(line => /├──\s+07_Scripts\//.test(line));
    if (start < 0) throw new Error('Le catalogue du dossier 07_Scripts est absent de 01-project-architecture.md.');

    const scripts = [];
    for (let i = start + 1; i < lines.length; i++) {
        const line = lines[i];
        if (/^[├└]──\s+08_Rendus\//.test(line.trim())) break;
        const match = line.match(/^\s*│\s+[├└]──\s+([^\s#]+)\s*#\s*(.*?)\s*$/);
        if (!match || !/\.(?:cjs|js|py)$/i.test(match[1])) continue;
        scripts.push({ file: match[1], description: match[2].trim() });
    }

    if (scripts.length === 0) throw new Error('Aucun script documenté dans 01-project-architecture.md.');
    return scripts;
}

function httpGetJson(url, timeoutMs = 5500) {
    return new Promise((resolve) => {
        try {
            const req = https.get(url, {
                headers: {
                    'User-Agent': 'MarvidFlowStudio/1.0 (+http://localhost:3000)',
                    'Accept': 'application/json'
                },
                timeout: timeoutMs
            }, (res) => {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    return httpGetJson(res.headers.location, timeoutMs).then(resolve);
                }
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    res.resume();
                    return resolve(null);
                }
                let body = '';
                res.on('data', c => body += c);
                res.on('end', () => {
                    try { resolve(JSON.parse(body)); } catch (_) { resolve(null); }
                });
            });
            req.on('timeout', () => { req.destroy(); resolve(null); });
            req.on('error', () => resolve(null));
        } catch (_) {
            resolve(null);
        }
    });
}

/**
 * Grounding Google Search via Gemini API (si google_api_key configurée)
 */
function geminiGoogleSearch(queryText, apiKey, model = 'gemini-2.5-flash') {
    return new Promise((resolve) => {
        if (!apiKey) return resolve(null);
        const postData = JSON.stringify({
            contents: [{
                role: 'user',
                parts: [{
                    text: `Effectue une recherche web factuelle et concise (en français) pour ce sujet de vidéo : "${queryText}".
Donne uniquement des faits vérifiés et datés (dates exactes, équipes/personnes/entreprises réelles, chiffres clés, contexte actuel, noms officiels). Ne rien inventer si non trouvé.`
                }]
            }],
            tools: [{ google_search: {} }]
        });

        const req = https.request({
            hostname: 'generativelanguage.googleapis.com',
            path: `/v1beta/models/${model}:generateContent?key=${apiKey}`,
            method: 'POST',
            family: 4,
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(postData)
            },
            timeout: 12000
        }, (res) => {
            let body = '';
            res.on('data', c => body += c);
            res.on('end', () => {
                if (res.statusCode < 200 || res.statusCode >= 300) return resolve(null);
                try {
                    const data = JSON.parse(body);
                    const candidate = data.candidates?.[0];
                    const txt = candidate?.content?.parts?.map(p => p.text).filter(Boolean).join('\n') || '';
                    const chunks = candidate?.groundingMetadata?.groundingChunks || [];
                    const sources = chunks
                        .map(ch => ch.web?.title ? `${ch.web.title} (${ch.web.uri || ''})` : '')
                        .filter(Boolean)
                        .slice(0, 5);
                    if (!txt) return resolve(null);
                    resolve({ text: txt.trim(), sources });
                } catch (_) {
                    resolve(null);
                }
            });
        });
        req.on('timeout', () => { req.destroy(); resolve(null); });
        req.on('error', () => resolve(null));
        req.write(postData);
        req.end();
    });
}

/**
 * 3. Recherche Web réelle avant génération du storyboard et des scènes
 */
async function performWebResearch(prompt = '', customScript = '', config = null) {
    const cfg = config || loadApiConfigSafe();
    const rawText = `${prompt} ${customScript}`.trim();
    const norm = normalizeText(rawText);

    if (!rawText || rawText.length < 4) {
        return { performed: false, summary: '', facts: [], sources: [] };
    }

    // Construire une requête de recherche propre (retirer les mots de commande vidéo)
    const cmdNoise = /\b(cree|creer|creez|fais|faire|moi|une|video|animation|de|du|des|environs|environ|secondes?|secs?|fait|fais|vrai|vraies?|recherches?|utilise|logos?|images?|pas|besoin|voix|musique|juste|effets?|sonores?|pour)\b/gi;
    const searchTopic = rawText
        .replace(cmdNoise, ' ')
        .replace(/\b\d+\s*s\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim() || rawText.slice(0, 80);

    const facts = [];
    const sources = [];
    const tasks = [];

    // A. Gemini Google Search Grounding (source primaire la plus riche si clé disponible)
    const googleKey = (cfg.google_api_key || process.env.GOOGLE_API_KEY || '').trim();
    if (googleKey) {
        tasks.push((async () => {
            let res = await geminiGoogleSearch(rawText, googleKey, 'gemini-2.5-flash');
            if (!res) res = await geminiGoogleSearch(rawText, googleKey, cfg.gemini_model || 'gemini-2.0-flash');
            if (res && res.text) {
                facts.push(`[Recherche Google Live]\n${res.text.slice(0, 1400)}`);
                if (Array.isArray(res.sources)) sources.push(...res.sources);
            }
        })());
    }

    // B. TheSportsDB Public API (si football / match / classico détecté)
    if (/\b(clasico|classico|real madrid|barca|barcelona|psg|ligue des champions|champions league|football|match|premier league|liga|serie a|bundesliga)\b/i.test(norm)) {
        tasks.push((async () => {
            const eventQuery = /clasico|classico/i.test(norm)
                ? 'Real Madrid vs Barcelona'
                : searchTopic.split(' ').slice(0, 4).join(' ');
            const tsdb = await httpGetJson(`https://www.thesportsdb.com/api/v1/json/3/searchevents.php?e=${encodeURIComponent(eventQuery)}`);
            const events = Array.isArray(tsdb?.event) ? tsdb.event : [];
            if (events.length > 0) {
                const topEvents = events.slice(0, 3).map(ev =>
                    `${ev.strEvent} (${ev.strLeague || 'Football'}) — Date: ${ev.dateEvent || '?'}${ev.strTime ? ' ' + ev.strTime.slice(0, 5) + ' UTC' : ''} — Stade: ${ev.strVenue || '?'} ${ev.intHomeScore !== null ? `(Score: ${ev.intHomeScore}-${ev.intAwayScore})` : '(À venir)'}`
                );
                facts.push(`[Données Matchs TheSportsDB]\n${topEvents.join('\n')}`);
                sources.push('TheSportsDB API');
            }
        })());
    }

    // C. Wikipedia FR + DuckDuckGo Instant Answer (rapide et gratuit)
    tasks.push((async () => {
        const wikiSearch = await httpGetJson(`https://fr.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(searchTopic.slice(0, 60))}&limit=2&format=json`);
        if (Array.isArray(wikiSearch) && Array.isArray(wikiSearch[1]) && wikiSearch[1][0]) {
            const title = wikiSearch[1][0];
            const summary = await httpGetJson(`https://fr.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`);
            if (summary && summary.extract) {
                facts.push(`[Wikipedia: ${summary.title}]\n${summary.extract.slice(0, 600)}`);
                if (summary.content_urls?.desktop?.page) sources.push(summary.content_urls.desktop.page);
            }
        }
    })());

    tasks.push((async () => {
        const ddg = await httpGetJson(`https://api.duckduckgo.com/?q=${encodeURIComponent(searchTopic.slice(0, 80))}&format=json&no_html=1&skip_disambig=1`);
        if (ddg && ddg.AbstractText) {
            facts.push(`[DuckDuckGo: ${ddg.Heading || searchTopic}]\n${ddg.AbstractText.slice(0, 500)}`);
            if (ddg.AbstractURL) sources.push(ddg.AbstractURL);
        }
    })());

    await Promise.allSettled(tasks);

    const uniqueSources = [...new Set(sources)].slice(0, 6);
    const summary = facts.join('\n\n').slice(0, 2200);

    return {
        performed: true,
        query: searchTopic,
        hasResults: facts.length > 0,
        summary,
        facts,
        sources: uniqueSources
    };
}

module.exports = {
    normalizeText,
    resolveAudioRequirements,
    loadCondensedRulesAndSkills,
    loadProjectScriptCatalog,
    scanRelevantLocalAssets,
    performWebResearch
};
