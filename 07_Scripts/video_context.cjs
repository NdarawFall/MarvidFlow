/**
 * 07_Scripts/video_context.cjs
 * Contexte unifié de création vidéo MarvidFlow :
 *  1. Chargement condensé et fidèle des Règles (.agents/rules/) & Skills (.agents/skills/, 00_Skills/)
 *  2. Scan intelligent des Assets locaux réels (01_Assets/, 02_Composants/, 06_Templates/)
 *  3. Recherche Web réelle (Tavily + Gemini Google Search Grounding + TheSportsDB pour le football)
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { fileURLToPath } = require('url');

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

function userRequestsThreeD(...userInputs) {
    const text = normalizeText(userInputs.filter(Boolean).join(' '));
    const terms = /\b(?:3d|three\s*\.?\s*js|glb|gltf|tridimensionnel(?:le)?s?|trois dimensions)\b/i;
    return text.split(/[.!?;,\n]+/).some(clause => {
        if (!terms.test(clause)) return false;
        if (/\b(?:sans|pas|aucun(?:e)?|evite(?:r)?|interdit|non|without|no|not|avoid|dont)\b/i.test(clause)) return false;
        return true;
    });
}

function resolveAudioRequirements(audioSetup, prompt = '', voiceSource = '') {
    const normalizedPrompt = normalizeText(prompt);
    const normalizedSetup = ['none', 'voice_only', 'music_only', 'full_mix'].includes(audioSetup)
        ? audioSetup
        : 'none';
    const explicitlyNoVoice = String(voiceSource || '').toLowerCase() === 'none'
        || /\b(?:sans|pas de|aucune?|without|no)\s+(?:voix(?:\s+off)?|voice(?:\s*over)?|narration)\b/.test(normalizedPrompt);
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
    } catch (err) { return { __configLoadError: `Impossible de lire la configuration API : ${err.message}` }; }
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
function loadCondensedRulesAndSkills(prompt = '', customScript = '', payload = {}, options = { includeSkills: false }) {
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
- TEXTE : n'ajoute pas de slogan, de titre ou d'étiquette sans demande ou rôle narratif clair. Tout texte demandé doit rester lisible et contrasté.
- COULEURS : choisis une palette adaptée au sujet et au fond. La répartition 60/30/10 et les surfaces/cartes sont des options, pas une structure obligatoire.
- LOGOS & ASSETS : n'utilise un logo, portrait, image ou modèle que si le sujet du fichier correspond à la scène. Le fait qu'un fichier soit présent ne constitue pas une raison de l'utiliser ; un logo ne doit jamais apparaître comme décoration ou signature par défaut.
- VARIÉTÉ : varie cadrages et animations seulement au service du brief. N'impose ni duel, statistiques, interface, carte, climax, zoom ou mouvement caméra à une scène qui ne les demande pas.
- ANIMATIONS & CAMÉRA : chaque mouvement doit servir l'action et être piloté par la timeline maîtresse. Utiliser le #cameraRig et #cameraBlurFilter EXISTANTS du conteneur parent (NE JAMAIS recréer id="cameraRig" ou id="cameraBlurFilter" dans une scène).
- BRIEF 3D : toute demande 3D exige de vrais objets Three.js visibles, un WebGLRenderer et une mise à jour liée à la timeline. Un titre, une carte HTML ou un canvas vide ne sont jamais une scène 3D.
- ISOLATION DES SCÈNES & TIMELINE : #scene_1 visible à t=0s (JAMAIS !important sur #scene_1). Masquer les scènes terminées via tl.set('#scene_X', { visibility: 'hidden', opacity: 0, pointerEvents: 'none' }, tEnd). Ne JAMAIS redéclarer "const tl = ..." (tl est global).
- CONTRAT STUDIO (<video> & audio) : Toute balise <video> doit avoir data-start, data-end, data-duration, muted, loop, playsinline, preload="auto" et ne pas utiliser display:none (préférer visibility:hidden). Ne pas appeler video.play() en mode iframe.`);

    // Le storyboard ne reçoit que les règles produit et le catalogue descriptif.
    // Les fichiers de skills sont chargés intégralement après leur sélection.
    if (options.includeSkills === false) {
        return { text: sections.join('\n\n'), loadedSources };
    }

    // B. Skills de conception vidéo (Joseph Edit Skills + My_Skills)
    const josephPath = path.join(ROOT_DIR, '.agents', 'skills', 'Joseph_Edit_Skills', 'SKILL.md');
    if (!fs.existsSync(josephPath)) throw new Error('Le skill Joseph_Edit_Skills requis est absent du dossier de l’application.');
    loadedSources.push('Joseph_Edit_Skills');
    const josephRaw = fs.readFileSync(josephPath, 'utf8');
    sections.push(`=== SKILL: JOSEPH EDIT SKILLS (Direction Artistique) ===\n${condenseMarkdown(josephRaw, 1500)}`);

    const mySkillsDir = path.join(ROOT_DIR, '.agents', 'skills', 'My_Skills');
    const coreMySkills = ['Camera', 'design_composition', 'gsap_templates', 'text_animation', 'montage_storytelling'];
    if (userRequestsThreeD(prompt, customScript, payload.style, payload.template)) {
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

function loadProjectSkillCatalog() {
    const roots = [
        { dir: path.join(ROOT_DIR, '.agents', 'skills', 'My_Skills'), prefix: '' },
        { dir: path.join(ROOT_DIR, '.agents', 'skills', 'Joseph_Edit_Skills'), single: true, name: 'Joseph_Edit_Skills' }
    ];
    const catalog = [];
    for (const root of roots) {
        if (!fs.existsSync(root.dir)) continue;
        const entries = root.single ? [{ name: root.name }] : fs.readdirSync(root.dir, { withFileTypes: true }).filter(entry => entry.isDirectory());
        for (const entry of entries) {
            const name = entry.name;
            const file = path.join(root.dir, name, 'SKILL.md');
            const skillFile = root.single ? path.join(root.dir, 'SKILL.md') : file;
            if (!fs.existsSync(skillFile)) continue;
            const source = fs.readFileSync(skillFile, 'utf8');
            const description = source.match(/^description:\s*(.+)$/mi)?.[1]?.trim().replace(/^['"]|['"]$/g, '') || name;
            catalog.push({ name, description });
        }
    }
    return catalog.sort((a, b) => a.name.localeCompare(b.name));
}

function resolveProjectSkillFile(name) {
    const candidates = [
        path.join(ROOT_DIR, '.agents', 'skills', 'My_Skills', name, 'SKILL.md'),
        path.join(ROOT_DIR, '.agents', 'skills', name, 'SKILL.md')
    ];
    return candidates.find(file => fs.existsSync(file)) || null;
}

function readSkillBundle(skillName) {
    const entryFile = resolveProjectSkillFile(skillName);
    if (!entryFile) throw new Error(`Le skill demandé par le storyboard n’existe pas : ${skillName}/SKILL.md`);
    const skillRoot = path.dirname(entryFile);
    const visited = new Set();
    const documents = [];
    const visit = file => {
        const resolved = path.resolve(file);
        if (visited.has(resolved) || !resolved.startsWith(path.resolve(skillRoot) + path.sep)) return;
        visited.add(resolved);
        const source = fs.readFileSync(resolved, 'utf8');
        documents.push(`===== ${path.relative(skillRoot, resolved).replace(/\\/g, '/')} — TEXTE INTÉGRAL =====\n${source}`);
        const links = [...source.matchAll(/\[[^\]]*\]\(([^)]+\.md)(?:#[^)]*)?\)/gi)];
        for (const match of links) {
            const linkPath = match[1].split(/[?#]/)[0];
            if (!linkPath) continue;
            let target;
            try {
                target = /^file:\/\//i.test(linkPath)
                    ? fileURLToPath(new URL(linkPath))
                    : (/^[a-z]+:/i.test(linkPath) ? null : path.resolve(path.dirname(resolved), decodeURIComponent(linkPath)));
            } catch (_) { target = null; }
            if (!target) continue;
            target = path.resolve(target);
            if (target.startsWith(path.resolve(skillRoot) + path.sep) && fs.existsSync(target) && fs.statSync(target).isFile()) visit(target);
        }
    };
    visit(entryFile);
    return documents.join('\n\n');
}

function compactSkillMarkdown(source, maxChars = 2200) {
    let text = String(source || '')
        // Retirer le frontmatter YAML
        .replace(/^---[\s\S]*?---\s*/m, '')
        // Réduire les blocs de code longs pour ne garder que l'essentiel
        .replace(/```[\s\S]*?```/g, block => block.length > 420 ? `${block.slice(0, 320)}\n... [extrait condensé]\n\`\`\`` : block)
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (text.length <= maxChars) return text;
    const cut = text.lastIndexOf('\n', maxChars);
    return `${text.slice(0, cut > 400 ? cut : maxChars).trim()}\n... [skill condensé pour respecter le budget de contexte]`;
}

