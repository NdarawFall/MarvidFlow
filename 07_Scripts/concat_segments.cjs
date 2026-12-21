/**
 * 07_Scripts/concat_segments.cjs
 * Assemblage FFmpeg modulaire par chapitres/scènes :
 *   - Concaténation de segments vidéo (re-encodage homogène si nécessaire ou -c copy)
 *   - Support des boucles (-stream_loop -1 -t <duration>)
 *   - Support optionnel d'une piste audio finale mixée
 *
 * Usage CLI :
 *   node 07_Scripts/concat_segments.cjs --manifest segments.json --out 08_Rendus/final.mp4
 *   node 07_Scripts/concat_segments.cjs --inputs s1.mp4,s2.mp4 --out final.mp4 [--audio mix.mp3]
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

function getFfmpegPath() {
    try {
        const installer = require('@ffmpeg-installer/ffmpeg');
        if (installer && installer.path && fs.existsSync(installer.path)) return installer.path;
    } catch (e) {}
    return 'ffmpeg';
}

function runFfmpeg(args) {
    const ffmpeg = getFfmpegPath();
    const res = spawnSync(ffmpeg, args, { encoding: 'utf8', timeout: 600000 });
    if (res.status !== 0) {
        throw new Error(`FFmpeg a échoué : ${(res.stderr || '').slice(-600)}`);
    }
}

function prepareSegment(seg, tempDir, idx) {
    const absIn = path.resolve(seg.path);
    if (!fs.existsSync(absIn)) throw new Error(`Segment introuvable : ${absIn}`);

    if (seg.loop && seg.duration) {
        const looped = path.join(tempDir, `seg_${idx}_loop.mp4`);
        runFfmpeg([
            '-y', '-stream_loop', '-1', '-i', absIn,
            '-t', String(seg.duration),
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an',
            looped
        ]);
        return looped;
    }

    if (seg.overlay && seg.base) {
        const absBase = path.resolve(seg.base);
        const overlaid = path.join(tempDir, `seg_${idx}_overlay.mp4`);
        runFfmpeg([
            '-y', '-i', absBase, '-i', absIn,
            '-filter_complex', '[0:v][1:v]overlay=0:0:shortest=1[v]',
            '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
            overlaid
        ]);
        return overlaid;
    }

    return absIn;
}

function concatSegments({ segments, out, audio = null, reencode = false }) {
    if (!Array.isArray(segments) || segments.length === 0) {
        throw new Error('Aucun segment fourni.');
    }
    const absOut = path.resolve(out);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marvid-concat-'));

    try {
        const prepared = segments.map((seg, i) => prepareSegment(
            typeof seg === 'string' ? { path: seg } : seg,
            tempDir,
            i
        ));

        const listFile = path.join(tempDir, 'concat.txt');
        const listContent = prepared
            .map(p => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`)
            .join('\n');
        fs.writeFileSync(listFile, listContent, 'utf8');

        const concatOut = audio ? path.join(tempDir, 'video_only.mp4') : absOut;
        const videoCodecArgs = reencode
            ? ['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30']
            : ['-c', 'copy'];

        runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listFile, ...videoCodecArgs, concatOut]);

        if (audio) {
            const absAudio = path.resolve(audio);
            if (!fs.existsSync(absAudio)) throw new Error(`Audio introuvable : ${absAudio}`);
            runFfmpeg([
                '-y', '-i', concatOut, '-i', absAudio,
                '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest',
                absOut
            ]);
        }

        return { out: absOut, segments: prepared.length, audio: audio ? path.resolve(audio) : null };
    } finally {
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (e) {}
    }
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const getArg = (flag) => {
        const i = args.indexOf(flag);
        return i !== -1 && args[i + 1] ? args[i + 1] : null;
    };
    const manifest = getArg('--manifest');
    const inputs = getArg('--inputs');
    const out = getArg('--out');
    const audio = getArg('--audio');
    const reencode = args.includes('--reencode');

    if (!out || (!manifest && !inputs)) {
        console.log('Usage: node 07_Scripts/concat_segments.cjs (--manifest <json> | --inputs a.mp4,b.mp4) --out <final.mp4> [--audio <mix.mp3>] [--reencode]');
        process.exit(1);
    }

    try {
        let segments = [];
        let manifestAudio = audio;
        if (manifest) {
            const data = JSON.parse(fs.readFileSync(path.resolve(manifest), 'utf8'));
            segments = data.segments || [];
            if (!manifestAudio && data.audio) manifestAudio = data.audio;
        } else {
            segments = inputs.split(',').map(s => s.trim()).filter(Boolean);
        }
        const res = concatSegments({ segments, out, audio: manifestAudio, reencode });
        console.log(`[OK] ${res.segments} segments assemblés -> ${res.out}`);
        process.exit(0);
    } catch (err) {
        console.error(`[ERREUR] ${err.message}`);
        process.exit(1);
    }
}

module.exports = { concatSegments };
