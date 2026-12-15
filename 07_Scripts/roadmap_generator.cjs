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
    scanRelevantLocalAssets,
    performWebResearch,
    resolveAudioRequirements
} = require('./video_context.cjs');

const ROOT_DIR = path.resolve(__dirname, '..');
const ROADMAP_PATH = path.join(ROOT_DIR, '09_Pages', 'feuille_de_route.md');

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
    scenes.forEach(s => {
        totalDurationSec += parseFloat(s.dur) || 4.0;
    });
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

    let assetsBlock = '';
    if (assets.length > 0) {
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
        : `\n---\n\n## 🔍 Recherche web\nAucun résultat vérifiable n’a été obtenu. Le storyboard ne doit donc pas avancer de dates, chiffres ou faits précis non sourcés.${providerReport}\n`;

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
* **Nombre de Séquences Découpées** : **${scenes.length} plans**
${researchBlock}
---

## 🎨 2. Direction Artistique & Palette Visuelle
${rulesBlock}
* **Palette Chromatique 60/30/10** : ${colorPalette}

---

## 🎬 3. Découpage Séquentiel Plan par Plan
${scenesTable}

---

## 🖼️ 4. Assets, Logos & Composants Graphiques Requis
${assetsBlock}

---

## 🧰 5. Scripts du projet à mobiliser
${scriptsBlock}

---

## 📹 6. B-Rolls & Séquences Vidéos Requises
${brollsBlock}

---

## 🔊 7. Conception Sonore
* **Musique** : ${hasMusic ? soundDesign.musicGenre : 'Aucune musique'}
* **Mixage & Normalisation** : ${soundDesign.mixConfig}
* **Effets Sonores (SFX)** : ${sfxList}

---

## ✅ 8. Validation & Mise en Production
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

    lines.forEach(line => {
        const trimmed = line.trim();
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
        if ((insideScenesTable || insideBrolls || insideRequiredScripts) && trimmed.startsWith('## ')) {
            insideScenesTable = false;
            insideBrolls = false;
            insideRequiredScripts = false;
            return;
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
    const promptText = (payload.prompt || 'Vidéo de présentation').trim();
    const explicitThreeD = /\b3d\b|three\s*\.?js|modelisation\s*3d/i.test(promptText);
    const styleText = payload.style || payload.template || 'none';
    const formatText = payload.format || '16:9';
    const scriptText = (payload.customScript || payload.script || '').trim();
    const hasCustomScript = Boolean(payload.hasCustomScript || scriptText.length > 0);
    const audioSetup = payload.audioSetup || 'none';
    const audioRequirements = resolveAudioRequirements(audioSetup, promptText);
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
    const skillsCtx = loadCondensedRulesAndSkills(promptText, scriptText, payload);
    const scriptCatalog = loadProjectScriptCatalog();
    const localAssets = scanRelevantLocalAssets(promptText, scriptText, payload, '../01_Assets');
    const researchBrief = await performWebResearch(promptText, scriptText);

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

    const systemPrompt = `Tu es le Directeur Artistique et Réalisateur en chef de MarvidFlow.
Conçois une FEUILLE DE ROUTE DE PRODUCTION VIDÉO (Storyboard détaillé) professionnelle, originale et fidèle aux règles et skills du studio.

${skillsCtx.text}

RÈGLES DE SCÉNARISATION :
1. FIDÉLITÉ AU BRIEF : le sujet, les actions, le décor et le style explicitement demandés restent le contenu principal de chaque scène. Ne transforme pas un simple plan d'action en histoire psychologique, duel, slogan ou promesse inventés. N'ajoute aucun texte à l'écran si le brief ne le demande pas.
2. CONTINUITÉ : découpe le sujet demandé en plans complémentaires et cohérents. Ne force pas une structure différente, un climax artificiel, des cartes, des statistiques, une carte géographique ou une transition spectaculaire quand ils n'ont pas de rôle dans le brief. Adapte le nombre et la durée des scènes pour totaliser exactement ${requestedDurationSec}s.
3. VRAIE 3D : ${explicitThreeD ? 'Le brief demande explicitement de la 3D. Chaque scène doit décrire un sujet et un décor réellement modélisés/rendus dans Three.js (géométrie ou GLB pertinent), une action visible et un cadrage. Le texte seul, une carte HTML, une image de fond ou un canvas vide ne satisfont pas le brief. Décris le modèle et les mouvements concrets, pas seulement le mot « 3D ».' : 'N’annonce jamais de rendu 3D si le brief ne le demande pas.'}
4. ASSETS : le catalogue local ci-dessous est une liste de candidats, jamais une liste d'assets à utiliser. N'en retiens un que si son sujet réel correspond exactement au brief. N'invente aucun chemin, asset téléchargé, logo, modèle 3D ou provenance. Si aucun candidat ne convient, précise une création originale ou une recherche externe pertinente.
5. DONNÉES FACTUELLES : N'invente jamais une date, un chiffre, une citation ou un événement. Toute affirmation factuelle récente ou précise doit être appuyée par les résultats Web fournis.
6. AUDIO & SOUS-TITRES : Respecte strictement audioSetup="${audioSetup}" (hasVoice=${hasVoice}, hasMusic=${hasMusic}, hasSfx=${hasSfx}, subtitles=${showSubtitles}).
${bgRule}

CATALOGUE AUTORISÉ DES SCRIPTS DU PROJET (nom et description seulement) :
${scriptCatalog.map(script => `- ${script.file} : ${script.description}`).join('\n')}
Choisis uniquement les scripts réellement utiles parmi cette liste. Ne prétends pas avoir lu leur code et n'invente aucun nom. Si aucun script spécialisé n'est utile, retourne un tableau vide.

Réponds UNIQUEMENT par un objet JSON valide avec ce schéma exact :
{
  "project_title": "Titre concis et percutant",
  "concept_summary": "Angle éditorial et vision visuelle en 1-2 phrases",
  "style": "${styleText}",
  "format": "${formatText}",
  "duration_total": ${requestedDurationSec},
  "visual_direction": {
    "style_name": "Nom du style",
    "background_choice": "Description du fond",
    "background_css": "${fallbackCss}",
    "artistic_rules": ["Règle DA 1", "Règle DA 2", "Règle DA 3", "Règle DA 4"],
    "color_palette": "Palette 60/30/10 exacte avec codes HEX"
  },
  "scenes": [
    {
      "scene_number": 1,
      "timecode": "0.0s - 3.5s",
      "duration_sec": 3.5,
      "visual_format": "Type de plan (ex: Hero Reveal Logos / Split-Screen Duel / Dashboard Stats)",
      "visual_description": "Mise en scène concrète détaillée : disposition, assets utilisés, couleurs, mouvements",
      "on_screen_text": "Court texte d'impact affiché à l'écran (max 3-6 mots, ou vide si purement visuel)",
      "voice_over": "${hasVoice ? 'Phrase exacte dite par la voix off' : ''}",
      "animation_active": "Animations GSAP précises + mouvement caméra + transition de sortie",
      "broll_suggestion": "Mots-clés vidéo si B-Roll pertinent, sinon vide"
    }
  ],
  "assets_needed": [
    {
      "role": "Nom de l'asset ou composant",
      "visual_description": "Description précise (ou fichier local 01_Assets/ correspondant)",
      "integration": "Comment il apparaît et s'anime dans la scène"
    }
  ],
  "required_scripts": [
    { "file": "nom exact présent dans le catalogue", "reason": "Pourquoi ce script est utile à cette vidéo" }
  ],
  "brolls_needed": [
    {
      "scene_number": 1,
      "search_query": "mots-cles en anglais pour Coverr si un clip B-Roll réel est utile (sinon tableau vide)",
      "description": "Description du plan"
    }
  ],
  "sound_design": {
    "music_genre": "${hasMusic ? 'Style musical et BPM adaptés au sujet' : 'Aucune musique'}",
    "audio_mix": "${hasVoice ? 'Voix -14 LUFS + ducking -18 dB' : (hasSfx ? 'SFX dynamiques calibrés' : 'Muet')}",
    "sound_effects": ${hasSfx ? '["whoosh", "impact", "ding"]' : '[]'}
  }
}`;

    const userPrompt = `PROJET VIDÉO À PLANIFIER :
- Prompt : "${promptText}"
- Durée cible : ${requestedDurationSec} secondes
- Format : ${formatText}
- Style / Template : ${styleText}
- Fond configuré : ${userBgDescription}
- Chaîne & Brand Kit : ${channelKitText}
- Audio configuré : ${audioSetup} (Voix: ${hasVoice ? `OUI via ${payload.voiceEngine || payload.voiceSource || 'edge'}` : 'NON'}, Musique: ${hasMusic ? 'OUI' : 'NON'}, SFX: ${hasSfx ? 'OUI' : 'NON'})
- Sous-titres : ${showSubtitles ? `OUI (${payload.subtitleType || 'type-wordbyword'})` : 'NON'}

${scriptInstruction}

ASSETS LOCAUX CANDIDATS (01_Assets/ & Uploads utilisateur — ne pas utiliser sans pertinence exacte) :
${localAssets.formattedLines.length > 0 ? localAssets.formattedLines.join('\n') : '- Aucun asset spécifique pré-uploadé (utiliser recherche logos/icônes/SVG/3D selon besoin).'}

CATALOGUE DES SCRIPTS (choisir par description, sans ouvrir leur code) :
${scriptCatalog.map(script => `- ${script.file} : ${script.description}`).join('\n')}

${researchBrief.hasResults ? `RÉSULTATS DE RECHERCHE WEB EN DIRECT (FAITS VÉRIFIÉS) :\n${researchBrief.summary}\nSOURCES À CONSULTER/CITER : ${researchBrief.sources.join(' | ')}` : ''}

Génère l'objet JSON du storyboard complet :`;

    const preferredAi = 'kombo';
    const aiResult = await callAiKomboWithMeta(systemPrompt, userPrompt, 0.7, preferredAi);
    const aiResponse = aiResult.data;
    const engineUsed = `${aiResult.provider} (${aiResult.model})`;

    let md = '';
    if (aiResponse && typeof aiResponse === 'object' && Array.isArray(aiResponse.scenes) && aiResponse.scenes.length > 0 && Array.isArray(aiResponse.required_scripts) && Array.isArray(aiResponse.assets_needed)) {
        const incompleteSceneIndex = aiResponse.scenes.findIndex(scene =>
            !String(scene.visual_format || scene.format || '').trim() ||
            !String(scene.visual_description || scene.visual || '').trim() ||
            !String(scene.animation_active || scene.animation || '').trim() ||
            (!scene.timecode && !Number.isFinite(Number(scene.duration_sec || scene.duration))) ||
            (hasVoice && !String(scene.voice_over || scene.voiceover || scene.text || '').trim())
        );
        if (incompleteSceneIndex >= 0) {
            throw new Error(`Le storyboard IA est incomplet (scène ${incompleteSceneIndex + 1}). Aucune scène générique ne sera ajoutée.`);
        }
        console.log(`[Roadmap AI] Feuille de route générée via ${engineUsed} (${aiResponse.scenes.length} scènes).`);
        md = formatAiRoadmapToMarkdown(aiResponse, payload, {
            researchBrief,
            localAssets: localAssets.matchedAssets,
            scriptCatalog,
            engineUsed
        });
    } else {
        throw new Error("La génération du storyboard a échoué : la réponse IA doit fournir des scènes, une liste des scripts et un inventaire des assets requis. Aucune vidéo générique ne sera créée.");
    }

    const targetDir = path.dirname(ROADMAP_PATH);
    if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
    }

    fs.writeFileSync(ROADMAP_PATH, md, 'utf8');
    return {
        success: true,
        filePath: '09_Pages/feuille_de_route.md',
        fullPath: ROADMAP_PATH,
        content: md,
        engineUsed,
        skillsLoaded: skillsCtx.loadedSources,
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
    if (!parsed || !Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
        throw new Error('La feuille de route ne contient aucune scène lisible. Elle n’a pas été vidée.');
    }

    fs.writeFileSync(ROADMAP_PATH, content, 'utf8');

    const emptyPlaceholder = `<!-- FEUILLE DE ROUTE RÉINITIALISÉE LE ${new Date().toISOString()} — EN ATTENTE DE LA PROCHAINE CRÉATION -->\n`;
    fs.writeFileSync(ROADMAP_PATH, emptyPlaceholder, 'utf8');

    return {
        success: true,
        cleared: true,
        sceneCount: parsed.scenes.length,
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
