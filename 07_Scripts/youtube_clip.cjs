/**
 * 07_Scripts/youtube_clip.cjs
 * Utilitaire pour inspecter, transcrire et extraire des vidéos YouTube
 * 
 * Fonctionnalités :
 * 1. Informations vidéo (--info <url>)
 * 2. Transcription horodatée (--transcript <url> [--lang fr|en])
 * 3. Téléchargement d'un extrait ou de la vidéo complète (--download <url> [--start HH:MM:SS] [--end HH:MM:SS] [--out <chemin>])
 * 4. Téléchargement de la miniature HD (--thumbnail <url> [--out <chemin>])
 * 
 * Utilise yt-dlp natif et le binaire FFmpeg embarqué de @ffmpeg-installer/ffmpeg
 */

const { spawn, spawnSync, execSync, exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

function resolveYtDlpRunner() {
    const bundledCandidates = [];
    if (process.resourcesPath) bundledCandidates.push(path.join(process.resourcesPath, 'bin', 'yt-dlp.exe'));
    bundledCandidates.push(path.join(__dirname, '..', 'resources', 'bin', 'yt-dlp.exe'));
    const candidates = process.env.YT_DLP_PATH
        ? [[process.env.YT_DLP_PATH, []]]
        : (process.platform === 'win32'
            ? [...bundledCandidates.filter(fs.existsSync).map(file => [file, []]), ...findWindowsPythonScripts(), ['yt-dlp.exe', []], ['yt-dlp', []], ['py', ['-m', 'yt_dlp']], ['python', ['-m', 'yt_dlp']]]
            : [['yt-dlp', []], ['python3', ['-m', 'yt_dlp']], ['python', ['-m', 'yt_dlp']]]);
    for (const [command, prefixArgs] of candidates) {
        try {
            const resolvedCommand = findExecutableOnPath(command) || command;
            const result = spawnSync(resolvedCommand, [...prefixArgs, '--version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
            if (result.status === 0 && String(result.stdout || '').trim()) {
                return { command: resolvedCommand, prefixArgs, version: String(result.stdout).trim().split(/\r?\n/)[0] };
            }
            // L'environnement de développement peut interdire l'exécution des
            // binaires externes (EPERM) tout en laissant le fichier installé.
            if (result.error?.code === 'EPERM' && path.isAbsolute(resolvedCommand) && fs.existsSync(resolvedCommand) && /^yt-dlp(?:\.exe)?$/i.test(path.basename(resolvedCommand))) {
                return { command: resolvedCommand, prefixArgs, version: 'Installé (version non vérifiée ici)', unverified: true };
            }
        } catch (_) {}
    }
    return null;
}

function findWindowsPythonScripts() {
    const candidates = [];
    const roots = [
        process.env.APPDATA && path.join(process.env.APPDATA, 'Python'),
        process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python')
    ].filter(Boolean);
    for (const root of roots) {
        try {
            for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
                if (!entry.isDirectory() || !/^Python\d+$/i.test(entry.name)) continue;
                const executable = path.join(root, entry.name, 'Scripts', 'yt-dlp.exe');
                if (fs.existsSync(executable)) candidates.push([executable, []]);
            }
        } catch (_) {}
    }
    return candidates;
}

function findExecutableOnPath(command) {
    if (path.isAbsolute(command)) return fs.existsSync(command) ? command : null;
    const extensions = process.platform === 'win32'
        ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';')
        : [''];
    const commandHasExtension = Boolean(path.extname(command));
    for (const directory of String(process.env.PATH || '').split(path.delimiter)) {
        if (!directory) continue;
        const cleanDirectory = directory.replace(/^"|"$/g, '');
        const exactCandidate = path.join(cleanDirectory, command);
        if (fs.existsSync(exactCandidate)) return exactCandidate;
        if (commandHasExtension) continue;
        for (const extension of extensions) {
            const candidate = path.join(cleanDirectory, command + extension.toLowerCase());
            if (fs.existsSync(candidate)) return candidate;
            const upperCandidate = path.join(cleanDirectory, command + extension.toUpperCase());
            if (fs.existsSync(upperCandidate)) return upperCandidate;
        }
    }
    return null;
}

function getYtDlpAvailability() {
    const runner = resolveYtDlpRunner();
    return runner
        ? { available: true, version: runner.version, unverified: Boolean(runner.unverified), ...(runner.unverified ? { error: 'Le binaire est présent, mais l’environnement actuel interdit de vérifier sa version.' } : {}) }
        : { available: false, version: null, error: 'yt-dlp est absent de cette installation. Réinstalle MarvidFlow depuis un installateur complet ou contacte le support.' };
}

function spawnYtDlp(args, options = {}) {
    const runner = resolveYtDlpRunner();
    if (!runner) {
        const error = new Error(getYtDlpAvailability().error);
        error.code = 'YTDLP_NOT_FOUND';
        throw error;
    }
    return spawn(runner.command, [...runner.prefixArgs, ...args], { windowsHide: true, ...options });
}

function formatYtDlpSpawnError(error) {
    if (error?.code === 'EPERM') return new Error('yt-dlp est installé, mais Windows ou l’environnement courant a refusé son exécution (EPERM). Vérifie les autorisations de lancement du binaire.');
    if (error?.code === 'ENOENT') return new Error(getYtDlpAvailability().error);
    return error;
}

function readVideoJson(url, maxBuffer = 10 * 1024 * 1024) {
    const cleanUrl = sanitizeYoutubeUrl(url);
    if (!cleanUrl) return Promise.reject(new Error('URL YouTube invalide ou manquante'));
    return new Promise((resolve, reject) => {
        let stdout = '';
        let stderr = '';
        let size = 0;
        let proc;
        try { proc = spawnYtDlp(['--dump-single-json', '--no-warnings', '--no-playlist', cleanUrl]); }
        catch (error) { reject(error); return; }
        proc.stdout.on('data', chunk => {
            size += chunk.length;
            if (size > maxBuffer) { proc.kill(); reject(new Error('Les métadonnées YouTube dépassent la taille autorisée.')); return; }
            stdout += chunk.toString();
        });
        proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
        proc.on('error', error => reject(formatYtDlpSpawnError(error)));
        proc.on('close', code => {
            if (code !== 0) return reject(new Error(`yt-dlp n’a pas pu lire cette vidéo. ${stderr.trim().slice(-500)}`));
            try { resolve(JSON.parse(stdout)); }
            catch (_) { reject(new Error('yt-dlp a renvoyé des métadonnées vidéo illisibles.')); }
        });
    });
}

// Résolution de FFmpeg
let verifiedFfmpegPath = null;
function getFfmpegPath() {
    if (verifiedFfmpegPath) return verifiedFfmpegPath;

    const candidates = [];
    if (process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);
    try {
        const installer = require('@ffmpeg-installer/ffmpeg');
        if (installer?.path) candidates.push(installer.path);
    } catch (_) {}
    candidates.push(path.join(__dirname, '..', 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe'));
    const systemFfmpeg = findExecutableOnPath(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
        || findExecutableOnPath('ffmpeg');
    if (systemFfmpeg) candidates.push(systemFfmpeg);
    candidates.push('ffmpeg');

    let lastFailure = '';
    for (const candidate of [...new Set(candidates)]) {
        if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) continue;
        const check = spawnSync(candidate, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
        if (check.status === 0 && /ffmpeg version/i.test(`${check.stdout || ''}\n${check.stderr || ''}`)) {
            verifiedFfmpegPath = candidate;
            console.info(`[YouTube] FFmpeg validé : ${candidate}`);
            return verifiedFfmpegPath;
        }
        lastFailure = check.error?.message || `code ${check.status ?? 'inconnu'}`;
    }
    throw new Error(`FFmpeg est introuvable ou ne démarre pas. Vérifie FFMPEG_PATH ou l’installation de FFmpeg. Dernière erreur : ${lastFailure || 'aucun exécutable détecté'}`);
}

// Nettoyage / normalisation d'URL YouTube
function sanitizeYoutubeUrl(url) {
    if (!url) return '';
    let cleaned = url.trim();
    // Support youtube.com/shorts/xxx -> youtube.com/watch?v=xxx
    const shortsMatch = cleaned.match(/youtube\.com\/shorts\/([a-zA-Z0-9_\-]+)/);
    if (shortsMatch) {
        return `https://www.youtube.com/watch?v=${shortsMatch[1]}`;
    }
    // youtu.be/xxx
    const youtuMatch = cleaned.match(/youtu\.be\/([a-zA-Z0-9_\-]+)/);
    if (youtuMatch) {
        return `https://www.youtube.com/watch?v=${youtuMatch[1]}`;
    }
    return cleaned;
}

// Récupération des métadonnées (titre, durée, miniature, etc.)
function getVideoInfo(url) {
    return readVideoJson(url).then(info => ({
                    id: info.id,
                    title: info.title,
                    duration: info.duration,
                    durationFormatted: formatSeconds(info.duration || 0),
                    uploader: info.uploader || info.channel || '',
                    thumbnail: info.thumbnail || '',
                    subtitles: Object.keys(info.subtitles || {}),
                    autoCaptions: Object.keys(info.automatic_captions || {}),
                    description: (info.description || '').slice(0, 300)
                }));
}

// Formatage secondes -> HH:MM:SS
function formatSeconds(sec) {
    const s = Math.floor(sec);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

// Récupération complète et export des données de la vidéo (titre, tags, stats, description, etc.)
function getVideoData({ url, outputPath = null }) {
    return readVideoJson(url, 15 * 1024 * 1024).then(raw => {
                const data = {
                    id: raw.id,
                    title: raw.title,
                    description: raw.description || '',
                    uploader: raw.uploader || raw.channel || '',
                    uploaderId: raw.uploader_id || '',
                    channelUrl: raw.channel_url || '',
                    duration: raw.duration,
                    durationFormatted: formatSeconds(raw.duration || 0),
                    viewCount: raw.view_count || 0,
                    likeCount: raw.like_count || 0,
                    uploadDate: raw.upload_date || '',
                    tags: Array.isArray(raw.tags) ? raw.tags : [],
                    categories: Array.isArray(raw.categories) ? raw.categories : [],
                    thumbnail: raw.thumbnail || '',
                    webpageUrl: raw.webpage_url || sanitizeYoutubeUrl(url),
                    fps: raw.fps || 30,
                    resolution: raw.resolution || (raw.width && raw.height ? `${raw.width}x${raw.height}` : '1080p')
                };

                let savedPath = null;
                let relPath = null;
                if (outputPath) {
                    const rootDir = process.env.VIBE_USER_DATA || path.resolve(__dirname, '..');
                    savedPath = path.isAbsolute(outputPath) ? outputPath : path.resolve(rootDir, outputPath);
                    const targetDir = path.dirname(savedPath);
                    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
                    fs.writeFileSync(savedPath, JSON.stringify(data, null, 2), 'utf8');
                    relPath = path.relative(rootDir, savedPath).replace(/\\/g, '/');
                }

                return {
                    success: true,
                    data,
                    savedPath,
                    relativePath: relPath
                };
    });
}

// Parseur basique pour format VTT
function parseVttSubtitles(vttContent) {
    const lines = vttContent.replace(/\r\n/g, '\n').split('\n');
    const cues = [];
    let currentCue = null;

    const timeRegex = /((?:\d{2}:)?\d{2}:\d{2}[\.,]\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}[\.,]\d{3})/;

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('WEBVTT') || line.startsWith('NOTE')) continue;

        const timeMatch = line.match(timeRegex);
        if (timeMatch) {
            if (currentCue && currentCue.text) {
                cues.push(currentCue);
            }
            currentCue = {
                start: timeMatch[1].replace(',', '.'),
                end: timeMatch[2].replace(',', '.'),
                text: ''
            };
        } else if (currentCue) {
            const cleanText = line.replace(/<[^>]+>/g, '').trim();
            if (cleanText) {
                if (currentCue.text) currentCue.text += ' ' + cleanText;
                else currentCue.text = cleanText;
            }
        }
    }
    if (currentCue && currentCue.text) {
        cues.push(currentCue);
    }

    // Déduplication des répétitions VTT courantes de YouTube
    const deduplicated = [];
    let lastText = '';
    for (const cue of cues) {
        if (cue.text !== lastText) {
            deduplicated.push(cue);
            lastText = cue.text;
        }
    }
    return deduplicated;
}

// Récupération de la transcription
function getVideoTranscript(url, preferredLang = 'fr') {
    return new Promise((resolve, reject) => {
        const cleanUrl = sanitizeYoutubeUrl(url);
        if (!cleanUrl) return reject(new Error('URL YouTube invalide ou manquante'));

        const tempDir = os.tmpdir();
        const baseName = `yt_sub_${Date.now()}`;
        const outPattern = path.join(tempDir, `${baseName}.%(ext)s`);

        // Priorité : langue demandée, puis français, puis anglais
        const subLangs = `${preferredLang},fr,en,fr-orig,en-orig`;

        const args = [
            '--write-auto-subs',
            '--write-subs',
            '--sub-langs', subLangs,
            '--sub-format', 'vtt',
            '--skip-download',
            '--no-warnings',
            '--output', outPattern,
            cleanUrl
        ];

        const proc = spawnYtDlp(args);
        let stderrData = '';

        proc.stderr.on('data', d => { stderrData += d.toString(); });

        proc.on('close', code => {
            // Recherche du fichier .vtt généré dans tempDir
            const files = fs.readdirSync(tempDir);
            const subFile = files.find(f => f.startsWith(baseName) && f.endsWith('.vtt'));

            if (!subFile) {
                return resolve({
                    success: false,
                    message: 'Aucun sous-titre ni transcription automatique trouvée pour cette vidéo.',
                    cues: []
                });
            }

            const fullPath = path.join(tempDir, subFile);
            try {
                const content = fs.readFileSync(fullPath, 'utf8');
                const cues = parseVttSubtitles(content);

                // Nettoyage du fichier temporaire
                try { fs.unlinkSync(fullPath); } catch (e) {}

                resolve({
                    success: true,
                    subtitleFile: subFile,
                    count: cues.length,
                    cues: cues
                });
            } catch (err) {
                reject(new Error(`Erreur lecture sous-titres : ${err.message}`));
            }
        });
    });
}

// Téléchargement direct de la miniature YouTube en haute résolution
function downloadThumbnail({ url, outputPath = null }) {
    return new Promise(async (resolve, reject) => {
        try {
            const cleanUrl = sanitizeYoutubeUrl(url);
            if (!cleanUrl) return reject(new Error('URL YouTube invalide'));

            let videoId = '';
            const matchV = cleanUrl.match(/[?&]v=([a-zA-Z0-9_\-]+)/);
            if (matchV) videoId = matchV[1];
            else {
                const matchShort = cleanUrl.match(/youtu\.be\/([a-zA-Z0-9_\-]+)/);
                if (matchShort) videoId = matchShort[1];
            }

            const dataRoot = process.env.VIBE_USER_DATA || path.resolve(__dirname, '..');
            const assetsDir = path.join(dataRoot, '01_Assets', 'Images');
            if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir, { recursive: true });

            let targetOut = outputPath;
            if (!targetOut) {
                targetOut = path.join(assetsDir, `youtube_thumb_${videoId || Date.now()}.jpg`);
            } else if (!path.isAbsolute(targetOut)) {
                targetOut = path.join(dataRoot, targetOut);
            }

            const targetDir = path.dirname(targetOut);
            if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });

            console.log(`[YouTube Thumbnail] Téléchargement de la miniature pour : ${cleanUrl}`);

            const proc = spawnYtDlp(['--no-warnings', '--skip-download', '--write-thumbnail', '--convert-thumbnails', 'jpg', '-o', `${targetOut.replace(/\.jpg$/i, '')}.%(ext)s`, cleanUrl], { stdio: ['ignore', 'pipe', 'pipe'] });
            let stderr = '';
            proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
            proc.on('error', err => reject(formatYtDlpSpawnError(err)));
            proc.on('close', code => {
                if (code !== 0) {
                    if (videoId) {
                        const https = require('https');
                        const cdnUrl = `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`;
                        const file = fs.createWriteStream(targetOut);
                        https.get(cdnUrl, (res) => {
                            if (res.statusCode === 200) {
                                res.pipe(file);
                                file.on('finish', () => {
                                    file.close(() => {
                                        const rel = path.relative(dataRoot, targetOut).replace(/\\/g, '/');
                                        return resolve({ success: true, localPath: targetOut, relativePath: rel, videoId });
                                    });
                                });
                            } else {
                                const fallbackUrl = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
                                const fbFile = fs.createWriteStream(targetOut);
                                https.get(fallbackUrl, (fbRes) => {
                                    fbRes.pipe(fbFile);
                                    fbFile.on('finish', () => {
                                        fbFile.close(() => {
                                            const rel = path.relative(dataRoot, targetOut).replace(/\\/g, '/');
                                            resolve({ success: true, localPath: targetOut, relativePath: rel, videoId });
                                        });
                                    });
                                }).on('error', reject);
                            }
                        }).on('error', reject);
                        return;
                    }
                    return reject(new Error(`Erreur téléchargement miniature : ${stderr.trim().slice(-500) || `yt-dlp code ${code}`}`));
                }

                if (fs.existsSync(targetOut)) {
                    const rel = path.relative(dataRoot, targetOut).replace(/\\/g, '/');
                    return resolve({ success: true, localPath: targetOut, relativePath: rel, videoId });
                }

                const baseWithoutExt = targetOut.replace(/\.jpg$/i, '');
                const found = [baseWithoutExt + '.jpg', baseWithoutExt + '.webp', baseWithoutExt + '.png'].find(p => fs.existsSync(p));
                if (found) {
                    const rel = path.relative(dataRoot, found).replace(/\\/g, '/');
                    return resolve({ success: true, localPath: found, relativePath: rel, videoId });
                }

                reject(new Error("La miniature n'a pas pu être trouvée après extraction."));
            });
        } catch (e) {
            reject(e);
        }
    });
}

