# Style — Diaporama Animé

## Principe
Enchaînement d'images fixes avec mouvements de caméra lents (Ken Burns : zoom/pan doux), légère parallaxe multicouche et transitions rythmées sur la voix off ou la musique.

## Règles de conception
- Chaque image reste à l'écran **3 à 7 secondes** avec un mouvement continu subtil (`scale: 1.0 → 1.08` ou pan de quelques pourcents).
- Varier la direction des mouvements entre deux plans consécutifs pour éviter la monotonie.
- Ajouter au besoin un léger grain, une vignette discrète et des légendes courtes synchronisées sur `transcript.json`.
- Toutes les images doivent être téléchargées en local avant rendu (`tool: "stock_download"` avec `licenseNote`, ou `tool: "manual"`).

## Contrat technique
- Exposer `window.SCENE_DURATION` et `window.setTime(t)` pilotant les transforms CSS/GSAP en fonction de `seconds`.
- Zéro URL distante dans les balises `<img>`.
