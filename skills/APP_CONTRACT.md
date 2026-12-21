# APP_CONTRACT.md — Contrat technique MarvidFlow (Architecture Hybride)

Ce fichier décrit **les scripts réels disponibles** dans `07_Scripts/`, le schéma `assets.json` exécuté par `run_assets_manifest.cjs`, et le contrat de rendu déterministe `window.setTime(t)`.

---

## 1. Format de sortie attendu d'une IA Web

Pour chaque chapitre / scène (1 à 3 minutes), produis :
1. **`assets.json`** : manifeste des ressources locales.
2. **`scenes/scene_XX.html`** : scène autonome HTML/CSS/JS référençant **uniquement des chemins locaux relatifs** `./assets/<id>.<ext>` (jamais de hotlink `https://...` dans `<img>`, `<video>`, `<audio>`, `<source>`).

---

## 2. Schéma `assets.json`

Exécuté par `node 07_Scripts/run_assets_manifest.cjs <assets.json> [--base-dir <dir>] [--only <id>]` :

```json
{
  "projectId": "mon-projet-01",
  "fps": 30,
  "width": 1920,
  "height": 1080,
  "assets": [
    { "id": "logo_nike", "tool": "brandfetch", "domain": "nike.com", "out": "assets/logo_nike.svg" },
    { "id": "logo_psg", "tool": "football_logo", "query": "Paris Saint-Germain", "out": "assets/logo_psg.png" },
    { "id": "clip_action", "tool": "yt_dlp", "url": "https://www.youtube.com/watch?v=XXXX", "start": "04:09", "end": "04:31", "out": "assets/clip_action.mp4" },
    { "id": "bgm_main", "tool": "music", "mood": "ambient", "duration": 62, "out": "assets/bgm_main.mp3" },
    { "id": "photo_stock", "tool": "stock_download", "url": "https://...", "out": "assets/photo_stock.jpg", "licenseNote": "Pexels / Unsplash / Wikimedia" },
    { "id": "illu_custom", "tool": "manual", "aspectRatio": "16:9", "note": "Illustration fournie par l'utilisateur", "out": "assets/illu_custom.png" }
  ]
}
```

### Statuts gérés dans `assets.status.json`
- `pending` : non encore exécuté
- `ready` : fichier présent en local et non vide
- `missing_manual` : slot placeholder à remplir par glisser-déposer (`manual` ou piste musicale à confirmer)
- `error` : échec du script (relançable individuellement)

---

## 3. Scripts locaux disponibles (`07_Scripts/`)

| Script | Outil `assets.json` | Entrées CLI | Sortie |
| :--- | :--- | :--- | :--- |
| `brandfetch.cjs` | `brandfetch` | `<domain> --out <path>` | SVG (Iconify) ou PNG favicon |
| `fetch_football_logo.cjs` | `football_logo` | `"<query>" --out <path> [--size N] [--country XX]` | PNG haute résolution |
| `youtube_clip.cjs` | `yt_dlp` | `--download <url> --start MM:SS --end MM:SS --out <path>` | MP4 extrait local |
| `fetch_music.cjs` | `music` | `--mood <mood>` ou `"<query>"` | MP3 dans `01_Assets/Musiques/` |
| `download_stock.cjs` | `stock_download` | `--url <url> --out <path> [--license "<note>"]` | Fichier local + `.license.json` |
| `run_assets_manifest.cjs` | — | `<assets.json> [--base-dir <dir>] [--only <id>]` | `assets.status.json` |
| `youtube_vision_pipeline.cjs` | — | `--candidates --url <url> --query "<mots>"` / `--verify --url <url> --start MM:SS --end MM:SS --query "<desc>"` | JSON timestamps + clip cache |
| `transcribe_subtitles.cjs` | — | `<audio> --output <dir>` | `.srt` / `.json` (voix finale uniquement) |
| `build_soundtrack.cjs` | — | `--voice <v> --music <m> --out <mix> --duration <s>` | Bande-son mixée `-14 LUFS` |
| `concat_segments.cjs` | — | `(--manifest <json> \| --inputs a.mp4,b.mp4) --out <final.mp4> [--audio <mix>] [--reencode]` | MP4 assemblé |
| `render.cjs` | — | `<scene.html> [--width W] [--height H] [--fps F] [--out <path>] [--transparent]` | MP4 (`libx264`) ou WebM alpha (`yuva420p`) |

---

## 4. Contrat de rendu des scènes HTML (`window.setTime`)

Chaque scène doit exposer exactement ces deux globales pour être capturée frame par frame :

```js
window.SCENE_DURATION = 15.0; // durée exacte en secondes

window.setTime = function (seconds) {
  // Positionner GSAP / Canvas / Three.js exactement à `seconds`
  // Synchroniser les <video> locales si présentes : video.currentTime = seconds;
};
```

### Règles impératives
- Aucune animation basée sur `Date.now()`, `Math.random()` non seedé ou timers libres (`setInterval`).
- Toutes les timelines GSAP créées en mode `paused: true` et pilotées par `tl.time(seconds)`.
- Pour un **overlay** superposé à un rush via FFmpeg : `background: transparent` + rendu avec `--transparent`.
- Pour une **boucle continue** : ne générer que 10–30 s parfaits, puis répéter via `ffmpeg -stream_loop -1`.
