/**
 * 07_Scripts/hybrid_routes.cjs
 * Routes Back-End déterministes pour l'architecture vidéo hybride (Phases 3 & 4).
 *
 * Monté depuis studio-server.cjs via handleHybridRoute(req, res, cleanUrl, ctx).
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { runAssetsManifest, checkRemoteHotlinks } = require('./run_assets_manifest.cjs');
const { findCandidatesFromTranscript, verifyVisualSegment } = require('./youtube_vision_pipeline.cjs');
const { concatSegments } = require('./concat_segments.cjs');

const SCRIPTS_DIR = __dirname;
const APP_ROOT_DIR = path.resolve(__dirname, '..');

function sendJson(res, status, payload) {
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(payload));
}

function readJsonBody(req, maxBytes = 25 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
                req.destroy();
                return reject(new Error('Requête trop volumineuse.'));
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                const raw = Buffer.concat(chunks).toString('utf8');
                resolve(raw ? JSON.parse(raw) : {});
            } catch (e) {
                reject(new Error('JSON invalide : ' + e.message));
            }
        });
        req.on('error', reject);
    });
}

function safeId(value, fallback = 'default') {
    const clean = String(value || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    return clean || fallback;
}

function getHybridRoot(userDataDir) {
    const dir = path.join(userDataDir, '04_Videos', 'hybrid');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function getProjectDir(userDataDir, projectId) {
    const root = getHybridRoot(userDataDir);
    const id = safeId(projectId);
    const dir = path.resolve(root, id);
    if (!dir.startsWith(root + path.sep) && dir !== root) {
        throw new Error('Identifiant de projet invalide.');
    }
    return dir;
}

function readProjectMeta(projectDir, projectId) {
    const metaPath = path.join(projectDir, 'project.json');
    if (fs.existsSync(metaPath)) {
        try { return JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch (e) {}
    }
    return {
        projectId,
        voice: { mode: 'none', path: null, isFinal: false },
        transcriptPath: null,
        scenes: [],
        updatedAt: new Date().toISOString()
    };
}

function writeProjectMeta(projectDir, meta) {
    meta.updatedAt = new Date().toISOString();
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'project.json'), JSON.stringify(meta, null, 2));
}

function parseSrtToTranscript(srtText) {
    const blocks = String(srtText || '').trim().split(/\r?\n\r?\n/);
    const out = [];
    const toSec = (ts) => {
        const m = ts.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
        if (!m) return 0;
        return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
    };
    for (const block of blocks) {
        const lines = block.split(/\r?\n/).filter(Boolean);
        const timeLine = lines.find(l => l.includes('-->'));
        if (!timeLine) continue;
        const [s, e] = timeLine.split('-->');
        const text = lines.slice(lines.indexOf(timeLine) + 1).join(' ').trim();
        if (text) out.push({ text, start: Number(toSec(s).toFixed(3)), end: Number(toSec(e).toFixed(3)) });
    }
    return out;
}

async function handleHybridRoute(req, res, cleanUrl, { userDataDir }) {
    // 1. Liste des projets hybrides et chapitres
    if (cleanUrl === '/api/hybrid/projects' && req.method === 'GET') {
        try {
            const root = getHybridRoot(userDataDir);
            const entries = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory());
            const projects = entries.map(d => {
                const pDir = path.join(root, d.name);
                const meta = readProjectMeta(pDir, d.name);
                const statusFile = path.join(pDir, 'assets.status.json');
                let assetsSummary = null;
                if (fs.existsSync(statusFile)) {
                    try { assetsSummary = JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch (e) {}
                }
                return { ...meta, assetsSummary };
            });
            sendJson(res, 200, { success: true, projects });
        } catch (err) {
            sendJson(res, 500, { success: false, error: err.message });
        }
        return true;
    }

    // 2. Import d'une scène sur-mesure (assets.json + scene_XX.html)
    if (cleanUrl === '/api/scene/import' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            const projectId = safeId(body.projectId || (body.manifest && body.manifest.projectId), 'projet_01');
            const sceneId = safeId(body.sceneId, 'scene_01');
            const projectDir = getProjectDir(userDataDir, projectId);
            const scenesDir = path.join(projectDir, 'scenes');
            fs.mkdirSync(scenesDir, { recursive: true });
            fs.mkdirSync(path.join(projectDir, 'assets'), { recursive: true });

            if (body.manifest && typeof body.manifest === 'object') {
                const manifest = { ...body.manifest, projectId };
                fs.writeFileSync(path.join(projectDir, 'assets.json'), JSON.stringify(manifest, null, 2));
            }

            let htmlPath = null;
            let hotlinks = [];
            if (typeof body.html === 'string' && body.html.trim()) {
                htmlPath = path.join(scenesDir, `${sceneId}.html`);
                fs.writeFileSync(htmlPath, body.html, 'utf8');
                hotlinks = checkRemoteHotlinks(htmlPath);
            }

            const meta = readProjectMeta(projectDir, projectId);
            const existingIdx = meta.scenes.findIndex(s => s.sceneId === sceneId);
            const sceneEntry = {
                sceneId,
                title: body.title || sceneId,
                htmlPath: htmlPath ? path.relative(userDataDir, htmlPath).replace(/\\/g, '/') : null,
                status: body.manifest ? 'assets_pending' : 'draft',
                renderedPath: existingIdx >= 0 ? meta.scenes[existingIdx].renderedPath : null,
                hotlinks,
                updatedAt: new Date().toISOString()
            };
            if (existingIdx >= 0) meta.scenes[existingIdx] = sceneEntry;
            else meta.scenes.push(sceneEntry);
            writeProjectMeta(projectDir, meta);

            sendJson(res, 200, { success: true, projectId, scene: sceneEntry, hotlinks });
        } catch (err) {
            sendJson(res, 400, { success: false, error: err.message });
        }
        return true;
    }

    // 3. Lancer / relancer l'exécuteur assets.json
    if ((cleanUrl === '/api/assets/run' || cleanUrl === '/api/assets/retry') && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            const projectId = safeId(body.projectId);
            const projectDir = getProjectDir(userDataDir, projectId);
            const manifestPath = path.join(projectDir, 'assets.json');
            if (!fs.existsSync(manifestPath)) {
                sendJson(res, 404, { success: false, error: 'assets.json introuvable pour ce projet.' });
                return true;
            }
            const only = cleanUrl === '/api/assets/retry' ? body.assetId : (body.only || null);
            const summary = runAssetsManifest(manifestPath, { baseDir: projectDir, only });

            const meta = readProjectMeta(projectDir, projectId);
            const allReady = summary.error === 0 && summary.missing_manual === 0 && summary.pending === 0;
            meta.scenes = meta.scenes.map(s =>
                s.status === 'rendered' ? s : { ...s, status: allReady ? 'ready' : 'assets_pending' }
            );
            writeProjectMeta(projectDir, meta);

            sendJson(res, 200, { success: true, summary });
        } catch (err) {
            sendJson(res, 500, { success: false, error: err.message });
        }
        return true;
    }

    // 4. Statut des assets d'un projet
    if (cleanUrl === '/api/assets/status' && req.method === 'GET') {
        try {
            const u = new URL(req.url, 'http://localhost');
            const projectId = safeId(u.searchParams.get('projectId'));
            const projectDir = getProjectDir(userDataDir, projectId);
            const statusFile = path.join(projectDir, 'assets.status.json');
            if (!fs.existsSync(statusFile)) {
                sendJson(res, 200, { success: true, summary: { projectId, assets: [] } });
                return true;
            }
            const summary = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
            sendJson(res, 200, { success: true, summary });
        } catch (err) {
            sendJson(res, 400, { success: false, error: err.message });
        }
        return true;
    }

    // 5. Remplacer un slot manuel / en échec (drag & drop base64)
    if (cleanUrl === '/api/assets/replace' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            const projectId = safeId(body.projectId);
            const assetId = body.assetId;
            const dataUrl = String(body.dataBase64 || '');
            if (!assetId || !dataUrl) throw new Error('assetId et dataBase64 requis.');

            const projectDir = getProjectDir(userDataDir, projectId);
            const manifestPath = path.join(projectDir, 'assets.json');
            if (!fs.existsSync(manifestPath)) throw new Error('assets.json introuvable.');
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            const item = (manifest.assets || []).find(a => a.id === assetId);
            if (!item) throw new Error(`Asset "${assetId}" introuvable dans assets.json.`);

            const absOut = path.resolve(projectDir, item.out);
            if (!absOut.startsWith(projectDir + path.sep)) throw new Error('Chemin de sortie invalide.');
            fs.mkdirSync(path.dirname(absOut), { recursive: true });

            const b64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
            fs.writeFileSync(absOut, Buffer.from(b64, 'base64'));

            const statusFile = path.join(projectDir, 'assets.status.json');
            let statusData = { projectId, assets: [] };
            if (fs.existsSync(statusFile)) {
                try { statusData = JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch (e) {}
            }
            const updatedEntry = { id: item.id, tool: item.tool, out: item.out, status: 'ready', replacedManually: true };
            const idx = (statusData.assets || []).findIndex(a => a.id === assetId);
            if (idx >= 0) statusData.assets[idx] = updatedEntry;
            else statusData.assets.push(updatedEntry);
            statusData.ready = statusData.assets.filter(a => a.status === 'ready').length;
            statusData.missing_manual = statusData.assets.filter(a => a.status === 'missing_manual').length;
            statusData.error = statusData.assets.filter(a => a.status === 'error').length;
            statusData.updatedAt = new Date().toISOString();
            fs.writeFileSync(statusFile, JSON.stringify(statusData, null, 2));

            sendJson(res, 200, { success: true, asset: updatedEntry, summary: statusData });
        } catch (err) {
            sendJson(res, 400, { success: false, error: err.message });
        }
        return true;
    }

    // 6. Transcript horodaté (UNIQUEMENT sur voix off finale)
    if (cleanUrl === '/api/transcript/generate' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            if (!body.isFinal) {
                sendJson(res, 400, {
                    success: false,
                    error: 'Le transcript horodaté ne peut être généré qu’à partir de la voix off FINALE.'
                });
                return true;
            }
            const audioRel = String(body.audioPath || '').trim();
            if (!audioRel) throw new Error('audioPath requis.');
            // La route TTS écrit les fichiers dans le dossier de l’application, tandis que
            // les projets peuvent résider dans USER_DATA_DIR. Chercher dans les deux racines.
            const roots = [...new Set([userDataDir, APP_ROOT_DIR].map(root => path.resolve(root)))];
            const absAudio = roots
                .map(root => path.resolve(root, audioRel))
                .find(candidate => roots.some(root => {
                    const assetsRoot = path.resolve(root, '01_Assets') + path.sep;
                    return candidate.startsWith(assetsRoot) && fs.existsSync(candidate) && fs.statSync(candidate).isFile();
                }));
            if (!absAudio) throw new Error(`Fichier audio introuvable dans les ressources de l’application : ${audioRel}`);

            const projectId = safeId(body.projectId, 'projet_01');
            const projectDir = getProjectDir(userDataDir, projectId);
            fs.mkdirSync(projectDir, { recursive: true });

            const r = spawnSync(process.execPath, [
                path.join(SCRIPTS_DIR, 'transcribe_subtitles.cjs'),
                absAudio,
                '--output', projectDir
            ], { encoding: 'utf8', timeout: 180000 });
            if (r.error) throw new Error(`Démarrage de Whisper impossible : ${r.error.message}`);
            if (r.status !== 0) {
                const diagnostic = [r.stderr, r.stdout].filter(Boolean).join('\n').trim() || 'Échec transcription sans détail.';
                const readableDiagnostic = diagnostic.length > 6000
                    ? `${diagnostic.slice(0, 1800)}\n…\n${diagnostic.slice(-4000)}`
                    : diagnostic;
                throw new Error(readableDiagnostic);
            }

            let segments = [];
            const expectedSrt = path.join(projectDir, `${path.basename(absAudio, path.extname(absAudio))}.srt`);
            if (fs.existsSync(expectedSrt)) {
                const srtText = fs.readFileSync(expectedSrt, 'utf8');
                segments = parseSrtToTranscript(srtText);
            }
            const outJson = path.join(projectDir, 'transcript.json');
            fs.writeFileSync(outJson, JSON.stringify({ audioPath: audioRel, isFinal: true, segments }, null, 2));

            const meta = readProjectMeta(projectDir, projectId);
            meta.voice = { mode: body.mode || 'final', path: audioRel, isFinal: true };
            meta.transcriptPath = path.relative(userDataDir, outJson).replace(/\\/g, '/');
            writeProjectMeta(projectDir, meta);

            sendJson(res, 200, { success: true, transcriptPath: meta.transcriptPath, segments });
        } catch (err) {
            sendJson(res, 500, { success: false, error: err.message });
        }
        return true;
    }

    // 7. Pipeline YouTube ciblé (Transcript-First)
    if (cleanUrl === '/api/youtube/find-candidates' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            if (!body.url) throw new Error('URL YouTube requise.');
            const result = await findCandidatesFromTranscript({
                url: body.url,
                query: body.query || '',
                lang: body.lang || 'fr'
            });
            sendJson(res, 200, { success: true, ...result });
        } catch (err) {
            sendJson(res, 500, { success: false, error: err.message });
        }
        return true;
    }

    if (cleanUrl === '/api/youtube/verify-visual' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            if (!body.url || !body.query) throw new Error('url et query requis.');
            const result = await verifyVisualSegment({
                url: body.url,
                start: body.start || '00:00',
                end: body.end || '00:20',
                query: body.query,
                fps: Number(body.fps) || 1
            });
            sendJson(res, 200, { success: true, ...result });
        } catch (err) {
            sendJson(res, err.statusCode === 429 ? 429 : 500, {
                success: false,
                rateLimited: err.statusCode === 429,
                error: err.message
            });
        }
        return true;
    }

    // 8. Rendu segmenté d'une seule scène
    if (cleanUrl === '/api/hybrid/render-scene' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            const projectId = safeId(body.projectId);
            const sceneId = safeId(body.sceneId, 'scene_01');
            const projectDir = getProjectDir(userDataDir, projectId);
            const htmlPath = path.join(projectDir, 'scenes', `${sceneId}.html`);
            if (!fs.existsSync(htmlPath)) throw new Error(`Scène introuvable : ${sceneId}.html`);

            const hotlinks = checkRemoteHotlinks(htmlPath);
            if (hotlinks.length > 0 && !body.allowHotlinks) {
                sendJson(res, 409, {
                    success: false,
                    error: 'URLs distantes détectées dans la scène. Téléchargez-les en local avant le rendu.',
                    hotlinks
                });
                return true;
            }

            const ext = body.transparent ? 'webm' : 'mp4';
            const outPath = path.join(projectDir, 'renders', `${sceneId}.${ext}`);
            fs.mkdirSync(path.dirname(outPath), { recursive: true });

            const args = [path.join(SCRIPTS_DIR, 'render.cjs'), htmlPath, '--out', outPath];
            if (body.width) args.push('--width', String(body.width));
            if (body.height) args.push('--height', String(body.height));
            if (body.fps) args.push('--fps', String(body.fps));
            if (body.transparent) args.push('--transparent');

            const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
            let stderr = '';
            child.stderr.on('data', d => { stderr += d.toString(); });
            child.on('close', (code) => {
                if (code !== 0) {
                    return sendJson(res, 500, { success: false, error: stderr.slice(-500) || `Rendu échoué (code ${code})` });
                }
                const relOut = path.relative(userDataDir, outPath).replace(/\\/g, '/');
                const meta = readProjectMeta(projectDir, projectId);
                meta.scenes = meta.scenes.map(s => s.sceneId === sceneId ? { ...s, status: 'rendered', renderedPath: relOut } : s);
                writeProjectMeta(projectDir, meta);
                sendJson(res, 200, { success: true, renderedPath: relOut });
            });
        } catch (err) {
            sendJson(res, 500, { success: false, error: err.message });
        }
        return true;
    }

    // 9. Assemblage FFmpeg final par chapitres
    if (cleanUrl === '/api/project/assemble' && req.method === 'POST') {
        try {
            const body = await readJsonBody(req);
            const projectId = safeId(body.projectId);
            const projectDir = getProjectDir(userDataDir, projectId);
            const meta = readProjectMeta(projectDir, projectId);

            const segments = (Array.isArray(body.segments) && body.segments.length > 0)
                ? body.segments.map(s => ({ ...s, path: path.resolve(userDataDir, s.path) }))
                : meta.scenes.filter(s => s.renderedPath).map(s => ({ path: path.resolve(userDataDir, s.renderedPath) }));

            if (segments.length === 0) throw new Error('Aucune scène rendue à assembler.');
            const outPath = path.join(userDataDir, '08_Rendus', `${projectId}_final.mp4`);
            const audioPath = body.audioPath ? path.resolve(userDataDir, body.audioPath) : null;
            const resConcat = concatSegments({ segments, out: outPath, audio: audioPath, reencode: Boolean(body.reencode) });

            sendJson(res, 200, {
                success: true,
                out: path.relative(userDataDir, resConcat.out).replace(/\\/g, '/'),
                segments: resConcat.segments
            });
        } catch (err) {
            sendJson(res, 500, { success: false, error: err.message });
        }
        return true;
    }

    return false;
}

module.exports = { handleHybridRoute };
