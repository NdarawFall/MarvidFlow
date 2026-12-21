# Style — Boucle Continue (`seamless loop`)

## Principe
Une seule scène animée qui boucle parfaitement sans rupture visible à `t = SCENE_DURATION`, associée à une piste audio longue.

## Règles de conception
- Générer **10 à 30 secondes** maximum en HTML (ex. `window.SCENE_DURATION = 20`).
- À `t = 0` et `t = SCENE_DURATION`, toutes les positions, rotations, opacités, phases de vagues et particules doivent être **strictement identiques** (utiliser `sin(2π * t / D)` / `cos(2π * t / D)`).
- Éviter les coupes brusques et les textes changeants ; privilégier les ambiances (lumière, pluie, vapeur, mouvement lent, horloge, pulsation subtile).
- Rendu économique : `render.cjs` capture une seule boucle, puis `concat_segments.cjs` (avec `loop: true, duration: <sec>`) ou `ffmpeg -stream_loop -1 -t <sec>` la répète sans re-rendre.

## Contrat technique
- Exposer `window.SCENE_DURATION` et `window.setTime(t)`.
- Assets 100 % locaux dans `./assets/`.
