/**
 * 07_Scripts/check-contrast.cjs
 * Vérificateur automatisé du contraste WCAG 2.1 des éléments texte dans une vidéo HTML/GSAP.
 *
 * Usage :
 *   node 07_Scripts/check-contrast.cjs 04_Videos/ma_video.html
 *   node 07_Scripts/check-contrast.cjs 04_Videos/ma_video.html --times 1.2,5.2,11.6,15.2,18.8
 */

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

function parseArgs() {
    const args = process.argv.slice(2);
    if (args.length === 0 || args[0].startsWith('--')) {
        console.error('Usage: node 07_Scripts/check-contrast.cjs <chemin_html_ou_url> [--times 1.0,4.5,...]');
        process.exit(1);
    }
    const target = args[0];
    let times = null;
    for (let i = 1; i < args.length; i++) {
        if (args[i] === '--times' && args[i + 1]) {
            times = args[++i].split(',').map(Number).filter(n => !Number.isNaN(n));
        }
    }
    return { target, times };
}

function resolveTargetUrl(target) {
    if (/^https?:\/\//i.test(target)) return target;
    const rel = target.replace(/\\/g, '/').replace(/^\.\//, '');
    const port = Number(process.env.ACTIVE_STUDIO_PORT) || 3000;
    return `http://localhost:${port}/${rel}`;
}

async function checkContrast() {
    const { target, times: cliTimes } = parseArgs();
    const url = resolveTargetUrl(target);

    const chromePaths = [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    const executablePath = chromePaths.find(p => fs.existsSync(p));
    if (!executablePath) throw new Error('Chrome/Edge introuvable');

    const browser = await puppeteer.launch({
        executablePath,
        headless: true,
        protocolTimeout: 30000,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--disable-dev-shm-usage']
    });

    try {
        const page = await browser.newPage();
        const runtimeErrors = [];
        const failedScripts = [];
        page.on('pageerror', error => runtimeErrors.push(String(error.message || error).slice(0, 300)));
        page.on('requestfailed', request => {
            if (/\.(?:js|mjs)(?:[?#]|$)/i.test(request.url())) failedScripts.push(request.url());
        });
        await page.setViewport({ width: 1920, height: 1080 });
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
        try {
            await page.waitForFunction(() => window.__timeline && typeof window.__timeline.seek === 'function', { timeout: 20000 });
        } catch (waitError) {
            const state = await page.evaluate(() => ({
                gsapLoaded: Boolean(window.gsap && typeof window.gsap.timeline === 'function'),
                configLoaded: Boolean(window.VIDEO_CONFIG),
                readyState: document.readyState
            })).catch(() => ({}));
            const details = [
                runtimeErrors.length ? `erreur JavaScript: ${runtimeErrors[0]}` : '',
                !state.gsapLoaded ? 'GSAP absent ou non chargé' : '',
                failedScripts.length ? `script inaccessible: ${failedScripts[0]}` : ''
            ].filter(Boolean).join(' ; ');
            throw new Error(`Timeline vidéo non initialisée après 20 s${details ? ` (${details})` : ''}. Vérifie le code de scène et les dépendances locales. Détail: ${waitError.message}`);
        }

        const canvasFormat = await page.evaluate(() => window.VIDEO_CONFIG?.format || '16:9');
        const viewportByFormat = canvasFormat === '9:16' ? { width: 1080, height: 1920 } : canvasFormat === '1:1' ? { width: 1080, height: 1080 } : { width: 1920, height: 1080 };
        await page.setViewport(viewportByFormat);

        const visualRequirements = await page.evaluate(() => window.VIDEO_CONFIG?.visualRequirements || { requiresThreeD: false });
        if (visualRequirements.requiresThreeD) {
            for (const sceneId of visualRequirements.threeSceneIds || []) {
                const start = await page.evaluate(id => {
                    const segment = (window.VIDEO_CONFIG?.segments || []).find(s => String(s.id) === String(id));
                    return segment ? Number(segment.start || 0) : 0;
                }, sceneId);
                await page.evaluate(time => window.__timeline.seek(time), start);
                await new Promise(r => setTimeout(r, 40));
            }
            const audit = await page.evaluate(() => {
                const expected = window.VIDEO_CONFIG?.visualRequirements?.threeSceneIds || [];
                const renderers = window.__MARVID_WEBGL_RENDERERS || [];
                return expected.map(id => {
                    const canvasId = `three_scene_${id}`;
                    const canvas = document.getElementById(canvasId);
                    const gl = canvas && (canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl'));
                    const renderer = renderers.find(entry => entry.canvasId === canvasId);
                    return { id, canvas: Boolean(canvas), context: Boolean(gl && gl.getContextAttributes()), renders: renderer?.renders || 0, meshes: renderer?.meshes || 0 };
                });
            });
            const invalid = audit.filter(item => !item.canvas || !item.context || item.renders < 1 || item.meshes < 1);
            if (invalid.length) {
                throw new Error(`Validation 3D refusée : aucun modèle WebGL réellement dessiné pour ${invalid.map(item => `scène ${item.id} (canvas=${item.canvas}, contexte=${item.context}, rendus=${item.renders}, maillages=${item.meshes})`).join('; ')}.`);
            }
            console.log(`✅ 3D VALIDÉE : ${audit.length} scène(s), canvas WebGL actif(s), maillages réellement dessinés.`);
        }

        const duration = await page.evaluate(() => window.__timeline.duration());
        const sampleTimes = cliTimes && cliTimes.length > 0
            ? cliTimes
            : [0.1, 0.25, 0.45, 0.65, 0.85, 0.94].map(f => Number((duration * f).toFixed(2)));

        console.log(`🎨 [check-contrast] Analyse WCAG 2.1 sur ${url} (durée=${duration}s) aux instants: ${sampleTimes.join(', ')}s`);

        const allIssues = [];
        let totalChecked = 0;

        const segments = await page.evaluate(() => window.VIDEO_CONFIG?.segments || []);
        const frameSamples = [...new Set(segments.flatMap(segment => {
            const start = Number(segment.start || 0);
            const end = Number(segment.end || start + Number(segment.duration || 0));
            return [start + (end - start) * 0.3, start + (end - start) * 0.7].filter(t => end > start);
        }).map(t => Number(t.toFixed(2))))];
        const frameIssues = [];
        const safeMargins = canvasFormat === '9:16' ? { left: 80, right: 80, top: 140, bottom: 180 }
            : canvasFormat === '1:1' ? { left: 80, right: 80, top: 80, bottom: 80 }
                : { left: 80, right: 80, top: 60, bottom: 70 };
        for (const time of frameSamples) {
            await page.evaluate(sec => window.__timeline.seek(sec), time);
            await new Promise(r => setTimeout(r, 50));
            const report = await page.evaluate(margins => {
                const safe = { left: margins.left, top: margins.top, right: innerWidth - margins.right, bottom: innerHeight - margins.bottom };
                const visible = element => {
                    const style = getComputedStyle(element);
                    const rect = element.getBoundingClientRect();
                    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) > 0.15 && rect.width > 0 && rect.height > 0;
                };
                const candidates = [...document.querySelectorAll('body *')].filter(el => {
                    if (el.matches('#stage, #cameraRig, #subtitlesTrack, .scene-container')) return false;
                    const hasOwnText = [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
                    return hasOwnText || el.matches('img,video,[role="img"],[data-mf-safe="true"]');
                });
                return candidates.filter(visible).flatMap(el => {
                    const rect = el.getBoundingClientRect();
                    if (el.closest('[data-mf-bleed="true"]') || el.getAttribute('aria-hidden') === 'true') return [];
                    if (rect.left >= safe.left && rect.top >= safe.top && rect.right <= safe.right && rect.bottom <= safe.bottom) return [];
                    return [{ sceneId: el.closest('.scene-container')?.id || '', name: el.id || el.getAttribute('aria-label') || el.tagName.toLowerCase(), bounds: [rect.left, rect.top, rect.right, rect.bottom].map(v => Math.round(v)), safe }];
                });
            }, safeMargins);
            frameIssues.push(...report.map(issue => ({ time, ...issue })));
        }
        if (frameIssues.length) {
            throw new Error(`Contrôle du cadre refusé : ${frameIssues.slice(0, 8).map(issue => `t=${issue.time}s [${issue.sceneId || 'scène inconnue'}] ${issue.name} [${issue.bounds.join(',')}] hors zone sûre`).join('; ')}. Gardes minimales ${canvasFormat}: côtés ${safeMargins.left}/${safeMargins.right}px, haut ${safeMargins.top}px, bas ${safeMargins.bottom}px. Corrige les scènes puis relance le contrôle.`);
        }
        console.log(`✅ CADRAGE VALIDÉ : ${frameSamples.length} points contrôlés dans le format ${canvasFormat} avec marges sûres.`);

        for (const t of sampleTimes) {
            await page.evaluate((sec) => { window.__timeline.seek(sec); }, t);
            await new Promise(r => setTimeout(r, 80));

            const report = await page.evaluate(() => {
                function parseRgba(str) {
                    if (!str || str === 'transparent') return null;
                    const m = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
                    if (!m) return null;
                    return {
                        r: Number(m[1]),
                        g: Number(m[2]),
                        b: Number(m[3]),
                        a: m[4] !== undefined ? Number(m[4]) : 1
                    };
                }

                function parseHex(hex) {
                    const h = hex.replace('#', '').trim();
                    if (h.length === 3) {
                        return { r: parseInt(h[0] + h[0], 16), g: parseInt(h[1] + h[1], 16), b: parseInt(h[2] + h[2], 16), a: 1 };
                    }
                    if (h.length === 6) {
                        return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: 1 };
                    }
                    return null;
                }

                function extractBgCandidates(el) {
                    const colors = [];
                    let cur = el;
                    while (cur && cur.nodeType === 1) {
                        const cs = getComputedStyle(cur);
                        const bgImg = cs.backgroundImage;
                        if (bgImg && bgImg !== 'none' && bgImg.includes('gradient')) {
                            const matches = bgImg.match(/rgba?\([^)]+\)|#[0-9a-fA-F]{3,6}/g) || [];
                            const parsed = matches.map(tok => tok.startsWith('#') ? parseHex(tok) : parseRgba(tok)).filter(Boolean);
                            if (parsed.length > 0) return parsed;
                        }
                        const bgCol = parseRgba(cs.backgroundColor);
                        if (bgCol && bgCol.a > 0.05) {
                            colors.push(bgCol);
                            if (bgCol.a >= 0.95) break;
                        }
                        cur = cur.parentElement;
                    }
                    if (colors.length === 0) return [{ r: 0, g: 0, b: 0, a: 1 }];
                    // Composite semi-transparent layers top-down onto the deepest opaque color (or black)
                    let base = colors[colors.length - 1].a >= 0.95 ? colors[colors.length - 1] : { r: 0, g: 0, b: 0, a: 1 };
                    for (let i = colors.length - 1; i >= 0; i--) {
                        const top = colors[i];
                        if (top.a >= 0.95) {
                            base = top;
                        } else {
                            base = {
                                r: Math.round(top.r * top.a + base.r * (1 - top.a)),
                                g: Math.round(top.g * top.a + base.g * (1 - top.a)),
                                b: Math.round(top.b * top.a + base.b * (1 - top.a)),
                                a: 1
                            };
                        }
                    }
                    return [base];
                }

                function luminance({ r, g, b }) {
                    const [rs, gs, bs] = [r, g, b].map(v => {
                        const c = v / 255;
                        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
                    });
                    return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
                }

                function contrastRatio(c1, c2) {
                    const l1 = luminance(c1);
                    const l2 = luminance(c2);
                    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                }

                function isElementVisible(el) {
                    let cur = el;
                    while (cur && cur.nodeType === 1) {
                        const cs = getComputedStyle(cur);
                        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.15) {
                            return false;
                        }
                        cur = cur.parentElement;
                    }
                    const rect = el.getBoundingClientRect();
                    return rect.width > 0 && rect.height > 0;
                }

                const issues = [];
                let checked = 0;
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                const seenParents = new Set();

                while (walker.nextNode()) {
                    const node = walker.currentNode;
                    const text = (node.textContent || '').trim();
                    if (!text) continue;
                    const el = node.parentElement;
                    if (!el || seenParents.has(el) || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue;
                    if (el.matches('#stage, #cameraRig, #subtitlesTrack, .scene-container')) continue;
                    if (!isElementVisible(el)) continue;
                    seenParents.add(el);

                    const cs = getComputedStyle(el);
                    // Gradient text (-webkit-text-fill-color: transparent): check backgroundImage stops
                    let fgColors = [];
                    let bgStartEl = el;
                    if (cs.webkitTextFillColor === 'rgba(0, 0, 0, 0)' && cs.backgroundImage && cs.backgroundImage.includes('gradient')) {
                        const matches = cs.backgroundImage.match(/rgba?\([^)]+\)|#[0-9a-fA-F]{3,6}/g) || [];
                        fgColors = matches.map(tok => tok.startsWith('#') ? parseHex(tok) : parseRgba(tok)).filter(Boolean);
                        bgStartEl = el.parentElement || el;
                    } else {
                        const fg = parseRgba(cs.color);
                        if (fg) fgColors = [fg];
                    }
                    if (fgColors.length === 0) continue;

                    // Pour un texte sur gradient de fond, on vérifie le pire ratio entre les couleurs du texte et du fond
                    const bgCandidates = extractBgCandidates(bgStartEl);
                    let minRatio = Infinity;
                    for (const fg of fgColors) {
                        for (const bg of bgCandidates) {
                            const ratio = contrastRatio(fg, bg);
                            if (ratio < minRatio) minRatio = ratio;
                        }
                    }

                    const fontSize = parseFloat(cs.fontSize) || 16;
                    const fontWeight = parseInt(cs.fontWeight, 10) || 400;
                    const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
                    const minRequired = isLarge ? 3.0 : 4.5;

                    checked++;
                    if (minRatio < minRequired) {
                        issues.push({
                            kind: 'contraste',
                            text: text.slice(0, 45),
                            sceneId: el.closest('.scene-container')?.id || '',
                            id: el.id || el.className || el.tagName,
                            ratio: Number(minRatio.toFixed(2)),
                            required: minRequired,
                            fontSize,
                            fg: cs.color,
                            bgSample: bgCandidates.map(c => `rgb(${c.r},${c.g},${c.b})`).join(' | ')
                        });
                    } else if (fontSize < 14) {
                        issues.push({
                            kind: 'taille',
                            text: text.slice(0, 45),
                            sceneId: el.closest('.scene-container')?.id || '',
                            id: el.id || el.className || el.tagName,
                            reason: `police trop petite (${Math.round(fontSize)}px < 14px)`
                        });
                    }
                }

                // Vérification de lisibilité supplémentaire : chevauchement entre deux textes visibles
                const textRects = [...seenParents].map(el => ({
                    el,
                    rect: el.getBoundingClientRect(),
                    sceneId: el.closest('.scene-container')?.id || '',
                    text: (el.textContent || '').trim().slice(0, 30)
                })).filter(item => item.rect.width > 4 && item.rect.height > 4);

                for (let a = 0; a < textRects.length; a++) {
                    for (let b = a + 1; b < textRects.length; b++) {
                        const A = textRects[a], B = textRects[b];
                        if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
                        if (A.sceneId && B.sceneId && A.sceneId !== B.sceneId) continue;
                        const ix = Math.max(0, Math.min(A.rect.right, B.rect.right) - Math.max(A.rect.left, B.rect.left));
                        const iy = Math.max(0, Math.min(A.rect.bottom, B.rect.bottom) - Math.max(A.rect.top, B.rect.top));
                        const inter = ix * iy;
                        if (inter <= 0) continue;
                        const minArea = Math.min(A.rect.width * A.rect.height, B.rect.width * B.rect.height);
                        if (minArea > 0 && inter / minArea > 0.25) {
                            issues.push({
                                kind: 'chevauchement',
                                text: `${A.text} / ${B.text}`,
                                sceneId: A.sceneId || B.sceneId || '',
                                id: A.el.id || A.el.className || A.el.tagName,
                                reason: `chevauchement texte (${Math.round((inter / minArea) * 100)}%)`
                            });
                        }
                    }
                }

                return { checked, issues };
            });

            totalChecked += report.checked;
            for (const iss of report.issues) {
                allIssues.push({ t, ...iss });
            }
        }

        if (allIssues.length === 0) {
            console.log(`✅ LISIBILITÉ & CONTRASTE VALIDÉS : ${totalChecked} vérifications d'éléments texte, 0 défaut.`);
        } else {
            console.log(`⚠️ ${allIssues.length} problème(s) de lisibilité/contraste détecté(s) sur ${totalChecked} vérifications :`);
            for (const iss of allIssues) {
                if (iss.reason) {
                    console.log(`  - [t=${iss.t}s] [${iss.sceneId || 'scène inconnue'}] "${iss.text}" (${iss.id}) : ${iss.reason}`);
                } else {
                    console.log(`  - [t=${iss.t}s] [${iss.sceneId || 'scène inconnue'}] "${iss.text}" (${iss.id}) : ratio ${iss.ratio}:1 < ${iss.required}:1 | fg=${iss.fg} | bg=${iss.bgSample}`);
                }
            }
            process.exitCode = 1;
        }
    } finally {
        await browser.close();
    }
}

checkContrast().catch(err => {
    console.error('Erreur check-contrast:', err);
    process.exit(1);
});
