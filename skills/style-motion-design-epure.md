# Style — Motion Design Épuré

## Principe
Grammaire studio minimaliste applicable à tout sujet : typographie cinétique nette, formes géométriques/UI propres, respiration visuelle et mouvements de caméra fluides.

## Règles de conception
- Respecter strictement la palette 60 / 30 / 10 de `CHANNEL_DA.md`.
- Un écran = **une idée forte** (max 6–10 mots par titre principal).
- Transitions fluides via transformations (`x`, `y`, `scale`, `opacity`, `clip-path`) avec courbes `power3.out` ou `expo.out`.
- Hiérarchie claire : titre → support visuel (schéma SVG, chiffre clé, mockup UI ou logo local) → temps de lecture (hold) avant sortie.
- Éviter l'accumulation de cartes décoratives génériques et les effets néon excessifs.

## Contrat technique
- Exposer `window.SCENE_DURATION` et `window.setTime(t)` pilotant une timeline GSAP `paused: true`.
- Assets 100 % locaux dans `./assets/` (SVG/PNG via `brandfetch`, `football_logo` ou `manual`).
