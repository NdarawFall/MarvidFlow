#!/usr/bin/env node
/**
 * EARSHOT.CJS — Wrapper Node.js pour Earshot (Leonxlnx/earshot)
 * Lance earshot avec le PYTHONPATH isolé (tools/earshot/.venv),
 * ffmpeg dans le PATH (@ffmpeg-installer/ffmpeg) et EARSHOT_HOME=tools/earshot/.cache.
 *
 * Exemples :
 *   node 07_Scripts/earshot.cjs doctor
 *   node 07_Scripts/earshot.cjs describe 01_Assets/Audio_Mix/mon_mix.mp3
 *   node 07_Scripts/earshot.cjs critique 01_Assets/Audio_Mix/mon_mix.mp3
 *   node 07_Scripts/earshot.cjs make "a clean soft whoosh" -o 01_Assets/SFX/whoosh.wav
 *   node 07_Scripts/earshot.cjs mcp
 */

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const EARSHOT_DIR = path.join(ROOT_DIR, 'tools', 'earshot');
const SITE_PACKAGES = path.join(EARSHOT_DIR, '.venv', 'Lib', 'site-packages');
const CACHE_DIR = path.join(EARSHOT_DIR, '.cache');

function getFfmpegDir() {
    try {
        const installer = require('@ffmpeg-installer/ffmpeg');
        if (installer && installer.path && fs.existsSync(installer.path)) {
            return path.dirname(installer.path);
        }
    } catch (e) {}
    return null;
}

const env = { ...process.env };
env.PYTHONPATH = [SITE_PACKAGES, EARSHOT_DIR, env.PYTHONPATH].filter(Boolean).join(path.delimiter);
env.EARSHOT_HOME = CACHE_DIR;

const ffDir = getFfmpegDir();
if (ffDir) {
    env.PATH = `${ffDir}${path.delimiter}${env.PATH || ''}`;
}

const pythonExe = process.env.EARSHOT_PYTHON || 'C:\\Python314\\python.exe';
const args = ['-s', '-m', 'earshot', ...process.argv.slice(2)];

const res = spawnSync(pythonExe, args, {
    cwd: ROOT_DIR,
    env,
    stdio: 'inherit'
});

process.exit(res.status ?? 1);
