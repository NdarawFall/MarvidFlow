# Style — Narrateur & Illustration

## Principe
Composition associant la vidéo du narrateur (en *split-screen* ou en coin) et un espace dédié à l'illustration (2D le plus souvent, parfois 3D ou extrait vidéo fourni par l'utilisateur). Valable en **`16:9` comme en `9:16`**.

## Règles de mise en page
- **16:9** : split 35–45 % narrateur / 55–65 % illustration, ou vignette narrateur arrondie dans un coin fixe sans masquer la zone de lecture.
- **9:16** : haut 55–60 % illustration / bas 40–45 % narrateur (ou inverse), sous-titres dans la zone de sécurité centrale.
- Les illustrations doivent rester lisibles et renouvelées à chaque changement d'idée du transcript.
- Utiliser des slots `manual` dans `assets.json` avec `aspectRatio` exact et `note` précise pour chaque visuel fourni par l'utilisateur.

## Contrat technique
- Exposer `window.SCENE_DURATION` et `window.setTime(t)`.
- Garder `background: transparent` si la zone caméra est compositée ensuite via FFmpeg.
