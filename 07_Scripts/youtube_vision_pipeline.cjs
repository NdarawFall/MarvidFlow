/**
 * 07_Scripts/youtube_vision_pipeline.cjs
 * Pipeline d'analyse visuelle YouTube : Transcript-First + Gemini API Free Tier (Section 6).
 *
 * Étapes :
 *   1. Récupération transcript local via youtube_clip.cjs (0 IA, 0 coût)
 *   2. Filtrage texte par mots-clés -> fenêtres candidates
 *   3. Extraction courte via yt-dlp (±4s marge) + frames FFmpeg (1 FPS)
 *   4. Vérification visuelle ciblée via Gemini API (GEMINI_MODEL configurable, cache JSON persistant, gestion HTTP 429)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const USER_DATA_DIR = process.env.VIBE_USER_DATA || ROOT_DIR;
const CACHE_DIR = path.join(USER_DATA_DIR, '01_Assets', 'Videos', 'YouTube', '_vision_cache');
const CACHE_FILE = path.join(CACHE_DIR, 'cache.json');
const CONFIG_PATH = process.env.VIBE_USER_DATA
    ? path.join(USER_DATA_DIR, 'api_config.json')
    : path.join(ROOT_DIR, '07_Scripts', 'api_config.json');

function getFfmpegPath() {
    try {
        const installer = require('@ffmpeg-installer/ffmpeg');
        if (installer && installer.path && fs.existsSync(installer.path)) return installer.path;
    } catch (e) {}
    return 'ffmpeg';
}

function loadConfig() {
    try {
        if (fs.existsSync(CONFIG_PATH)) return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch (e) {}
    return {};
}

function getGeminiConfig() {
    const cfg = loadConfig();
    const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || cfg.google_api_key || '').trim();
    const model = (process.env.GEMINI_MODEL || cfg.gemini_model || '').trim();
    return { apiKey, model };
}

function extractVideoId(url) {
    const m = String(url || '').match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : crypto.createHash('sha1').update(String(url || '')).digest('hex').slice(0, 11);
}

function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const mm = String(Math.floor(s / 60)).padStart(2, '0');
    const ss = String(s % 60).padStart(2, '0');
    return `${mm}:${ss}`;
}

function parseTimeToSec(val) {
    if (typeof val === 'number') return val;
    const parts = String(val || '0').trim().split(':').map(Number);
    if (parts.some(Number.isNaN)) return 0;
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
    return parts[0] || 0;
}

function loadCache() {
    try {
        if (fs.existsSync(CACHE_FILE)) return JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    } catch (e) {}
    return {};
}

function saveCache(cache) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
}

function makeCacheKey(videoId, startSec, endSec, query) {
    return `${videoId}|${Math.floor(startSec)}|${Math.floor(endSec)}|${String(query || '').trim().toLowerCase()}`;
}

async function findCandidatesFromTranscript({ url, query, lang = 'fr', marginSec = 4 }) {
    const res = spawnSync(process.execPath, [
        path.join(__dirname, 'youtube_clip.cjs'),
        '--transcript', url,
        '--lang', lang
    ], { encoding: 'utf8', timeout: 120000 });

    if (res.status !== 0) {
        throw new Error(`Transcript YouTube indisponible : ${(res.stderr || res.stdout || '').trim()}`);
    }

    const rawText = res.stdout || '';
    const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const terms = String(query || '').toLowerCase().split(/\s+/).filter(w => w.length >= 2);
    const candidates = [];

    for (const line of lines) {
        // Formats courants : [00:12] texte ou 00:12:34 texte ou 00:12 --> 00:15 texte
        const m = line.match(/^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*(?:-->\s*(\d{1,2}:\d{2}(?::\d{2})?))?\s*(.+)$/);
        if (!m) continue;
        const text = m[3];
        const lower = text.toLowerCase();
        const score = terms.reduce((acc, t) => acc + (lower.includes(t) ? 1 : 0), 0);
        if (terms.length === 0 || score > 0) {
            const start = Math.max(0, parseTimeToSec(m[1]) - marginSec);
            const end = parseTimeToSec(m[2] || m[1]) + marginSec + 6;
            candidates.push({
                startSec: start,
                endSec: end,
                start: formatMMSS(start),
                end: formatMMSS(end),
                score,
                excerpt: text.slice(0, 180)
            });
        }
    }

    candidates.sort((a, b) => b.score - a.score || a.startSec - b.startSec);
    return {
        videoId: extractVideoId(url),
        url,
        query,
        totalMatches: candidates.length,
        candidates: candidates.slice(0, 10)
    };
}

function extractFrames(videoPath, outDir, fps = 1, maxFrames = 20) {
    fs.mkdirSync(outDir, { recursive: true });
    const ffmpeg = getFfmpegPath();
    const pattern = path.join(outDir, 'frame_%03d.jpg');
    const r = spawnSync(ffmpeg, [
        '-y', '-i', videoPath,
        '-vf', `fps=${fps},scale=640:-2`,
        '-frames:v', String(maxFrames),
        '-q:v', '6',
        pattern
    ], { encoding: 'utf8', timeout: 60000 });
    if (r.status !== 0) throw new Error(`Extraction frames FFmpeg échouée : ${(r.stderr || '').slice(-400)}`);
    return fs.readdirSync(outDir)
        .filter(f => f.startsWith('frame_') && f.endsWith('.jpg'))
        .sort()
        .map((f, idx) => ({ file: path.join(outDir, f), offsetSec: idx / fps }));
}

function callGeminiVision({ apiKey, model, query, startSec, frames }) {
    return new Promise((resolve, reject) => {
        const parts = [{
            text: `Tu analyses des images horodatées extraites d'un extrait vidéo YouTube pour trouver le passage correspondant à : "${query}".\n` +
                  `Réponds UNIQUEMENT en JSON strict : {"start":"MM:SS","end":"MM:SS","confidence":0.0,"reason":"..."}`
        }];
        for (const fr of frames) {
            parts.push({ text: `Image à ${formatMMSS(startSec + fr.offsetSec)}` });
            parts.push({
                inlineData: {
                    mimeType: 'image/jpeg',
                    data: fs.readFileSync(fr.file).toString('base64')
                }
            });
        }

        const body = JSON.stringify({
            contents: [{ parts }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
        });

        const req = https.request({
            hostname: 'generativelanguage.googleapis.com',
            path: `/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
        }, (res) => {
            let data = '';
            res.on('data', c => { data += c; });
            res.on('end', () => {
                if (res.statusCode === 429) {
                    const err = new Error('Quota Gemini Free Tier atteint (HTTP 429). Aucune facturation automatique — réessayez plus tard.');
                    err.statusCode = 429;
                    return reject(err);
                }
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    return reject(new Error(`Erreur Gemini HTTP ${res.statusCode} : ${data.slice(0, 300)}`));
                }
                try {
                    const parsed = JSON.parse(data);
                    const text = parsed.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
                    resolve(JSON.parse(text));
                } catch (e) {
                    reject(new Error(`Réponse Gemini JSON invalide : ${e.message}`));
                }
            });
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

async function verifyVisualSegment({ url, start, end, query, fps = 1 }) {
    const videoId = extractVideoId(url);
    const startSec = parseTimeToSec(start);
    const endSec = parseTimeToSec(end);
    const cacheKey = makeCacheKey(videoId, startSec, endSec, query);
    const cache = loadCache();

    if (cache[cacheKey]) {
        return { ...cache[cacheKey], fromCache: true };
    }

    const { apiKey, model } = getGeminiConfig();
    if (!apiKey) throw new Error('Clé Google AI Studio manquante (google_api_key / GEMINI_API_KEY).');
    if (!model) throw new Error('Variable GEMINI_MODEL non configurée (Paramètres ou .env).');

    const workDir = path.join(CACHE_DIR, `${videoId}_${Math.floor(startSec)}_${Math.floor(endSec)}`);
    fs.mkdirSync(workDir, { recursive: true });
    const clipPath = path.join(workDir, 'clip.mp4');

    if (!fs.existsSync(clipPath) || fs.statSync(clipPath).size === 0) {
        const dl = spawnSync(process.execPath, [
            path.join(__dirname, 'youtube_clip.cjs'),
            '--download', url,
            '--start', formatMMSS(startSec),
            '--end', formatMMSS(endSec),
            '--out', clipPath
        ], { encoding: 'utf8', timeout: 180000 });
        if (dl.status !== 0 || !fs.existsSync(clipPath)) {
            throw new Error(`Téléchargement extrait échoué : ${(dl.stderr || dl.stdout || '').slice(-400)}`);
        }
    }

    const framesDir = path.join(workDir, 'frames');
    const frames = extractFrames(clipPath, framesDir, fps, 20);
    const result = await callGeminiVision({ apiKey, model, query, startSec, frames });
    const payload = {
        videoId,
        clipPath,
        start: result.start || formatMMSS(startSec),
        end: result.end || formatMMSS(endSec),
        confidence: typeof result.confidence === 'number' ? result.confidence : 0,
        reason: result.reason || '',
        model,
        analyzedAt: new Date().toISOString()
    };

    cache[cacheKey] = payload;
    saveCache(cache);
    return { ...payload, fromCache: false };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const mode = args[0];
    const url = args.includes('--url') ? args[args.indexOf('--url') + 1] : '';
    const query = args.includes('--query') ? args[args.indexOf('--query') + 1] : '';
    const start = args.includes('--start') ? args[args.indexOf('--start') + 1] : '00:00';
    const end = args.includes('--end') ? args[args.indexOf('--end') + 1] : '00:20';

    (async () => {
        if (mode === '--candidates' && url) {
            console.log(JSON.stringify(await findCandidatesFromTranscript({ url, query }), null, 2));
        } else if (mode === '--verify' && url && query) {
            console.log(JSON.stringify(await verifyVisualSegment({ url, start, end, query }), null, 2));
        } else {
            console.log('Usage:');
            console.log('  node 07_Scripts/youtube_vision_pipeline.cjs --candidates --url <URL> --query <MOTS>');
            console.log('  node 07_Scripts/youtube_vision_pipeline.cjs --verify --url <URL> --start MM:SS --end MM:SS --query <DESC>');
        }
    })().catch(err => {
        console.error(`[ERREUR] ${err.message}`);
        process.exit(err.statusCode === 429 ? 2 : 1);
    });
}

module.exports = { findCandidatesFromTranscript, verifyVisualSegment, getGeminiConfig };
