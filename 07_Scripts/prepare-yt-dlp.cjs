const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const os = require('os');
const { execFileSync } = require('child_process');

const outputDir = path.resolve(__dirname, '..', 'build', 'yt-dlp-runtime');
const outputFile = path.join(outputDir, 'yt-dlp.exe');

function get(url, redirects = 5) {
    return new Promise((resolve, reject) => {
        https.get(url, { headers: { 'User-Agent': 'MarvidFlow-build' } }, response => {
            if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location && redirects > 0) {
                response.resume();
                return resolve(get(response.headers.location, redirects - 1));
            }
            if (response.statusCode !== 200) {
                response.resume();
                return reject(new Error(`Téléchargement yt-dlp refusé (HTTP ${response.statusCode}) : ${url}`));
            }
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => resolve(Buffer.concat(chunks)));
            response.on('error', reject);
        }).on('error', reject);
    });
}

async function main() {
    if (process.platform !== 'win32') throw new Error('La préparation du binaire yt-dlp est prévue pour le build Windows x64.');
    const release = JSON.parse((await get('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest')).toString('utf8'));
    const assets = new Map((release.assets || []).map(asset => [asset.name, asset.browser_download_url]));
    const exeUrl = assets.get('yt-dlp.exe');
    const sumsUrl = assets.get('SHA2-256SUMS');
    if (!exeUrl || !sumsUrl) throw new Error(`La release ${release.tag_name || 'yt-dlp'} ne contient pas le binaire Windows et son manifeste SHA-256.`);
    const denoRelease = JSON.parse((await get('https://api.github.com/repos/denoland/deno/releases/latest')).toString('utf8'));
    const denoAssetName = 'deno-x86_64-pc-windows-msvc.zip';
    const denoUrl = (denoRelease.assets || []).find(asset => asset.name === denoAssetName)?.browser_download_url;
    if (!denoUrl) throw new Error(`La release ${denoRelease.tag_name || 'Deno'} ne contient pas le runtime Windows x64 requis pour YouTube.`);
    const [exe, sums, denoZip, denoHashFile] = await Promise.all([
        get(exeUrl), get(sumsUrl), get(denoUrl), get(`${denoUrl}.sha256sum`)
    ]);
    const line = sums.toString('utf8').split(/\r?\n/).find(row => /\s\*?yt-dlp\.exe\s*$/.test(row));
    const expected = line && line.trim().split(/\s+/)[0].toLowerCase();
    const actual = crypto.createHash('sha256').update(exe).digest('hex');
    if (!expected || actual !== expected) throw new Error('La vérification SHA-256 du binaire yt-dlp a échoué. Le build est interrompu.');
    fs.mkdirSync(outputDir, { recursive: true });
    const denoHash = denoHashFile.toString('utf8').trim().split(/\s+/)[0].toLowerCase();
    const denoActual = crypto.createHash('sha256').update(denoZip).digest('hex');
    if (!/^[a-f0-9]{64}$/.test(denoHash) || denoActual !== denoHash) throw new Error('La vérification SHA-256 du runtime Deno a échoué. Le build est interrompu.');
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marvidflow-deno-'));
    const zipPath = path.join(tempDir, 'deno.zip');
    fs.writeFileSync(zipPath, denoZip);
    try {
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath $env:DENO_ZIP -DestinationPath $env:DENO_OUT -Force'], {
            env: { ...process.env, DENO_ZIP: zipPath, DENO_OUT: tempDir }, windowsHide: true, stdio: 'ignore'
        });
        const denoExe = path.join(tempDir, 'deno.exe');
        if (!fs.existsSync(denoExe)) throw new Error('Deno a été extrait, mais deno.exe est absent.');
        fs.copyFileSync(denoExe, path.join(outputDir, 'deno.exe'));
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
    fs.writeFileSync(outputFile, exe);
    fs.writeFileSync(path.join(outputDir, 'VERSION.txt'), `yt-dlp ${release.tag_name || 'unknown'} SHA-256 ${actual}\nDeno ${denoRelease.tag_name || 'unknown'} SHA-256 ${denoActual}\n`);
    console.log(`yt-dlp ${release.tag_name} et Deno ${denoRelease.tag_name} préparés et vérifiés pour l’installateur Windows.`);
}

main().catch(error => {
    console.error(`Impossible de préparer yt-dlp pour l’installation : ${error.message}`);
    process.exitCode = 1;
});