function loadRequestedSkillDirectives(skillNames = [], options = {}) {
    const compact = options.compact !== false;
    const maxPerSkill = Number(options.maxPerSkill) || 2200;
    const maxTotalChars = Number(options.maxTotalChars) || 10000;
    const names = [...new Set((Array.isArray(skillNames) ? skillNames : [])
        .map(item => typeof item === 'string' ? item : item?.name || item?.skill)
        .filter(name => typeof name === 'string' && name.trim())
        .map(name => name.trim()))];
    const catalog = loadProjectSkillCatalog();
    const byLower = new Map(catalog.map(skill => [skill.name.toLowerCase(), skill.name]));
    const sections = [];
    const resolvedNames = [];
    let totalChars = 0;
    for (const rawName of names) {
        if (!/^[a-zA-Z0-9_-]+$/.test(rawName)) {
            console.warn(`[Skills] Nom de skill invalide ignoré : ${rawName}`);
            continue;
        }
        const canonical = byLower.get(rawName.toLowerCase());
        if (!canonical) {
            console.warn(`[Skills] Skill absent du catalogue ignoré : ${rawName}`);
            continue;
        }
        if (resolvedNames.includes(canonical)) continue;
        resolvedNames.push(canonical);
        let content = '';
        if (compact) {
            const entryFile = resolveProjectSkillFile(canonical);
            if (!entryFile) continue;
            content = compactSkillMarkdown(fs.readFileSync(entryFile, 'utf8'), maxPerSkill);
        } else {
            content = readSkillBundle(canonical);
        }
        const section = `=== SKILL ROUTÉ : ${canonical} ===\n${content}`;
        if (compact && totalChars + section.length > maxTotalChars && sections.length > 0) {
            const remaining = maxTotalChars - totalChars;
            if (remaining > 500) {
                sections.push(`${section.slice(0, remaining).trim()}\n... [budget global atteint]`);
            }
            break;
        }
        totalChars += section.length;
        sections.push(section);
    }
    return { names: resolvedNames, text: sections.join('\n\n') };
}

