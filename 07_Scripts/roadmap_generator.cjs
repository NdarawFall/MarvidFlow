/**
 * 07_Scripts/roadmap_generator.cjs
 * Générateur et Gestionnaire de la Feuille de Route Unique MarvidFlow (Production IA)
 * 
 * RÈGLE D'OR : Un seul fichier unique "09_Pages/feuille_de_route.md".
 * 1. Regroupe Prompt + Script (ou génère le script si nécessaire), Config Vidéo complète, Moteur IA choisi,
 *    Règles & Skills du projet, Assets locaux réels et Recherche Web en direct.
 * 2. Visualisation et édition directe dans le modal par l'utilisateur avant validation.
 * 3. Validation par l'utilisateur -> transmission intégrale au pipeline de création puis réinitialisation.
 */

const fs = require('fs');
const path = require('path');
const { callAiKomboWithMeta } = require('./ai_kombo.cjs');
const {
    loadCondensedRulesAndSkills,
    loadProjectScriptCatalog,
    loadProjectSkillCatalog,
    loadRequestedSkillDirectives,
    scanRelevantLocalAssets,
    performWebResearch,
    resolveAudioRequirements,
    userRequestsThreeD
} = require('./video_context.cjs');

const ROOT_DIR = path.resolve(__dirname, '..');
const ROADMAP_PATH = path.join(ROOT_DIR, '09_Pages', 'feuille_de_route.md');

function normalizeScript(aiResponse, scriptText) {
    const source = String(scriptText || '').replace(/\[?\s*\d{1,2}:\d{2}(?:\s*(?:-|à|to)\s*\d{1,2}:\d{2})?\s*\]?/gi, ' ');
    const narration = (Array.isArray(aiResponse.moments) ? aiResponse.moments : (aiResponse.scenes || []))
        .map(part => part.narration_text || part.voice_over || part.voiceover || part.text || '')
        .join(' ');
    const normalize = text => String(text).toLocaleLowerCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
    const expected = normalize(source);
    return !expected || normalize(narration).includes(expected);
}

/**
 * Transforme la structure générée par l'IA (JSON) en Markdown soigné et lisible
 */
function formatAiRoadmapToMarkdown(aiData, payload, extra = {}) {
    const prompt = payload.prompt || 'Sujet Vidéo';
    const format = payload.format || aiData.format || '16:9';
    const style = payload.style || payload.template || aiData.style || 'none';
    const audioSetup = payload.audioSetup || 'none';
    const { hasVoice, hasMusic, hasSfx } = resolveAudioRequirements(audioSetup, prompt);
    const showSubtitles = Boolean(payload.subtitles) && hasVoice;
    const nowStr = new Date().toLocaleString('fr-FR', { timeZone: 'UTC', dateStyle: 'full', timeStyle: 'medium' });

    const title = aiData.project_title || aiData.title || `${prompt.slice(0, 60)}`;
    const concept = aiData.concept_summary || aiData.concept || aiData.pitch || `Concept créatif vidéo optimisé pour le format ${format}.`;

    const isSaas = (style === 'saas' || style === 'Saas_Motion_Design' || /saas|claude|chatgpt|app|logiciel|tech|api|ia\b/i.test(prompt));
    const isVox = (style === 'vox' || style === 'Story_vox_style' || /histoire|vox|guerre|siècle|archive/i.test(prompt));

    const visDir = aiData.visual_direction || {};
    let visualRules = Array.isArray(visDir.artistic_rules) ? visDir.artistic_rules : (Array.isArray(aiData.artistic_rules) ? aiData.artistic_rules : []);
    if (visualRules.length === 0) {
        visualRules = [
            'Respect strict des règles de composition MarvidFlow (zéro étiquette PowerPoint, zéro bouton factice, max 2 couleurs par titre)',
            'Hiérarchie visuelle 80/20 avec typographie nette et contrastée adaptée au fond',
            'Animations fluides GSAP en courbes en S avec entrées séquencées et dérive caméra continue',
            'Utilisation prioritaire des logos, visuels et assets réels vérifiés dans 01_Assets/'
        ];
    }
    const colorPalette = visDir.color_palette || aiData.color_palette || 'Dominante 60% Fond, Secondaire 30% Surfaces/Typo, Accent 10% Couleur signature';

    const rawMoments = Array.isArray(aiData.moments) ? aiData.moments : [];
    const videoStructure = aiData.video_structure || {};
    const assetStrategy = Array.isArray(aiData.asset_strategy) ? aiData.asset_strategy : [];
    const requiredSkills = (Array.isArray(aiData.required_skills) ? aiData.required_skills : [])
        .map(item => typeof item === 'string' ? { name: item, reason: '' } : item)
        .filter(item => item && (item.name || item.skill))
        .map(item => ({ name: String(item.name || item.skill).trim(), reason: String(item.reason || '').trim() }));
    const skillCatalog = extra.skillCatalog || [];
    const validSkillNames = new Set(skillCatalog.map(skill => skill.name));
    const invalidSkill = requiredSkills.find(skill => !validSkillNames.has(skill.name));
    if (invalidSkill) throw new Error(`Le storyboard demande un skill indisponible ou mal nommé : ${invalidSkill.name}.`);
    const moments = rawMoments.map((moment, index) => {
        const timeRange = String(moment.time_range || moment.timecode || '').trim();
        const parts = timeRange.split(/\s*(?:-|–|—|à)\s*/);
        const timeStart = Number.isFinite(Number(moment.start_sec)) ? Number(moment.start_sec) : parseFloat(parts[0]) || 0;
        const timeEnd = Number.isFinite(Number(moment.end_sec)) ? Number(moment.end_sec) : parseFloat(parts[1]) || timeStart + Number(moment.duration_sec || 4);
        return {
            id: String(moment.id || `M${index + 1}`),
            label: String(moment.label || moment.title || `Moment ${index + 1}`).trim(),
            timeStart,
            timeEnd,
            purpose: String(moment.purpose || moment.role || '').trim(),
            content: String(moment.content || moment.narration_text || moment.voice_over || '').trim(),
            voiceLine: hasVoice ? String(moment.narration_text || moment.voice_over || moment.voiceover || '').trim() : '',
            visualTreatment: String(moment.visual_treatment || moment.visual_approach || moment.visual || '').trim(),
            transition: String(moment.transition_to_next || moment.transition || '').trim(),
            skills: Array.isArray(moment.required_skills) ? moment.required_skills : []
        };
    });

    // Normalisation des scènes (durées organiques respectant la durée demandée)
    const rawScenes = Array.isArray(aiData.scenes) ? aiData.scenes : [];
    let currentTime = 0;
    const scenes = rawScenes.map((sc, idx) => {
        const id = sc.scene_number || sc.id || (idx + 1);
        let dur = parseFloat(sc.duration_sec || sc.duration || 4.0);
        if (isNaN(dur) || dur < 1.5 || dur > 15.0) dur = 4.0;
        const start = sc.timecode && sc.timecode.match(/[-–à]/)
            ? sc.timecode.split(/[-–à]/)[0].trim()
            : `${currentTime.toFixed(1)}s`;
        const end = sc.timecode && sc.timecode.match(/[-–à]/)
            ? sc.timecode.split(/[-–à]/)[1].trim()
            : `${(currentTime + dur).toFixed(1)}s`;
        currentTime += dur;

        const screenText = (sc.on_screen_text || sc.headline || '').trim();
        const visualDesc = (sc.visual_description || sc.visual || sc.visual_format || 'Composition cinématique dynamique').trim();
        const voiceText = hasVoice
            ? (sc.voice_over || sc.voiceover || sc.text || '').trim()
            : `(Sans voix off)${screenText ? ` — Texte écran : « ${screenText} »` : ''}`;

        if (hasVoice && !voiceText) {
            throw new Error(`Le storyboard IA ne fournit pas le texte de voix off pour la scène ${id}.`);
        }

        return {
            id,
            start,
            end,
            dur: `${dur.toFixed(1)}s`,
            format: sc.visual_format || sc.format || 'Scène Cinématique',
            visualDesc,
            screenText,
            voiceover: voiceText,
            animation: (sc.animation_active || sc.animation || 'Entrée fluide GSAP + mouvement caméra').trim(),
            broll: (sc.broll_suggestion || sc.broll || '').trim()
        };
    });

    // Normalisation des assets nécessaires
    const rawAssets = Array.isArray(aiData.assets_needed) ? aiData.assets_needed : (Array.isArray(aiData.stickers) ? aiData.stickers : []);
    const assets = rawAssets.map((ast, idx) => {
        if (typeof ast === 'string') {
            return {
                role: `Élément Visuel ${idx + 1}`,
                desc: ast,
                integration: 'Intégration animée et harmonieuse dans la scène.'
            };
        }
        return {
            role: ast.role || `Élément Visuel ${idx + 1}`,
            desc: ast.visual_description || ast.desc || ast.prompt || `${prompt} élément graphique`,
            integration: ast.integration || ast.usage || 'Apparition fluide synchronisée.'
        };
    });

    const catalogFiles = new Map((extra.scriptCatalog || []).map(script => [script.file, script.description]));
    const requiredScripts = (Array.isArray(aiData.required_scripts) ? aiData.required_scripts : [])
        .map(item => typeof item === 'string' ? { file: item, reason: '' } : item)
        .filter(item => item && catalogFiles.has(item.file))
        .filter((item, idx, all) => all.findIndex(candidate => candidate.file === item.file) === idx)
        .map(item => ({
            file: item.file,
            description: catalogFiles.get(item.file),
            reason: String(item.reason || '').trim()
        }));

    // Normalisation des B-Rolls
    const rawBrolls = Array.isArray(aiData.brolls_needed) ? aiData.brolls_needed : (Array.isArray(aiData.brolls) ? aiData.brolls : []);
    const brolls = rawBrolls.map((br, idx) => {
        if (typeof br === 'string') {
            return { plan: `Plan ${idx + 1}`, query: br, desc: br };
        }
        return {
            plan: br.plan || (br.scene_number ? `Plan ${br.scene_number}` : `Plan ${idx + 1}`),
            query: br.search_query || br.query || br.keywords || '',
            desc: br.description || br.desc || 'Séquence vidéo d\'ambiance.'
        };
    }).filter(b => b.query || b.desc);

    // Normalisation sound design selon la vraie configuration audio
    const snd = aiData.sound_design || {};
    let musicGenre = 'Aucune musique (désactivée dans la configuration)';
    if (hasMusic) {
        musicGenre = snd.music_genre || snd.musicMood || 'Musique instrumentale sur-mesure adaptée au thème';
    }
    let mixConfig = 'Vidéo muette (aucune piste audio)';
    if (hasVoice && hasMusic) mixConfig = 'Voix off normalisée -14 LUFS + Ducking musique -18 dB + SFX calibrés';
    else if (hasVoice) mixConfig = 'Voix off pure normalisée -14 LUFS (sans musique)';
    else if (hasMusic) mixConfig = 'Musique instrumentale -16 LUFS + fondu de sortie 2.2s (sans voix off)';
    else if (hasSfx) mixConfig = 'Effets sonores (SFX) uniquement, sans voix off ni musique';

    const sfxArr = hasSfx
        ? (Array.isArray(snd.sound_effects) && snd.sound_effects.length ? snd.sound_effects : ['Whoosh transition', 'Impact clé'])
        : [];

    const soundDesign = {
        musicGenre,
        mixConfig,
        sfx: sfxArr
    };

    return renderMarkdownDocument({
        title,
        concept,
        prompt,
        style,
        format,
        audioSetup,
        hasVoice,
        hasMusic,
        hasSfx,
        showSubtitles,
        nowStr,
        visualRules,
        colorPalette,
        moments,
        videoStructure,
        assetStrategy,
        requiredSkills,
        scenes,
        assets,
        requiredScripts,
        brolls,
        soundDesign,
        payload: payload || {},
        visDir: visDir || {},
        isSaas,
        isVox,
        researchBrief: extra.researchBrief || null,
        localAssets: extra.localAssets || [],
        engineUsed: extra.engineUsed || ''
    });
}