// Téléchargement d'une vidéo complète ou d'un extrait précis
function downloadClip({ url, start, end, outputPath, format = 'mp4', mute = false, maxHeight = 1080, onProgress = null, optimize = true }) {
    return new Promise((resolve, reject) => {
        const cleanUrl = sanitizeYoutubeUrl(url);
        if (!cleanUrl) return reject(new Error('URL YouTube invalide'));

        const ffmpegPath = getFfmpegPath();
        const rootDir = process.env.VIBE_USER_DATA || path.resolve(__dirname, '..');
        
        let targetOut = outputPath;
        if (!targetOut) {
            const outDir = path.join(rootDir, '01_Assets', 'Videos');
            if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
            const stamp = Date.now().toString().slice(-6);
            targetOut = path.join(outDir, `yt_clip_${stamp}.mp4`);
        } else if (!path.isAbsolute(targetOut)) {
            targetOut = path.resolve(rootDir, targetOut);
        }

        const outDir = path.dirname(targetOut);
        if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

        const args = [
            '--ffmpeg-location', ffmpegPath,
            '--no-playlist',
            '--no-warnings',
            '--newline',
            '--progress'
        ];

        // Extrait précis avec timestamps (ex: 00:01:10 ou 70)
        if (start || end) {
            const s = start || '0';
            const e = end || 'inf';
            args.push('--download-sections', `*${s}-${e}`);
            args.push('--force-keyframes-at-cuts');
        }

        // Sélection vidéo robuste (évite le piège du flux audio seul sur --download-sections)
        const h = parseInt(maxHeight, 10) || 1080;
        const fmtSelector = mute
            ? `bv*[height<=${h}][vcodec^=avc1]/bv*[height<=${h}][ext=mp4]/bv*[height<=${h}]/b[height<=${h}]`
            : `bv*[height<=${h}][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=${h}]+ba/b[height<=${h}][ext=mp4]/b[height<=${h}]/bv*+ba`;
        args.push('-f', fmtSelector);
        args.push('--merge-output-format', 'mp4');
        args.push('-o', targetOut);
        args.push(cleanUrl);

        console.log(`[YouTube Clip] Téléchargement en cours vers : ${targetOut}`);
        if (start || end) {
            console.log(`[YouTube Clip] Extrait ciblé : de ${start || 'début'} à ${end || 'fin'}`);
        }

        let proc;
        try { proc = spawnYtDlp(args); }
        catch (error) { reject(error); return; }
        let logOutput = '';
        let progressBuffer = '';

        const onOutput = chunk => {
            const str = chunk.toString();
            logOutput = (logOutput + str).slice(-12000);
            progressBuffer = (progressBuffer + str).slice(-3000);
            const lines = progressBuffer.split(/\r?\n/);
            progressBuffer = lines.pop() || '';
            for (const line of lines) {
                const match = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/i);
                if (match && typeof onProgress === 'function') onProgress({ percent: Math.max(0, Math.min(100, Number(match[1]))), message: 'Téléchargement depuis YouTube' });
            }
        };

        proc.stdout.on('data', onOutput);
        proc.stderr.on('data', onOutput);
        proc.on('error', error => reject(formatYtDlpSpawnError(error)));

        proc.on('close', code => {
            if (code !== 0 || !fs.existsSync(targetOut)) {
                return reject(new Error(`yt-dlp a échoué (code ${code}). Logs : ${logOutput.slice(-2500)}`));
            }
            if (!fs.statSync(targetOut).size) {
                try { fs.unlinkSync(targetOut); } catch (_) {}
                return reject(new Error('Le fichier téléchargé est vide.'));
            }
            if (typeof onProgress === 'function') onProgress({ percent: 100, message: optimize ? 'Finalisation du fichier' : 'Vérification du fichier téléchargé' });
            if (!optimize) {
                return resolve({
                    success: true,
                    filePath: targetOut,
                    fileName: path.basename(targetOut),
                    relativePath: path.relative(rootDir, targetOut).replace(/\\/g, '/')
                });
            }
            // Contrôle strict : vérifier la présence d'un vrai flux Vidéo (interdit les fichiers audio-seuls) + ré-encodage fluide H.264 sans B-frames (CapCut-grade scrub/playback)
            try {
                const { spawnSync } = require('child_process');
                const probe = spawnSync(ffmpegPath, ['-i', targetOut], { encoding: 'utf8' });
                if (!/Video:/i.test(probe.stderr || '')) {
                    try { fs.unlinkSync(targetOut); } catch (e) {}
                    return reject(new Error(`Le fichier téléchargé ne contient aucun flux vidéo (flux audio seul détecté).`));
                }
                const fastTmp = targetOut + '.fast.mp4';
                const encArgs = [
                    '-y', '-i', targetOut,
                    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
                    '-c:v', 'libx264', '-preset', 'fast', '-crf', '20',
                    '-tune', 'fastdecode', '-bf', '0', '-g', '15',
                    '-pix_fmt', 'yuv420p', '-movflags', '+faststart'
                ];
                if (mute) encArgs.push('-an');
                else encArgs.push('-c:a', 'aac', '-b:a', '128k');
                encArgs.push(fastTmp);
                const encRes = spawnSync(ffmpegPath, encArgs, { encoding: 'utf8' });
                if (encRes.status === 0 && fs.existsSync(fastTmp) && fs.statSync(fastTmp).size > 1000) {
                    fs.renameSync(fastTmp, targetOut);
                } else if (fs.existsSync(fastTmp)) {
                    try { fs.unlinkSync(fastTmp); } catch (e) {}
                }
            } catch (e) {}
            resolve({
                success: true,
                filePath: targetOut,
                fileName: path.basename(targetOut),
                relativePath: path.relative(rootDir, targetOut).replace(/\\/g, '/')
            });
        });
    });
}