/**
 * 2. Scanne 01_Assets/ pour retrouver les vrais assets locaux pertinents (logos, clubs, joueurs, icônes, vidéos, 3D, images)
 */
function scanRelevantLocalAssets(prompt = '', customScript = '', payload = {}, assetPrefix = '../01_Assets') {
    // Le nom de chaîne et le template ne décrivent pas le sujet de la vidéo.
    const rawQuery = `${prompt} ${customScript}`;
    const normQuery = normalizeText(rawQuery);
    const stopWords = new Set([
        'creer', 'cree', 'faire', 'fais', 'video', 'animation', 'motion', 'design', 'pour', 'avec',
        'dans', 'sur', 'une', 'des', 'les', 'par', 'fait', 'montre', 'annoncer', 'venir', 'environs',
        'environ', 'secondes', 'seconde', 'utilise', 'vrai', 'vraie', 'vrais', 'recherches', 'recherche',
        'assets', 'images', 'logos', 'logo', 'voix', 'musique', 'effets', 'sonores', 'juste', 'besoin',
        // Descripteurs de style ou de format : ils ne prouvent jamais qu'un
        // fichier générique est lié au sujet (ex. "3D" -> tout fichier .glb).
        '3d', 'style', 'motion', 'design', 'template', 'visuel', 'image', 'video',
        'route', 'marche', 'marcher', 'personnage', 'personage', 'foule', 'scene',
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
    if (/\breal madrid\b|\bmadrid\b|\bclasico\b|\bclassico\b/.test(normQuery)) {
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

                const nameTokens = new Set(normName.split(/[^a-z0-9]+/).filter(Boolean));
                // Seul le nom du fichier sert au rapprochement. Un mot vague
                // du brief ou le type 3D d'un fichier ne prouvent pas son sujet.
                const exactNameTerms = allTerms.filter(term => nameTokens.has(term));
                let score = exactNameTerms.length >= 2 ? 12 : exactNameTerms.length === 1 && exactNameTerms[0].length >= 6 ? 10 : 0;
                // Toujours proposer les curseurs main si interaction UI / SaaS / app
                if (/Icones\/(openhand|closedhand|pointinghand)/i.test(rel) && /curseur|clic|ui|saas|app|dashboard|site|web/i.test(normQuery)) {
                    score += 4;
                }
                if (score >= 10 && !seenRel.has(rel)) {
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
        const assetName = normalizeText(path.basename(u.name || u.relativePath || ''));
        const nameMatchesTopic = allTerms.some(term => term.length >= 4 && assetName.includes(term));
        // Un upload reste disponible pour le montage seulement si son nom
        // identifie le sujet. Le fournir à l'IA ne signifie pas l'imposer.
        if (!nameMatchesTopic) return;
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

async function httpGetJson(url, timeoutMs = 6500) {
    const response = await fetch(url, { headers: { 'User-Agent': 'MarvidFlowStudio/1.0', Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
    return response.json();
}

/**
 * Grounding Google Search via Gemini API (si google_api_key configurée)
 */
async function geminiGoogleSearch(queryText, apiKey, model = 'gemini-2.5-flash') {
        if (!apiKey) throw new Error('Clé Google absente');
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

        return await new Promise((resolve, reject) => { const req = https.request({
            hostname: 'generativelanguage.googleapis.com',
            path: `/v1beta/models/${model}:generateContent?key=${apiKey}`,
            method: 'POST',
            family: 4,
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(postData)
            },
            timeout: 8000
        }, (res) => {
            let body = '';
            res.on('data', c => body += c);
            res.on('end', () => {
                if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`Gemini HTTP ${res.statusCode}: ${body.slice(0, 300)}`));
                try {
                    const data = JSON.parse(body);
                    const candidate = data.candidates?.[0];
                    const txt = candidate?.content?.parts?.map(p => p.text).filter(Boolean).join('\n') || '';
                    const chunks = candidate?.groundingMetadata?.groundingChunks || [];
                    const sources = chunks
                        .map(ch => ch.web?.title ? `${ch.web.title} (${ch.web.uri || ''})` : '')
                        .filter(Boolean)
                        .slice(0, 5);
                    if (!txt) return reject(new Error('Gemini n’a renvoyé aucun contenu exploitable.'));
                    resolve({ text: txt.trim(), sources });
                } catch (err) {
                    reject(new Error(`Réponse Gemini invalide : ${err.message}`));
                }
            });
        });
        req.on('timeout', () => { req.destroy(); reject(new Error('Délai Gemini dépassé.')); });
        req.on('error', reject);
        req.write(postData);
        req.end();
    });
}

async function tavilySearch(query, apiKey, maxResults = 6) {
    if (!apiKey) throw new Error('Clé Tavily absente.');
    const response = await fetch('https://api.tavily.com/search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ api_key: apiKey, query, search_depth: 'basic', topic: 'general', max_results: maxResults, include_answer: false, include_raw_content: false })
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`Tavily HTTP ${response.status}: ${body.slice(0, 300)}`);
    let data;
    try { data = JSON.parse(body); } catch (_) { throw new Error('Tavily a renvoyé une réponse JSON invalide.'); }
    return (Array.isArray(data.results) ? data.results : []).map(item => ({ title: item.title || 'Source sans titre', url: item.url || '', content: item.content || '', publishedDate: item.published_date || '' })).filter(item => item.url && item.content);
}

async function testTavilySearch(apiKey) {
    try {
        if (!apiKey) return { success: false, error: 'Clé Tavily absente.' };
        await tavilySearch('MarvidFlow video research test', apiKey, 1);
        return { success: true, message: 'Connexion Tavily réussie.' };
    } catch (err) { return { success: false, error: String(err.message || err).replaceAll(apiKey, '[clé masquée]').slice(0, 300) }; }
}

/**
 * 3. Recherche Web réelle avant génération du storyboard et des scènes
 */
async function performWebResearch(prompt = '', customScript = '', config = null) {
    const cfg = config || loadApiConfigSafe();
    const rawText = `${prompt} ${customScript}`.trim();
    const norm = normalizeText(rawText);

    if (!rawText || rawText.length < 4) {
        return { performed: false, summary: '', facts: [], sources: [], providerStatus: [] };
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
    const providerStatus = [];
    if (cfg.__configLoadError) providerStatus.push({ provider: 'Configuration recherche', status: 'error', message: cfg.__configLoadError });

    // A. Gemini Google Search Grounding (source primaire la plus riche si clé disponible)
    const googleKey = (cfg.google_api_key || process.env.GOOGLE_API_KEY || '').trim();
    if (cfg.tavily_api_key || process.env.TAVILY_API_KEY) {
        try {
            const results = await tavilySearch(searchTopic, cfg.tavily_api_key || process.env.TAVILY_API_KEY);
            if (!results.length) providerStatus.push({ provider: 'Tavily', status: 'no_results', message: 'Recherche réussie, aucun résultat exploitable.' });
            else {
                providerStatus.push({ provider: 'Tavily', status: 'success', message: `${results.length} résultat(s) vérifiable(s).` });
                for (const item of results) {
                    facts.push(`[${item.title}${item.publishedDate ? ` — ${item.publishedDate}` : ''}]\n${item.content.slice(0, 800)}`);
                    sources.push(`${item.title} (${item.url})`);
                }
            }
        } catch (err) { providerStatus.push({ provider: 'Tavily', status: 'error', message: String(err.message || err).replaceAll(cfg.tavily_api_key || process.env.TAVILY_API_KEY, '[clé masquée]').slice(0, 300) }); }
    } else providerStatus.push({ provider: 'Tavily', status: 'skipped', message: 'Aucune clé Tavily configurée.' });

    if (googleKey && facts.length === 0) {
        try {
            const res = await geminiGoogleSearch(searchTopic, googleKey, cfg.gemini_model || 'gemini-3.5-flash-lite');
            facts.push(`[Recherche Google Live]\n${res.text.slice(0, 1400)}`);
            if (Array.isArray(res.sources)) sources.push(...res.sources);
            providerStatus.push({ provider: 'Gemini Google Search', status: 'success', message: `${res.sources.length} source(s) citées.` });
        } catch (err) { providerStatus.push({ provider: 'Gemini Google Search', status: 'error', message: String(err.message || err).replaceAll(googleKey, '[clé masquée]').slice(0, 300) }); }
    } else if (facts.length > 0) {
        providerStatus.push({ provider: 'Gemini Google Search', status: 'skipped', message: 'Ignoré : Tavily a déjà fourni des sources (quota Gemini préservé).' });
    } else {
        providerStatus.push({ provider: 'Gemini Google Search', status: 'skipped', message: 'Aucune clé Google configurée.' });
    }

    // B. TheSportsDB Public API (si football / match / classico détecté)
    if (/\b(clasico|classico|real madrid|barca|barcelona|psg|ligue des champions|champions league|football|match|premier league|liga|serie a|bundesliga)\b/i.test(norm)) {
        try {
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
            providerStatus.push({ provider: 'TheSportsDB', status: events.length ? 'success' : 'no_results', message: events.length ? `${events.length} événement(s) trouvé(s).` : 'Aucun événement correspondant.' });
        } catch (err) { providerStatus.push({ provider: 'TheSportsDB', status: 'error', message: err.message }); }
    }

    const uniqueSources = [...new Set(sources)].slice(0, 6);
    const summary = facts.join('\n\n').slice(0, 2200);

    return {
        performed: true,
        query: searchTopic,
        hasResults: facts.length > 0,
        summary,
        facts,
        sources: uniqueSources,
        providerStatus,
        errors: providerStatus.filter(p => p.status === 'error')
    };
}

module.exports = {
    normalizeText,
    userRequestsThreeD,
    resolveAudioRequirements,
    loadCondensedRulesAndSkills,
    loadProjectSkillCatalog,
    loadRequestedSkillDirectives,
    readSkillBundle,
    loadProjectScriptCatalog,
    scanRelevantLocalAssets,
    performWebResearch,
    testTavilySearch
};