/**
 * Assemblage final du document Markdown de la feuille de route
 */
function renderMarkdownDocument(params) {
    const {
        title,
        concept,
        prompt,
        style,
        format,
        audioSetup,
        hasVoice,
        hasMusic,
        hasSfx,
        showSubtitles,
        nowStr,
        visualRules,
        colorPalette,
        moments = [],
        videoStructure = {},
        assetStrategy = [],
        requiredSkills = [],
        scenes,
        assets = [],
        requiredScripts = [],
        brolls = [],
        soundDesign,
        payload = {},
        visDir = {},
        researchBrief = null,
        localAssets = [],
        engineUsed = ''
    } = params;

    let totalDurationSec = 0;
    totalDurationSec = moments.length
        ? Math.max(...moments.map(moment => Number(moment.timeEnd) || 0))
        : scenes.reduce((sum, scene) => sum + (parseFloat(scene.dur) || 4.0), 0);
    totalDurationSec = Math.max(4, Math.round(totalDurationSec));

    const thirdColHeader = hasVoice ? 'Narration Voix Off & Visuel' : 'Action Visuelle & Texte Écran';
    let scenesTable = `| N° | Timecode | Durée | Format Visuel | ${thirdColHeader} | Animation Active |\n`;
    scenesTable += `| :--- | :--- | :---: | :--- | :--- | :--- |\n`;

    scenes.forEach(sc => {
        const detailText = hasVoice
            ? `${sc.voiceover}${sc.visualDesc ? ` — *Visuel : ${sc.visualDesc}*` : ''}`
            : `${sc.visualDesc || sc.format}${sc.screenText ? ` (**Texte écran** : « ${sc.screenText} »)` : ''}`;
        scenesTable += `| **${sc.id}** | \`${sc.start} - ${sc.end}\` | **${sc.dur}** | **${sc.format.replace(/\|/g, '-')}** | ${detailText.replace(/\|/g, '-').replace(/\n/g, ' ')} | \`${sc.animation.replace(/\|/g, '-')}\` |\n`;
    });

    let momentsTable = `| Moment | Temps indicatif | Intention | Contenu / narration | Mise en scène visuelle | Raccord vers la suite |\n`;
    momentsTable += `| :--- | :---: | :--- | :--- | :--- | :--- |\n`;
    moments.forEach(moment => {
        const time = `${moment.timeStart.toFixed(1)}s – ${moment.timeEnd.toFixed(1)}s`;
        const content = hasVoice ? moment.voiceLine : moment.content;
        momentsTable += `| **${moment.id} · ${moment.label}** | \`${time}\` | ${moment.purpose || 'Progression selon le brief'} | ${content || '—'} | ${moment.visualTreatment || 'Mise en scène adaptée au contenu'} | ${moment.transition || 'À décider au montage selon le raccord'} |\n`;
    });

    let assetsBlock = '';
    if (assetStrategy.length > 0) {
        assetsBlock = assetStrategy.map(item => {
            const group = typeof item === 'string' ? item : (item.category || item.type || item.role || 'Ressource');
            const need = typeof item === 'string' ? '' : (item.need || item.targets || item.description || item.purpose || '');
            const policy = typeof item === 'string' ? '' : (item.resolution || item.policy || 'Rechercher d’abord une ressource locale pertinente, sinon utiliser le script spécialisé disponible.');
            return `- **${String(group).replace(/\|/g, '/')}**${need ? ` — ${String(need).replace(/\|/g, '/')}` : ''}${policy ? ` — ${String(policy).replace(/\|/g, '/')}` : ''}`;
        }).join('\n');
    } else if (assets.length > 0) {
        assetsBlock = assets.map((ast, idx) => `
#### ${idx + 1}. ${ast.role}
* **Description visuelle** : ${ast.desc}
* **Intégration dans la scène** : ${ast.integration}
`).join('\n');
    } else {
        assetsBlock = `* **Assets locaux & vectoriels** : Éléments graphiques et logos vérifiés dans \`01_Assets/\`.`;
    }

    if (localAssets.length > 0) {
        assetsBlock += `\n\n**Assets locaux déjà disponibles et détectés dans \`01_Assets/\` :**\n` +
            localAssets.slice(0, 10).map(a => `* \`${a.url}\` (${a.folder})`).join('\n');
    }

    const brollsBlock = brolls.length > 0
        ? brolls.map(br => `* **${br.plan}** : *${br.desc}*${br.query ? ` — Recherche : \`${br.query}\`` : ''}`).join('\n')
        : '* Aucun B-Roll externe requis (composition 100% motion design / assets locaux).';

    const scriptsBlock = requiredScripts.length > 0
        ? requiredScripts.map(script => `- \`${script.file}\` — ${script.description}${script.reason ? ` **Pourquoi :** ${script.reason}` : ''}`).join('\n')
        : '* Aucun script utilitaire dédié nécessaire ; la composition utilise le moteur principal de création vidéo.';

    const skillsBlock = requiredSkills.length > 0
        ? requiredSkills.map(skill => `- \`${skill.name}\`${skill.reason ? ` — ${skill.reason}` : ''}`).join('\n')
        : '* Skills de base chargés automatiquement ; aucun skill spécialisé supplémentaire requis.';

    const rulesBlock = visualRules.map((r, idx) => `${idx + 1}. **${r}**`).join('\n');
    const sfxList = soundDesign.sfx.length > 0
        ? soundDesign.sfx.map(x => `\`${x}\``).join(', ')
        : 'Aucun (selon configuration audio)';

    // Description et choix du fond d'écran
    const isUserBgFree = (!payload.backgroundType || payload.backgroundType === 'auto' || payload.backgroundType === 'libre' || payload.backgroundType === 'ai');
    let userBgDescription = 'Décision IA (Libre)';
    if (isUserBgFree) {
        if (visDir.background_choice && visDir.background_css) {
            userBgDescription = `Libre (Choix IA : ${visDir.background_choice} — CSS: ${visDir.background_css})`;
        } else if (visDir.background_css) {
            userBgDescription = `Libre (Choix IA — CSS: ${visDir.background_css})`;
        }
    } else if (payload.backgroundType === 'white') {
        userBgDescription = 'Fond blanc épuré (#ffffff)';
    } else if (payload.backgroundType === 'black') {
        userBgDescription = 'Fond noir profond (#000000)';
    } else if (payload.backgroundType === 'solid') {
        userBgDescription = `Fond uni (${payload.backgroundColor || '#111827'})`;
    } else if (payload.backgroundType === 'gradient') {
        const colors = Array.isArray(payload.gradientColors) && payload.gradientColors.length > 0
            ? payload.gradientColors.join(' vers ')
            : 'Dégradé personnalisé';
        userBgDescription = `Dégradé personnalisé : ${colors} (CSS: ${payload.backgroundGradient || 'linear-gradient'})`;
    }

    const voiceInfo = hasVoice
        ? `${(payload.voiceEngine || payload.voiceSource || 'edge').toUpperCase()}${payload.voiceName ? ` (${payload.voiceName})` : ''}`
        : 'Désactivée';

    const subtitlesInfo = showSubtitles
        ? `Activés (${payload.subtitleType || 'type-wordbyword'}, police ${payload.subtitleCustomFont || payload.subtitleFont || 'Poppins'})`
        : 'Désactivés';

    const channelInfo = payload.channelBrandKit?.name
        ? `${payload.channelBrandKit.name} (${payload.channelBrandKit.platform || 'Chaîne'}, accent ${payload.channelBrandKit.colorPrimary || '#ffffff'})`
        : (payload.channelId || 'Aucune (Vidéo autonome)');

    const providerReport = researchBrief?.providerStatus?.length
        ? `\n\n**État des fournisseurs** :\n${researchBrief.providerStatus.map(p => `- ${p.provider} — ${p.status}: ${p.message}`).join('\n')}` : '';
    const researchBlock = (researchBrief && researchBrief.hasResults)
        ? `\n---\n\n## 🔍 Recherche web vérifiée\n${researchBrief.summary}\n${researchBrief.sources?.length ? `\n* **Sources** : ${researchBrief.sources.join(' • ')}` : ''}${providerReport}\n`
        : `\n---\n\n## 🔍 Recherche web\nAucune source exploitable n’a été obtenue. Cela ne bloque pas la création : conserve le sujet, l’angle, la structure et la direction demandés. Évite uniquement d’affirmer comme certains des chiffres, dates, citations ou faits précis non vérifiés ; poursuis le storyboard avec les éléments disponibles.${providerReport}\n`;

    return `# 📋 FEUILLE DE ROUTE DE PRODUCTION IA — MARVIDFLOW
> **Document de cadrage unique généré par l'IA avant toute mise en production.**
> *Généré le : ${nowStr} (UTC)*${engineUsed ? ` • *Moteur : ${engineUsed}*` : ''}  
> *Fichier unique : \`09_Pages/feuille_de_route.md\` — Modifiable directement par l'utilisateur.*

---

## 🎯 1. Spécifications Générales & Configuration Vidéo
* **Titre du Projet** : **${title}**
* **Sujet & Prompt** : « ${prompt} »
* **Concept & Vision** : ${concept}
* **Chaîne / Destination** : ${channelInfo}
* **Style / Template** : **${String(style).toUpperCase()}**
* **Format & Ratio** : \`${format}\`
* **Arrière-plan & Fond Vidéo** : \`${userBgDescription}\`
* **Configuration Audio** : \`${audioSetup}\` (${soundDesign.mixConfig})
* **Voix Off** : ${voiceInfo}
* **Sous-titres** : ${subtitlesInfo}
* **Durée Totale Estimée** : **${totalDurationSec}s** (${Math.floor(totalDurationSec / 60)} min ${totalDurationSec % 60}s)
* **Nombre de moments directeurs** : **${moments.length || scenes.length}**
${researchBlock}
---

## 🎨 2. Direction Artistique & Palette Visuelle
${rulesBlock}
* **Palette Chromatique 60/30/10** : ${colorPalette}

---

## 🎬 3. Structure et moments directeurs
* **Organisation** : ${videoStructure.type || videoStructure.organization || 'Déterminée par le brief'}
* **Pourquoi cette structure** : ${videoStructure.reason || 'Elle suit la demande et le script fourni.'}
* **Traitement du script** : ${videoStructure.script_handling || (hasVoice ? 'Les images suivent le passage narré.' : 'Sans voix off : définir d’abord ce qui doit être montré, puis son animation.')}

${moments.length ? momentsTable : scenesTable}

---

## 🖼️ 4. Assets, Logos & Composants Graphiques Requis
${assetsBlock}

---

## 🧰 5. Scripts du projet à mobiliser
${scriptsBlock}

---

## 🧭 6. Skills routés et garde-fous obligatoires
${skillsBlock}

---

## 📹 7. B-Rolls & Séquences Vidéos Requises
${brollsBlock}

---

## 🔊 8. Conception Sonore
* **Musique** : ${hasMusic ? soundDesign.musicGenre : 'Aucune musique'}
* **Mixage & Normalisation** : ${soundDesign.mixConfig}
* **Effets Sonores (SFX)** : ${sfxList}

---

## ✅ 9. Validation & Mise en Production
* Vous pouvez modifier directement ce texte ou ajuster les scènes et timecodes ci-dessus.
* Cliquez sur **« Valider et Lancer la Production 🚀 »** pour démarrer l'assemblage.
`;
}

