/**
 * 07_Scripts/download_stock.cjs
 * Téléchargeur local d'images/vidéos stock libres de droits (anti-hotlink).
 *
 * Usage CLI :
 *   node 07_Scripts/download_stock.cjs --url "https://..." --out "assets/photo_stock.jpg" [--license "Pexels"]
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

function downloadToFile(url, outPath, maxRedirects = 5) {
    return new Promise((resolve, reject) => {
        if (!/^https?:\/\//i.test(url)) {
            return reject(new Error(`URL invalide : ${url}`));
        }
        const mod = url.startsWith('https') ? https : http;
        const req = mod.get(url, { headers: { 'User-Agent': 'MarvidFlow-AssetFetcher/1.0' } }, (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && maxRedirects > 0) {
                res.resume();
                const nextUrl = new URL(res.headers.location, url).toString();
                return downloadToFile(nextUrl, outPath, maxRedirects - 1).then(resolve).catch(reject);
            }
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode} pour ${url}`));
            }
            const absOut = path.resolve(outPath);
            fs.mkdirSync(path.dirname(absOut), { recursive: true });
            const tempPath = `${absOut}.part`;
            const ws = fs.createWriteStream(tempPath);
            res.pipe(ws);
            ws.on('finish', () => {
                ws.close(() => {
                    const stats = fs.statSync(tempPath);
                    if (stats.size === 0) {
                        fs.unlinkSync(tempPath);
                        return reject(new Error('Fichier téléchargé vide'));
                    }
                    fs.renameSync(tempPath, absOut);
                    resolve({ out: absOut, size: stats.size, contentType: res.headers['content-type'] || '' });
                });
            });
            ws.on('error', (err) => {
                if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
                reject(err);
            });
        });
        req.on('error', reject);
        req.setTimeout(30000, () => {
            req.destroy(new Error(`Timeout téléchargement : ${url}`));
        });
    });
}

async function downloadStock({ url, out, licenseNote = '' }) {
    if (!url || !out) throw new Error('Paramètres --url et --out requis');
    const result = await downloadToFile(url, out);
    if (licenseNote) {
        const metaPath = `${result.out}.license.json`;
        fs.writeFileSync(metaPath, JSON.stringify({ url, licenseNote, downloadedAt: new Date().toISOString() }, null, 2));
    }
    return result;
}

if (require.main === module) {
    const args = process.argv.slice(2);
    let url = '', out = '', licenseNote = '';
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--url' && args[i + 1]) url = args[++i];
        else if (args[i] === '--out' && args[i + 1]) out = args[++i];
        else if (args[i] === '--license' && args[i + 1]) licenseNote = args[++i];
    }
    if (!url || !out) {
        console.log('Usage: node 07_Scripts/download_stock.cjs --url <URL> --out <CHEMIN> [--license <NOTE>]');
        process.exit(1);
    }
    downloadStock({ url, out, licenseNote })
        .then(r => {
            console.log(`[OK] ${r.out} (${Math.round(r.size / 1024)} Ko)`);
            process.exit(0);
        })
        .catch(err => {
            console.error(`[ERREUR] ${err.message}`);
            process.exit(1);
        });
}

module.exports = { downloadStock };
