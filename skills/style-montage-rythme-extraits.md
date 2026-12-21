# Style — Montage Rythmé & Extraits

## Principe
Montage dynamique combinant cuts précis, B-roll, extraits vidéo (ex. YouTube), titres courts et transitions rythmées. Fonctionne **avec ou sans visage** (face-cam ou faceless).

## Règles de conception
- Changer d'information visuelle toutes les **2 à 5 secondes** selon l'énergie du transcript.
- Caler chaque cut d'extrait sur un repère de `transcript.json` (`start`/`end`).
- Les overlays HTML (titres, compteurs, badges, sous-titres) doivent être rendus avec **`background: transparent`** (`render.cjs --transparent`) pour être composés par FFmpeg au-dessus des rushs.
- Traiter directement dans FFmpeg les découpes/enchaînements de rushs bruts (pas de capture Chromium inutile pour un simple plan vidéo).

## Contrat technique
- Déclarer les extraits YouTube dans `assets.json` (`tool: "yt_dlp"`) ou les slots personnels en `manual`.
- Exposer `window.SCENE_DURATION` et `window.setTime(t)` et synchroniser les balises `<video>` locales si présentes dans la scène.
