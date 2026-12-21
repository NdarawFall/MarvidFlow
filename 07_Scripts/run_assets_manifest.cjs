/**
 * 07_Scripts/run_assets_manifest.cjs
 * Exécuteur 100 % déterministe du contrat `assets.json` (Section 4 de la spec hybride).
 *
 * Statuts par asset : pending | ready | missing_manual | error
 *
 * Usage CLI :
 *   node 07_Scripts/run_assets_manifest.cjs <chemin/assets.json> [--base-dir <dossier>] [--only <assetId>]
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPTS_DIR = __dirname;

function runNodeScript(scriptName, args) {
    const scriptPath = path.join(SCRIPTS_DIR, scriptName);
    const res = spawnSync(process.execPath, [scriptPath, ...args], {
        encoding: 'utf8',
        timeout: 180000
    });
    if (res.status !== 0) {
        const msg = (res.stderr || res.stdout || `Exit ${res.status}`).trim().slice(-600);
        throw new Error(`${scriptName} a échoué : ${msg}`);
    }
    return (res.stdout || '').trim();
}

function runSingleAsset(asset, baseDir) {
    const absOut = path.resolve(baseDir, asset.out || `assets/${asset.id}`);
    fs.mkdirSync(path.dirname(absOut), { recursive: true });

    if (fs.existsSync(absOut) && fs.statSync(absOut).size > 0 && !asset.force) {
        return { id: asset.id, tool: asset.tool, out: asset.out, status: 'ready', cached: true };
    }

    switch (asset.tool) {
        case 'brandfetch': {
            if (!asset.domain) throw new Error('Champ "domain" manquant');
            runNodeScript('brandfetch.cjs', [asset.domain, '--out', absOut]);
            break;
        }
        case 'football_logo': {
            if (!asset.query) throw new Error('Champ "query" manquant');
            runNodeScript('fetch_football_logo.cjs', [asset.query, '--out', absOut]);
            break;
        }
        case 'yt_dlp': {
            if (!asset.url) throw new Error('Champ "url" manquant');
            const args = ['--download', asset.url, '--out', absOut];
            if (asset.start) args.push('--start', String(asset.start));
            if (asset.end) args.push('--end', String(asset.end));
            runNodeScript('youtube_clip.cjs', args);
            break;
        }
        case 'music': {
            const moodOrQuery = asset.mood || asset.prompt || 'ambient';
            const args = asset.mood ? ['--mood', String(asset.mood)] : [String(moodOrQuery)];
            runNodeScript('fetch_music.cjs', args);
            // Note: fetch_music écrit dans 01_Assets/Musiques/ ; on laisse ready si absOut déjà présent ou erreur claire
            if (!fs.existsSync(absOut)) {
                return {
                    id: asset.id,
                    tool: asset.tool,
                    out: asset.out,
                    status: 'missing_manual',
                    note: 'Piste musicale téléchargée dans 01_Assets/Musiques/ — déplacer ou remplacer dans ce slot.'
                };
            }
            break;
        }
        case 'stock_download': {
            if (!asset.url) throw new Error('Champ "url" manquant');
            const args = ['--url', asset.url, '--out', absOut];
            if (asset.licenseNote) args.push('--license', asset.licenseNote);
            runNodeScript('download_stock.cjs', args);
            break;
        }
        case 'manual': {
            return {
                id: asset.id,
                tool: 'manual',
                out: asset.out,
                aspectRatio: asset.aspectRatio || '16:9',
                note: asset.note || 'Asset manuel à fournir',
                status: fs.existsSync(absOut) && fs.statSync(absOut).size > 0 ? 'ready' : 'missing_manual'
            };
        }
        default:
            throw new Error(`Outil inconnu : ${asset.tool}`);
    }

    if (!fs.existsSync(absOut) || fs.statSync(absOut).size === 0) {
        throw new Error(`Fichier de sortie manquant après exécution : ${asset.out}`);
    }
    return { id: asset.id, tool: asset.tool, out: asset.out, status: 'ready', cached: false };
}

function checkRemoteHotlinks(htmlPath) {
    if (!htmlPath || !fs.existsSync(htmlPath)) return [];
    const html = fs.readFileSync(htmlPath, 'utf8');
    const regex = /<(img|video|source|audio)\b[^>]*\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/gi;
    const issues = [];
    let m;
    while ((m = regex.exec(html)) !== null) {
        issues.push({ tag: m[1].toLowerCase(), url: m[2] });
    }
    return issues;
}

function runAssetsManifest(manifestPath, options = {}) {
    const absManifest = path.resolve(manifestPath);
    if (!fs.existsSync(absManifest)) {
        throw new Error(`Manifest introuvable : ${absManifest}`);
    }
    const baseDir = path.resolve(options.baseDir || path.dirname(absManifest));
    const manifest = JSON.parse(fs.readFileSync(absManifest, 'utf8'));
    const assets = Array.isArray(manifest.assets) ? manifest.assets : [];
    const onlyId = options.only || null;

    const results = [];
    for (const asset of assets) {
        if (onlyId && asset.id !== onlyId) continue;
        try {
            const res = runSingleAsset(asset, baseDir);
            results.push(res);
        } catch (err) {
            results.push({
                id: asset.id,
                tool: asset.tool,
                out: asset.out,
                aspectRatio: asset.aspectRatio || null,
                note: asset.note || null,
                status: 'error',
                error: err.message
            });
        }
    }

    const statusFile = path.join(baseDir, 'assets.status.json');
    let previous = {};
    if (onlyId && fs.existsSync(statusFile)) {
        try {
            const prevData = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
            for (const item of (prevData.assets || [])) previous[item.id] = item;
        } catch (e) {}
    }
    for (const item of results) previous[item.id] = item;

    const mergedAssets = assets.map(a => previous[a.id] || { id: a.id, tool: a.tool, out: a.out, status: 'pending' });
    const summary = {
        projectId: manifest.projectId || path.basename(baseDir),
        updatedAt: new Date().toISOString(),
        ready: mergedAssets.filter(a => a.status === 'ready').length,
        missing_manual: mergedAssets.filter(a => a.status === 'missing_manual').length,
        error: mergedAssets.filter(a => a.status === 'error').length,
        pending: mergedAssets.filter(a => a.status === 'pending').length,
        assets: mergedAssets
    };

    fs.writeFileSync(statusFile, JSON.stringify(summary, null, 2));
    return summary;
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const manifestPath = args.find(a => !a.startsWith('-'));
    let baseDir = null, only = null;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--base-dir' && args[i + 1]) baseDir = args[++i];
        else if (args[i] === '--only' && args[i + 1]) only = args[++i];
    }
    if (!manifestPath) {
        console.log('Usage: node 07_Scripts/run_assets_manifest.cjs <assets.json> [--base-dir <dir>] [--only <assetId>]');
        process.exit(1);
    }
    try {
        const res = runAssetsManifest(manifestPath, { baseDir, only });
        console.log(JSON.stringify(res, null, 2));
        process.exit(res.error > 0 ? 1 : 0);
    } catch (err) {
        console.error(`[ERREUR] ${err.message}`);
        process.exit(1);
    }
}

module.exports = { runAssetsManifest, checkRemoteHotlinks };