/**
 * Extrait proprement une valeur CSS valide depuis une chaîne
 */
function extractCssValue(str) {
    if (!str || typeof str !== 'string') return '#090d16';
    const trimmed = str.trim();
    const cssPrefixMatch = trimmed.match(/CSS:\s*([^`*\n]+)/i);
    let candidate = cssPrefixMatch ? cssPrefixMatch[1].trim() : trimmed;
    const gradMatch = candidate.match(/(?:linear|radial)-gradient\([\s\S]+?\)(?=\s*(?:\)|$|;|\n))/i)
                   || candidate.match(/(?:linear|radial)-gradient\([\s\S]+/i);
    if (gradMatch) {
        let grad = gradMatch[0].trim().replace(/[`*]/g, '').trim();
        let open = (grad.match(/\(/g) || []).length;
        let close = (grad.match(/\)/g) || []).length;
        while (close > open && grad.endsWith(')')) {
            grad = grad.slice(0, -1).trim();
            close--;
        }
        while (close < open) {
            grad += ')';
            close++;
        }
        return grad;
    }
    const hexMatch = candidate.match(/#[0-9a-fA-F]{3,8}/);
    if (hexMatch) return hexMatch[0];
    const rgbMatch = candidate.match(/rgba?\([^)]+\)/i);
    if (rgbMatch) return rgbMatch[0];
    return candidate.replace(/[`*]/g, '').trim();
}

/**
 * Décode et analyse le document Markdown de la feuille de route pour le transmettre au moteur vidéo
 */
function parseRoadmapMarkdown(md) {
    if (!md || typeof md !== 'string' || md.length < 50) return null;

    const result = {
        title: '',
        prompt: '',
        concept: '',
        style: '',
        format: '16:9',
        audioSetup: 'none',
        targetDuration: 20,
        theme: {
            primaryColor: '#090d16',
            secondaryColor: '#1e293b',
            accentColor: '#f59e0b',
            fontTitle: 'Outfit',
            fontBody: 'Inter'
        },
        scenes: [],
        moments: [],
        requiredSkills: [],
        videoStructure: {},
        requiredScripts: [],
        stickers: [],
        brolls: [],
        soundDesign: {}
    };

    const titleMatch = md.match(/\*\s*\*\*Titre du Projet\*\*\s*:\s*\*\*?([^\n*]+)\*\*?/i);
    if (titleMatch) result.title = titleMatch[1].trim();

    const promptMatch = md.match(/\*\s*\*\*Sujet & Prompt\*\*\s*:\s*[«"']?([^\n»"']+)[»"']?/i);
    if (promptMatch) result.prompt = promptMatch[1].trim();

    const conceptMatch = md.match(/\*\s*\*\*Concept & Vision\*\*\s*:\s*([^\n]+)/i);
    if (conceptMatch) result.concept = conceptMatch[1].trim();

    const styleMatch = md.match(/\*\s*\*\*Style(?:\s*\/\s*Template|\s*Artistique)\*\*\s*:\s*\*\*?([^\n*]+)\*\*?/i);
    if (styleMatch) result.style = styleMatch[1].trim().toLowerCase();

    const formatMatch = md.match(/\*\s*\*\*Format & Ratio\*\*\s*:\s*`?([^\n`]+)`?/i);
    if (formatMatch) result.format = formatMatch[1].trim();

    const audioMatch = md.match(/\*\s*\*\*Configuration Audio\*\*\s*:\s*`?([a-z_]+)/i);
    if (audioMatch) result.audioSetup = audioMatch[1].trim();
    const hasVoice = resolveAudioRequirements(result.audioSetup, result.prompt).hasVoice;

    const bgMatch = md.match(/\*\s*\*\*Arrière-plan & Fond Vidéo\*\*\s*:\s*`?([^\n`]+)`?/i);
    if (bgMatch) {
        const rawBg = bgMatch[1].trim();
        const extractedCss = extractCssValue(rawBg);
        result.background = {
            global: extractedCss,
            description: rawBg
        };
    }

    const lines = md.split('\n');
    let insideScenesTable = false;
    let insideBrolls = false;
    let insideRequiredScripts = false;
    let insideMoments = false;
    let insideSkills = false;

    lines.forEach(line => {
        const trimmed = line.trim();
        if (trimmed.includes('Structure et moments directeurs')) {
            insideMoments = true;
            insideScenesTable = false;
            insideBrolls = false;
            insideRequiredScripts = false;
            insideSkills = false;
            return;
        }
        if (trimmed.includes('Skills routés et garde-fous')) {
            insideSkills = true;
            insideMoments = false;
            insideScenesTable = false;
            insideBrolls = false;
            insideRequiredScripts = false;
            return;
        }
        if (trimmed.includes('Découpage Séquentiel')) {
            insideScenesTable = true;
            insideBrolls = false;
            insideRequiredScripts = false;
            return;
        }
        if (trimmed.includes('Scripts du projet à mobiliser')) {
            insideScenesTable = false;
            insideBrolls = false;
            insideRequiredScripts = true;
            return;
        }
        if (trimmed.includes('B-Rolls & Séquences Vidéos')) {
            insideScenesTable = false;
            insideBrolls = true;
            insideRequiredScripts = false;
            return;
        }
        if ((insideScenesTable || insideBrolls || insideRequiredScripts || insideMoments || insideSkills) && trimmed.startsWith('## ')) {
            insideScenesTable = false;
            insideBrolls = false;
            insideRequiredScripts = false;
            insideMoments = false;
            insideSkills = false;
            return;
        }

        if (trimmed.startsWith('* **Organisation** :')) result.videoStructure.type = trimmed.split(':').slice(1).join(':').trim();
        if (trimmed.startsWith('* **Pourquoi cette structure** :')) result.videoStructure.reason = trimmed.split(':').slice(1).join(':').trim();
        if (trimmed.startsWith('* **Traitement du script** :')) result.videoStructure.script_handling = trimmed.split(':').slice(1).join(':').trim();

        if (insideSkills) {
            const skillMatch = trimmed.match(/^[-*]\s*`([^`]+)`\s*[—–:-]?\s*(.*)$/);
            if (skillMatch) result.requiredSkills.push({ name: skillMatch[1].trim(), reason: skillMatch[2].trim() });
        }

        if (insideRequiredScripts) {
            const scriptMatch = trimmed.match(/^[-*]\s*`([^`]+)`\s*[—–:-]\s*(.*)$/);
            if (scriptMatch) {
                result.requiredScripts.push({ file: scriptMatch[1].trim(), reason: scriptMatch[2].trim() });
            }
        }

        if (insideScenesTable && trimmed.startsWith('|') && trimmed.includes('|')) {
            const parts = trimmed.split('|').map(p => p.trim());
            if (parts.length >= 7 && /^\*\*(\d+)\*\*$/.test(parts[1])) {
                const id = parseInt(parts[1].replace(/\*/g, ''), 10);
                const tcStr = parts[2].replace(/[`\s]/g, '');
                const tcParts = tcStr.split(/[-–à]/);
                const timeStart = parseFloat(tcParts[0]) || 0;
                const timeEnd = parseFloat(tcParts[1]) || (timeStart + 4.0);
                const duration = Math.max(1.5, +(timeEnd - timeStart).toFixed(1));
                const visualFormat = parts[4].replace(/\*/g, '').trim();
                const col5 = parts[5].trim();
                const animation = parts[6].replace(/[`*]/g, '').trim();

                // Extraire texte écran si mentionné, sinon laisser l'IA décider un vrai titre court
                let screenText = '';
                const screenMatch = col5.match(/\*\*Texte écran\*\*\s*:\s*[«"']([^»"']+)[»"']/i);
                if (screenMatch) screenText = screenMatch[1].trim();

                const isNoVoice = /^\(Sans voix off\)/i.test(col5);
                const cleanVoice = isNoVoice
                    ? ''
                    : col5.replace(/\s*—\s*\*Visuel\s*:[\s\S]*$/i, '').trim();

                const visualDescMatch = col5.match(/\*Visuel\s*:\s*([^*]+)\*/i);
                const visualDesc = isNoVoice
                    ? col5.replace(/^\(Sans voix off\)\s*/i, '').trim()
                    : (visualDescMatch ? visualDescMatch[1].trim() : visualFormat);

                result.scenes.push({
                    id,
                    timeStart,
                    timeEnd,
                    duration,
                    visualFormat,
                    headline: screenText,
                    headlineAccent: '',
                    subtitle: '',
                    voiceLine: cleanVoice,
                    concept: `${visualFormat} — ${visualDesc} (Animation: ${animation})`,
                    animationActive: animation,
                    transitionOut: {
                        type: 'cut',
                        triggerElement: '',
                        description: 'Aucune transition décorative imposée ; privilégier une coupe franche si le récit ne justifie pas autre chose.'
                    }
                });
            }
        } else if (insideBrolls && trimmed.startsWith('* **')) {
            const qMatch = trimmed.match(/Recherche\s*:\s*`([^`]+)`/i);
            const dMatch = trimmed.match(/\*([^*]+)\*/);
            if (qMatch) {
                result.brolls.push({
                    query: qMatch[1].trim(),
                    description: dMatch ? dMatch[1].trim() : qMatch[1].trim()
                });
            }
        }
        if (insideMoments && trimmed.startsWith('|') && trimmed.includes('|')) {
            const parts = trimmed.split('|').map(part => part.trim());
            if (parts.length >= 7 && /^\*\*[^*]+ · [^*]+\*\*$/.test(parts[1])) {
                const identity = parts[1].replace(/^\*\*|\*\*$/g, '').split(' · ');
                const tc = parts[2].replace(/[\s`]/g, '').split(/[–-]/).map(Number);
                const timeStart = Number.isFinite(tc[0]) ? tc[0] : 0;
                const timeEnd = Number.isFinite(tc[1]) ? tc[1] : timeStart + 4;
                const voiceLine = hasVoice ? parts[4] : '';
                const moment = { id: identity[0], label: identity.slice(1).join(' · '), timeStart, timeEnd, duration: Math.max(1, timeEnd-timeStart), purpose: parts[3], content: parts[4], voiceLine, visualTreatment: parts[5], transition: parts[6] };
                result.moments.push(moment);
                result.scenes.push({ id: moment.id, timeStart, timeEnd, duration: moment.duration, visualFormat: moment.label, headline: '', voiceLine, concept: `${moment.purpose}. ${moment.content}. Mise en scène : ${moment.visualTreatment}.`, animationActive: moment.visualTreatment, transitionOut: { type: 'cut', description: moment.transition } });
            }
        }
    });

    if (result.scenes.length > 0) {
        result.targetDuration = result.scenes[result.scenes.length - 1].timeEnd;
        result.narration = result.scenes.map(s => s.voiceLine).filter(Boolean).join(' ');
    }

    const assetBlocks = [...md.matchAll(/####\s*\d+\.\s*([^\n]+)[\s\S]*?\*\*Description visuelle\*\*\s*:\s*([^\n]+)[\s\S]*?\*\*Intégration[^\n*]*\*\*\s*:\s*([^\n]+)/gi)];
    assetBlocks.forEach(ab => {
        result.stickers.push({
            role: ab[1].trim(),
            desc: ab[2].trim(),
            integration: ab[3].trim()
        });
    });

    const musicMatch = md.match(/\*\s*\*\*Musique\*\*\s*:\s*([^\n]+)/i);
    if (musicMatch) {
        result.soundDesign.musicGenre = musicMatch[1].trim();
    }

    return result;
}

/**
 * Génère la feuille de route complète via l'IA choisie + Skills + Règles + Assets locaux + Recherche Web
 */
async function generateRoadmap(payload) {
    const preferredAi = payload.preferredAi || 'kombo';
    const providerAffinity = payload.providerAffinity || null;
    const onProviderFailure = typeof payload.onProviderFailure === 'function' ? payload.onProviderFailure : null;
    const onProviderSuccess = typeof payload.onProviderSuccess === 'function' ? payload.onProviderSuccess : null;
    const promptText = (payload.prompt || 'Vidéo de présentation').trim();
    const styleText = payload.style || payload.template || 'none';
    const formatText = payload.format || '16:9';
    const scriptText = (payload.customScript || payload.script || '').trim();
    const explicitThreeD = userRequestsThreeD(promptText, scriptText, styleText);
    const hasCustomScript = Boolean(payload.hasCustomScript || scriptText.length > 0);
    const audioSetup = payload.audioSetup || 'none';
    const montageMode = payload.montageMode === 'simple' ? 'simple' : 'dynamic';
    const audioRequirements = resolveAudioRequirements(audioSetup, promptText, payload.voiceSource);
    const { hasVoice, hasMusic, hasSfx } = audioRequirements;
    const showSubtitles = Boolean(payload.subtitles) && hasVoice;

    // 1. Durée ciblée : priorité aux timestamps du script utilisateur, puis au prompt, sinon 18s
    let requestedDurationSec = 18;
    if (hasCustomScript) {
        const tsMatches = [...scriptText.matchAll(/\[?\s*(\d{1,2}):(\d{2})\s*(?:-|à|to)\s*(\d{1,2}):(\d{2})\s*\]?/gi)];
        if (tsMatches.length > 0) {
            const last = tsMatches[tsMatches.length - 1];
            const calc = (parseInt(last[3], 10) || 0) * 60 + (parseInt(last[4], 10) || 0);
            if (calc >= 4 && calc <= 180) requestedDurationSec = calc;
        }
    }
    const durMatch = promptText.match(/(\d+)\s*(?:secondes?|secs?|s)\b/i);
    if (durMatch) {
        const parsed = parseInt(durMatch[1], 10);
        if (parsed >= 4 && parsed <= 180) requestedDurationSec = parsed;
    }

    // 2. Exécution en parallèle : Recherche Web + Scan des Assets locaux + Chargement condensé Règles & Skills
    const skillsCtx = loadCondensedRulesAndSkills(promptText, scriptText, payload, { includeSkills: false });
    const skillCatalog = loadProjectSkillCatalog();
    const scriptCatalog = loadProjectScriptCatalog();
    const localAssets = scanRelevantLocalAssets(promptText, scriptText, payload, '../01_Assets');
    const researchBrief = payload.researchBrief?.performed
        ? payload.researchBrief
        : await performWebResearch(promptText, scriptText);

    // Première passe peu coûteuse : ne transmettre que les descriptions pour
    // sélectionner les skills et scripts pertinents. Aucun contenu complet ici.
     const routingSystemPrompt = `Tu es le routeur de compétences de MarvidFlow. À partir du brief et des descriptions ci-dessous, sélectionne uniquement les skills et utilitaires réellement utiles à CETTE vidéo. N'invente aucun nom. Ne rédige ni storyboard ni explication. Réponds en JSON strict : {"skills":[{"name":"nom exact","reason":"pourquoi nécessaire"}],"scripts":[{"file":"nom exact","reason":"pourquoi nécessaire"}]}. Un skill est une consigne de réalisation à appliquer ; un script est un utilitaire du projet à mobiliser par le pipeline s'il possède un raccord d'exécution compatible. Une description sert uniquement au choix, pas à remplacer le contenu complet du skill qui sera chargé ensuite.\n\nRÈGLE 3D : ${explicitThreeD ? 'Le brief/script demande explicitement la 3D : route les compétences et outils 3D réellement nécessaires.' : 'La 3D n’est PAS demandée. Ne route aucun skill ou script Three.js, GLB, GLTF ou 3D. Le motion design et les sujets sportifs ne sont pas des demandes de 3D.'}\n\nRÈGLES GÉNÉRALES :\n${skillsCtx.text}\n\nCATALOGUE SKILLS (descriptions courtes) :\n${skillCatalog.map(skill => `- ${skill.name}: ${skill.description}`).join('\n')}\n\nCATALOGUE SCRIPTS (descriptions courtes) :\n${scriptCatalog.map(script => `- ${script.file}: ${script.description}`).join('\n')}`;
    const routeResult = await callAiKomboWithMeta(
        routingSystemPrompt,
        `Brief vidéo : ${promptText}\nScript fourni : ${scriptText || '(aucun)'}\nFormat : ${formatText}\nStyle : ${styleText}\nAudio : ${audioSetup}. Sélectionne les skills et scripts pertinents.`,
        0.1,
        preferredAi,
        onProviderFailure,
        providerAffinity,
        onProviderSuccess
    );
    const route = routeResult.data;
    if (!route || !Array.isArray(route.skills) || !Array.isArray(route.scripts)) {
        throw new Error('Le routage des skills et scripts a échoué : la réponse IA est invalide. La création est arrêtée avant la conception du plan.');
    }
    if (!explicitThreeD) {
        const threeDItem = value => /three\s*\.?\s*js|\b3d\b|\bglb\b|\bgltf\b|image2threejs|fetch_3d_model/i.test(
            typeof value === 'string' ? value : `${value?.name || ''} ${value?.file || ''}`
        );
        route.skills = route.skills.filter(item => !threeDItem(item));
        route.scripts = route.scripts.filter(item => !threeDItem(item));
    }
    const skillCatalogByLower = new Map(skillCatalog.map(item => [item.name.toLowerCase(), item]));
    const resolvedSkillEntries = [];
    for (const item of route.skills) {
        const rawName = typeof item === 'string' ? item : item?.name;
        const cleanName = String(rawName || '').trim();
        if (!cleanName) continue;
        const matched = skillCatalogByLower.get(cleanName.toLowerCase());
        if (!matched) {
            console.warn(`[Skill routing] Skill inconnu ignoré : ${cleanName}`);
            continue;
        }
        resolvedSkillEntries.push({
            name: matched.name,
            reason: typeof item === 'object' ? String(item.reason || '') : ''
        });
    }
    // La composition et les marges sûres sont un garde-fou universel du studio.
    if (!resolvedSkillEntries.some(skill => skill.name === 'design_composition') && skillCatalogByLower.has('design_composition')) {
        resolvedSkillEntries.unshift({
            name: 'design_composition',
            reason: 'Garde-fou permanent : composition, lisibilité et marges sûres du format.'
        });
    }
    const skillNames = [...new Set(resolvedSkillEntries.map(s => s.name))];
    const selectedSkills = resolvedSkillEntries.filter((s, idx, arr) => arr.findIndex(x => x.name === s.name) === idx);
    const fullSkillDirectives = loadRequestedSkillDirectives(skillNames, { compact: true });
    console.log(`[Skill routing] ${routeResult.provider} a retenu ${skillNames.length} skill(s). Directives chargées (${fullSkillDirectives.text.length} caractères) : ${skillNames.join(', ') || 'aucun'}.`);
    const allowedScripts = new Map(scriptCatalog.map(item => [item.file, item]));
    const stripScriptExt = val => String(val || '').replace(/\.(cjs|js|py)$/i, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const selectedScripts = [];
    for (const item of route.scripts) {
        const rawFile = typeof item === 'string' ? item : (item?.file || item?.name || item?.id || item?.script || '');
        const requested = String(rawFile).trim();
        if (!requested) continue;
        const baseRequested = path.basename(requested);
        const exact = allowedScripts.has(baseRequested) ? baseRequested : '';
        const normalized = stripScriptExt(baseRequested);
        const alias = exact || scriptCatalog.find(script => normalized && stripScriptExt(script.file) === normalized)?.file;
        if (!alias || !allowedScripts.has(alias)) {
            console.warn(`[Skill routing] Script inconnu ignoré : ${requested}`);
            continue;
        }
        if (!selectedScripts.some(s => s.file === alias)) {
            selectedScripts.push({ file: alias, reason: typeof item === 'object' ? String(item.reason || '') : '' });
        }
    }

    // 3. Description du fond choisi
    const isUserBgFree = (!payload.backgroundType || payload.backgroundType === 'auto' || payload.backgroundType === 'libre' || payload.backgroundType === 'ai');
    let userBgDescription = 'Libre (Décision IA adaptée au sujet)';
    let bgRule = '';
    let fallbackCss = '#090d16';

    if (isUserBgFree) {
        bgRule = `- MODE FOND LIBRE : Choisis un arrière-plan CSS sur-mesure adapté au thème (jamais la grille cliché sombre avec halo cyan par défaut). Renseigne "background_choice" et "background_css".`;
    } else {
        if (payload.backgroundType === 'white') {
            userBgDescription = 'Fond blanc épuré (#ffffff)';
            fallbackCss = '#ffffff';
        } else if (payload.backgroundType === 'black') {
            userBgDescription = 'Fond noir profond (#000000)';
            fallbackCss = '#000000';
        } else if (payload.backgroundType === 'solid') {
            userBgDescription = `Fond uni (${payload.backgroundColor || '#111827'})`;
            fallbackCss = payload.backgroundColor || '#111827';
        } else if (payload.backgroundType === 'gradient') {
            const colors = Array.isArray(payload.gradientColors) && payload.gradientColors.length > 0
                ? payload.gradientColors.join(' vers ')
                : 'Blanc (#ffffff) vers Accent';
            userBgDescription = `Dégradé personnalisé : ${colors} (${payload.backgroundGradient || 'linear-gradient'})`;
            fallbackCss = payload.backgroundGradient || 'linear-gradient(135deg, #ffffff 0%, #ff6600 100%)';
        }
        bgRule = `- RESPECT STRICT DU FOND CHOISI : ${userBgDescription}. Palette 60/30/10 et contrastes obligatoirement calibrés pour ce fond.`;
    }

    const channelKitText = payload.channelBrandKit
        ? `Chaîne "${payload.channelBrandKit.name}" (${payload.channelBrandKit.platform}), couleurs: ${payload.channelBrandKit.colorPrimary || '-'} / ${payload.channelBrandKit.colorSecondary || '-'}, polices: ${payload.channelBrandKit.fontPrimary || 'Montserrat'} / ${payload.channelBrandKit.fontSecondary || 'Inter'}`
        : (payload.channelId || 'Aucune (Vidéo autonome)');

    const scriptInstruction = hasCustomScript
        ? `SCRIPT HORODATÉ FOURNI PAR L'UTILISATEUR (À RESPECTER STRICTEMENT) :\n"""\n${scriptText}\n"""`
        : (hasVoice
            ? `AUCUN SCRIPT FOURNI — VOIX OFF ACTIVÉE : Rédige un vrai script narratif percutant, naturel et fluide réparti sur les scènes (le champ "voice_over" de chaque scène doit contenir la phrase exacte prononcée).`
            : `AUCUN SCRIPT FOURNI — VIDÉO SANS VOIX OFF (${audioSetup}) : Ne génère PAS de voix off parlée ("voice_over": ""). Concentre la narration sur la mise en scène visuelle, les graphismes, les logos/assets et des mots d'impact courts ("on_screen_text", max 3-6 mots).`);

    const systemPrompt = `Tu es le directeur artistique et réalisateur de MarvidFlow. Produis un cadrage de production fidèle, utile et concis — pas un découpage exhaustif plan par plan.

${skillsCtx.text}

SKILLS CHOISIS ET CHARGÉS INTÉGRALEMENT POUR CETTE VIDÉO :
${fullSkillDirectives.text || '(Aucun skill spécialisé routé ; appliquer les règles générales ci-dessus.)'}

GARDE-FOUS :
- Les skills ci-dessus ont été chargés en entier après sélection par leurs descriptions. Lis et applique toutes leurs consignes pertinentes, y compris les guides liés inclus. Ils sont des routes obligatoires et des critères de validation, jamais de simples suggestions. Recopie les skills routés dans required_skills sans en ajouter ni en retirer.
- Fidélité stricte au prompt et au script fourni. Un script utilisateur prime sur toute proposition de réécriture : conserve ses mots et son ordre, n'ajoute pas de narration qui le contredit.
- Choisis l'organisation (chapitres, progression libre, linéaire, séquence publicitaire, structure courte, etc.) selon le brief et le script. Ne force ni hook, CTA, climax, chapitres, ni un nombre fixe de scènes.
- Décris seulement les moments/parties nécessaires pour visualiser la progression. Pour une voix off, les images doivent illustrer le passage narré correspondant. Sans voix, décide d'abord ce qui doit être montré, puis la mise en scène et les mouvements qui servent le contenu. Les détails de plans peuvent être décidés pendant la production.
- Mouvements de caméra et transitions sont des outils disponibles, pas une obligation par moment. Garde un cadre stable si le contenu le demande.
- Chaque sujet, texte, logo et élément important doit rester dans la zone sûre pendant toute animation. Aucun débordement ou chevauchement accidentel. Un débordement décoratif n'est permis que s'il est explicitement intentionnel et non essentiel.
     - 3D explicite : ${explicitThreeD ? 'la vidéo exige de vrais objets Three.js visibles, actions et environnement 3D; ne remplace pas cela par du texte animé ou des cartes.' : 'réalise en 2D/motion design adapté au sujet. N’introduis ni 3D, Three.js, GLB/GLTF, ni vocabulaire/outils 3D dans le storyboard ou la liste d’assets. Une mention issue d’une suggestion IA ne constitue pas une demande utilisateur.'}
- Assets locaux = candidats seulement. Retenir uniquement ceux qui correspondent au sujet. Ne pas inventer asset téléchargé, provenance ou logo. L'absence de recherche web ne bloque jamais la création; ne pas inventer de faits précis non vérifiés.
- STATISTIQUES : n'affiche un chiffre que si une source fiable le confirme pour la compétition et la saison demandées. Ne mélange jamais Liga et compétitions totales, ni saisons différentes. Si les sources fiables se contredisent ou ne donnent pas le chiffre, indique cette limite dans le storyboard et n'invente aucun total.
- Audio exact : audioSetup="${audioSetup}" (voix=${hasVoice}, musique=${hasMusic}, SFX=${hasSfx}, sous-titres=${showSubtitles}). ${bgRule}

Scripts retenus au routage (utilitaires autorisés) :
${selectedScripts.map(script => `- ${script.file} : ${allowedScripts.get(script.file).description} — ${script.reason || ''}`).join('\n') || '- Aucun script spécialisé retenu.'}

Réponds uniquement en JSON :
{"project_title":"","concept_summary":"","style":"${styleText}","format":"${formatText}","duration_total":${requestedDurationSec},"video_structure":{"type":"","reason":"","script_handling":""},"visual_direction":{"style_name":"","background_choice":"","background_css":"${fallbackCss}","artistic_rules":[],"color_palette":""},"moments":[{"id":"M1","label":"","start_sec":0,"end_sec":5,"purpose":"","content":"","narration_text":"${hasVoice ? 'passage exact du script ou narration requise' : ''}","visual_treatment":"","transition_to_next":"","required_skills":[]}],"asset_strategy":[{"category":"","need":"grandes familles de ressources et raison","resolution":"asset local pertinent puis outil spécialisé ou création originale"}],"required_skills":[{"name":"nom exact du catalogue","reason":"contrainte à appliquer"}],"required_scripts":[{"file":"nom exact du catalogue","reason":""}],"brolls_needed":[],"sound_design":{"music_genre":"${hasMusic ? 'ambiance et instrumentation adaptées' : 'Aucune musique'}","sound_effects":${hasSfx ? '["effets utiles"]' : '[]'}}}`;

    const userPrompt = `PROJET VIDÉO À PLANIFIER :
- Prompt : "${promptText}"
- Durée cible : ${requestedDurationSec} secondes
- Format : ${formatText}
- Style / Template : ${styleText}
- Type de montage demandé : ${montageMode === 'simple' ? 'MONTAGE SIMPLE (Slides épurées avec images, légers mouvements caméra/texte, fond sobre, pas de chorégraphie complexe)' : 'MONTAGE DYNAMIQUE (Motion design complexe, chorégraphies GSAP, transitions travaillées, typographie cinétique)'}
${payload.voiceTranscript?.segments?.length ? `- Transcription réelle de la voix off (Whisper, avec silences préservés) :\n${payload.voiceTranscript.segments.map(s => `  [${s.start.toFixed(1)}s -> ${s.end.toFixed(1)}s] ${s.text}`).join('\n')}${payload.voiceTranscript.pauses?.length ? `\n- Espaces vides / silences détectés (à respecter pour chapitres, questions ou respirations visuelles) : ${payload.voiceTranscript.pauses.map(p => `[${p.start.toFixed(1)}s -> ${p.end.toFixed(1)}s]`).join(', ')}` : ''}` : ''}
- Fond configuré : ${userBgDescription}
- Chaîne & Brand Kit : ${channelKitText}${payload.channelBrandMarkdown ? `\n- Fiche Chaîne (.md) :\n${String(payload.channelBrandMarkdown).slice(0, 1500)}` : ''}
- Audio configuré : ${audioSetup} (Voix: ${hasVoice ? `OUI via ${payload.voiceEngine || payload.voiceSource || 'edge'}` : 'NON'}, Musique: ${hasMusic ? 'OUI' : 'NON'}, SFX: ${hasSfx ? 'OUI' : 'NON'})
- Préférences et décisions déjà choisies dans l’application : ${JSON.stringify({ format: payload.format, style: payload.style || payload.template, backgroundType: payload.backgroundType, backgroundColor: payload.backgroundColor, channel: payload.channelBrandKit?.name || payload.channelId, subtitles: payload.subtitles, audioSetup })}
- Sous-titres : ${showSubtitles ? `OUI (${payload.subtitleType || 'type-wordbyword'})` : 'NON'}
- Skills chargés en intégralité à appliquer : ${JSON.stringify(selectedSkills)}
- Scripts retenus à référencer dans le plan : ${JSON.stringify(selectedScripts)}

${scriptInstruction}

ASSETS LOCAUX CANDIDATS (01_Assets/ & Uploads utilisateur — ne pas utiliser sans pertinence exacte) :
${localAssets.formattedLines.length > 0 ? localAssets.formattedLines.join('\n') : `- Aucun asset spécifique pré-uploadé. Rechercher des ressources pertinentes au sujet ou créer des éléments graphiques originaux adaptés. ${explicitThreeD ? 'La 3D est explicitement demandée.' : 'Ne pas introduire de 3D.'}`}

${researchBrief.hasResults ? `RÉSULTATS DE RECHERCHE WEB EN DIRECT (FAITS VÉRIFIÉS) :\n${researchBrief.summary}\nSOURCES À CONSULTER/CITER : ${researchBrief.sources.join(' | ')}` : ''}

Génère la structure directrice, les moments nécessaires, les grandes familles d'assets, les skills réellement requis et les scripts disponibles. Respecte la personnalisation ci-dessus :`;

    let aiResult = await callAiKomboWithMeta(systemPrompt, userPrompt, 0.7, preferredAi, onProviderFailure, providerAffinity, onProviderSuccess);
    let aiResponse = aiResult.data;
    const hasUnauthorized3D = response => {
        if (explicitThreeD || !response || typeof response !== 'object') return false;
        const moments = [...(Array.isArray(response.moments) ? response.moments : []), ...(Array.isArray(response.scenes) ? response.scenes : [])];
        const directionText = [
            response.concept_summary,
            response.visual_direction?.style_name,
            response.visual_direction?.background_choice,
            ...(Array.isArray(response.visual_direction?.artistic_rules) ? response.visual_direction.artistic_rules : []),
            ...moments.flatMap(moment => [moment.label, moment.purpose, moment.content, moment.visual_treatment, moment.visual_description, moment.visual]),
            ...(Array.isArray(response.asset_strategy) ? response.asset_strategy.flatMap(asset => [asset.category, asset.need, asset.resolution]) : [])
        ];
        return userRequestsThreeD(...directionText);
    };
    if (hasUnauthorized3D(aiResponse)) {
        console.warn('[Roadmap AI] La première proposition a ajouté une direction 3D non demandée ; correction ciblée avant validation.');
        aiResult = await callAiKomboWithMeta(
            systemPrompt,
            `${userPrompt}\n\nCORRECTION OBLIGATOIRE : ta proposition précédente a introduit une réalisation 3D non demandée. Recommence le storyboard en 2D uniquement, sans mentionner ni planifier Three.js, WebGL, GLB/GLTF, modèles ou objets 3D. Respecte le prompt et les réglages utilisateur.`,
            0.2,
            preferredAi,
            onProviderFailure,
            providerAffinity,
            onProviderSuccess
        );
        aiResponse = aiResult.data;
    }
    const engineUsed = `${aiResult.provider} (${aiResult.model})`;

    let md = '';
    if (aiResponse && typeof aiResponse === 'object' && (Array.isArray(aiResponse.moments) && aiResponse.moments.length > 0 || Array.isArray(aiResponse.scenes) && aiResponse.scenes.length > 0) && Array.isArray(aiResponse.required_scripts)) {
        const generatedMoments = Array.isArray(aiResponse.moments) ? aiResponse.moments : aiResponse.scenes;
        if (hasUnauthorized3D(aiResponse)) {
            throw new Error('Le plan de production a introduit une réalisation 3D absente de votre demande. La génération est arrêtée ; relancez la création pour obtenir une direction 2D fidèle au brief.');
        }
        const incompleteIndex = generatedMoments.findIndex(moment =>
            !String(moment.label || moment.title || moment.visual_format || '').trim() ||
            !String(moment.visual_treatment || moment.visual_description || moment.visual || moment.purpose || '').trim() ||
            (!Number.isFinite(Number(moment.start_sec)) && !moment.time_range && !moment.timecode && !Number.isFinite(Number(moment.duration_sec || moment.duration))) ||
            (hasVoice && !String(moment.narration_text || moment.voice_over || moment.voiceover || moment.text || '').trim())
        );
        if (incompleteIndex >= 0) {
            throw new Error(`Le plan IA est incomplet (moment ${incompleteIndex + 1}). Aucune structure générique ne sera ajoutée.`);
        }
        if (hasVoice && hasCustomScript && !normalizeScript(aiResponse, scriptText)) {
            throw new Error('Le plan ne respecte pas le script fourni : le texte vocal doit être repris exactement et dans le même ordre.');
        }
        const returnedSkills = (aiResponse.required_skills || []).map(item => typeof item === 'string' ? item : item?.name).filter(Boolean);
        const missingRoutedSkill = skillNames.find(name => !returnedSkills.includes(name));
        if (missingRoutedSkill) throw new Error(`Le plan n’a pas conservé le skill routé ${missingRoutedSkill}. La génération est arrêtée pour préserver cette garde-fou.`);
        const returnedScripts = (aiResponse.required_scripts || []).map(item => typeof item === 'string' ? item : item?.file).filter(Boolean);
        const missingRoutedScript = selectedScripts.find(script => !returnedScripts.includes(script.file));
        if (missingRoutedScript) throw new Error(`Le plan n’a pas conservé le script routé ${missingRoutedScript.file}. La génération est arrêtée pour préserver son choix d’outil.`);
        // La réponse storyboard ne peut pas ajouter une route que le routeur n'a pas retenue.
        // En particulier, une suggestion Three.js ne doit jamais activer la 3D.
        aiResponse.required_skills = selectedSkills.filter(skill => skillNames.includes(skill.name));
        aiResponse.required_scripts = selectedScripts;
        console.log(`[Roadmap AI] Feuille de route générée via ${engineUsed} (${generatedMoments.length} moments directeurs).`);
        md = formatAiRoadmapToMarkdown(aiResponse, payload, {
            researchBrief,
            localAssets: localAssets.matchedAssets,
            scriptCatalog,
            skillCatalog,
            engineUsed
        });
    } else {
        throw new Error("La préparation du plan a échoué : la réponse IA doit fournir des moments directeurs et une liste des scripts. Aucune vidéo générique ne sera créée.");
    }

    // Dans une création vidéo, le plan appartient au checkpoint du job. Écrire
    // dans le fichier global partagé créerait des collisions entre créations.
    if (!payload.internalOnly) {
        const targetDir = path.dirname(ROADMAP_PATH);
        if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
        }
        fs.writeFileSync(ROADMAP_PATH, md, 'utf8');
    }
    return {
        success: true,
        filePath: payload.internalOnly ? null : '09_Pages/feuille_de_route.md',
        fullPath: payload.internalOnly ? null : ROADMAP_PATH,
        content: md,
        engineUsed,
        skillsLoaded: [...skillsCtx.loadedSources, ...skillNames.map(name => `FULL:${name}`)],
        researchBrief,
        discoveredAssetsCount: localAssets.matchedAssets.length
    };
}

/**
 * Sauvegarde le contenu modifié de la feuille de route
 */
function saveRoadmap(content) {
    fs.writeFileSync(ROADMAP_PATH, content || '', 'utf8');
    return { success: true, filePath: '09_Pages/feuille_de_route.md' };
}

/**
 * Valide et vide le fichier unique feuille_de_route.md pour la session suivante
 */
function validateAndClearRoadmap(content) {
    if (!content || typeof content !== 'string' || content.trim().length < 50) {
        throw new Error('La feuille de route est vide ou trop courte pour être validée.');
    }
    const parsed = parseRoadmapMarkdown(content);
    if (!parsed || (!parsed.scenes?.length && !parsed.moments?.length)) {
        throw new Error('La feuille de route ne contient aucun moment directeur lisible. Elle n’a pas été vidée.');
    }

    fs.writeFileSync(ROADMAP_PATH, content, 'utf8');

    const emptyPlaceholder = `<!-- FEUILLE DE ROUTE RÉINITIALISÉE LE ${new Date().toISOString()} — EN ATTENTE DE LA PROCHAINE CRÉATION -->\n`;
    fs.writeFileSync(ROADMAP_PATH, emptyPlaceholder, 'utf8');

    return {
        success: true,
        cleared: true,
        sceneCount: parsed.scenes.length,
        momentCount: parsed.moments.length,
        filePath: '09_Pages/feuille_de_route.md'
    };
}

/**
 * Lit le contenu actuel de la feuille de route
 */
function getRoadmap() {
    if (!fs.existsSync(ROADMAP_PATH)) {
        return { success: true, content: '', exists: false };
    }
    const content = fs.readFileSync(ROADMAP_PATH, 'utf8');
    return { success: true, content, exists: true };
}

module.exports = {
    generateRoadmap,
    saveRoadmap,
    validateAndClearRoadmap,
    getRoadmap,
    parseRoadmapMarkdown,
    extractCssValue,
    ROADMAP_PATH
};