// Mode Ligne de Commande (CLI)
if (require.main === module) {
    const args = process.argv.slice(2);

    if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
        console.log(`
===============================================================
🎬 UTILITAIRE YOUTUBE CLIP & TRANSCRIPTION (MarvidFlow)
===============================================================
Usage :
  node 07_Scripts/youtube_clip.cjs --info <url>
  node 07_Scripts/youtube_clip.cjs --thumbnail <url> [--out <fichier.jpg>]
  node 07_Scripts/youtube_clip.cjs --data <url> [--out <fichier.json>]
  node 07_Scripts/youtube_clip.cjs --transcript <url> [--lang fr|en]
  node 07_Scripts/youtube_clip.cjs --download <url> [--start HH:MM:SS] [--end HH:MM:SS] [--out <fichier.mp4>]

Exemples :
  # 1. Télécharger la miniature HD
  node 07_Scripts/youtube_clip.cjs --thumbnail "https://www.youtube.com/watch?v=dQw4w9WgXcQ"

  # 2. Exporter toutes les métadonnées (titre, tags, stats, description)
  node 07_Scripts/youtube_clip.cjs --data "https://www.youtube.com/watch?v=dQw4w9WgXcQ" --out 01_Assets/Images/rickroll_data.json

  # 3. Lire la transcription pour repérer un moment précis
  node 07_Scripts/youtube_clip.cjs --transcript "https://www.youtube.com/watch?v=dQw4w9WgXcQ" --lang en

  # 4. Télécharger un extrait précis de 15 secondes
  node 07_Scripts/youtube_clip.cjs --download "https://www.youtube.com/watch?v=dQw4w9WgXcQ" --start 00:00:10 --end 00:00:25 --out 01_Assets/Videos/rickroll_clip.mp4
===============================================================
        `);
        process.exit(0);
    }

    const getArg = (flag) => {
        const idx = args.indexOf(flag);
        return (idx >= 0 && args[idx + 1]) ? args[idx + 1] : null;
    };

    const url = args.find(a => a.startsWith('http://') || a.startsWith('https://') || a.includes('youtube.com') || a.includes('youtu.be'));

    if (args.includes('--info')) {
        if (!url) {
            console.error('Erreur : veuillez fournir une URL YouTube.');
            process.exit(1);
        }
        getVideoInfo(url)
            .then(info => {
                console.log('\n--- Informations Vidéo ---');
                console.log(`Titre     : ${info.title}`);
                console.log(`Chaîne    : ${info.uploader}`);
                console.log(`Durée     : ${info.durationFormatted} (${info.duration}s)`);
                console.log(`Miniature : ${info.thumbnail}`);
                console.log(`Sous-titres dispo : ${info.subtitles.join(', ') || 'aucun'}`);
                console.log(`Auto-captions     : ${info.autoCaptions.slice(0, 8).join(', ') || 'aucune'}`);
            })
            .catch(err => {
                console.error(err.message);
                process.exit(1);
            });
    } else if (args.includes('--thumbnail') || args.includes('--thumb')) {
        if (!url) {
            console.error('Erreur : veuillez fournir une URL YouTube.');
            process.exit(1);
        }
        const out = getArg('--out');
        downloadThumbnail({ url, outputPath: out })
            .then(res => {
                console.log(`\n🎉 Miniature HD enregistrée : ${res.relativePath}`);
            })
            .catch(err => {
                console.error(`\n❌ Échec téléchargement miniature : ${err.message}`);
                process.exit(1);
            });
    } else if (args.includes('--data') || args.includes('--metadata') || args.includes('--json')) {
        if (!url) {
            console.error('Erreur : veuillez fournir une URL YouTube.');
            process.exit(1);
        }
        const out = getArg('--out');
        getVideoData({ url, outputPath: out })
            .then(res => {
                if (res.relativePath) {
                    console.log(`\n🎉 Données de la vidéo enregistrées dans : ${res.relativePath}`);
                } else {
                    console.log('\n--- Données Complètes de la Vidéo ---');
                    console.log(JSON.stringify(res.data, null, 2));
                }
            })
            .catch(err => {
                console.error(`\n❌ Échec extraction des données : ${err.message}`);
                process.exit(1);
            });
    } else if (args.includes('--transcript')) {
        if (!url) {
            console.error('Erreur : veuillez fournir une URL YouTube.');
            process.exit(1);
        }
        const lang = getArg('--lang') || 'fr';
        console.log(`\nRecherche de la transcription (${lang})...`);
        getVideoTranscript(url, lang)
            .then(res => {
                if (!res.success) {
                    console.log(`⚠️  ${res.message}`);
                    return;
                }
                console.log(`✅ ${res.count} segments trouvés :\n`);
                res.cues.forEach(c => {
                    console.log(`[${c.start} ➔ ${c.end}]  ${c.text}`);
                });
            })
            .catch(err => {
                console.error(err.message);
                process.exit(1);
            });
    } else if (args.includes('--download')) {
        if (!url) {
            console.error('Erreur : veuillez fournir une URL YouTube.');
            process.exit(1);
        }
        const start = getArg('--start');
        const end = getArg('--end');
        const out = getArg('--out');
        const mute = args.includes('--mute');
        const maxHeight = getArg('--max-height') || 1080;

        downloadClip({ url, start, end, outputPath: out, mute, maxHeight })
            .then(res => {
                console.log(`\n🎉 Vidéo prête : ${res.relativePath}`);
            })
            .catch(err => {
                console.error(`\n❌ Échec : ${err.message}`);
                process.exit(1);
            });
    }
}

module.exports = {
    getYtDlpAvailability,
    getVideoInfo,
    getVideoData,
    getVideoTranscript,
    downloadClip,
    downloadThumbnail
};
