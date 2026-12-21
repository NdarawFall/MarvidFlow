# Spécification d'Architecture — MarvidFlow (Montage Vidéo Hybride : Déterministe + IA Web)

Ce document décrit la nouvelle architecture cible de l'application locale pour remplacer l'ancien système (où plusieurs API d'IA gratuites orchestraient tout, générant instabilité, erreurs et limites de quotas). Il est conçu pour être exécuté par un agent de code (**Antigravity** ou **ChatGPT Codex**) directement sur le dépôt existant.

---

## 0. Instruction obligatoire pour Antigravity / Codex (À lire EN PREMIER)

**NE MODIFIE AUCUN FICHIER avant d'avoir effectué un audit complet du dépôt existant.**

Commence par analyser l'ensemble du projet actuel (**front-end, back-end, scripts utilitaires, pipeline FFmpeg, player et configuration API**) puis réponds à l'utilisateur avec un **plan de migration structuré** qui indique :

1. **Ce qui existe déjà et fonctionne** (à conserver tel quel ou à réutiliser).
2. **Ce qui doit être retiré ou désactivé** (ancienne orchestration multi-API IA, anciens appels d'agents).
3. **Les scripts existants à adapter** et les **nouveaux scripts à créer** pour supporter la nouvelle architecture.
4. **Les changements précis côté Back-End** (routes, runner `assets.json`, pipeline YouTube + cache, rendu segmenté).
5. **Les changements précis côté Front-End** (parcours utilisateur, écrans/composants à modifier, créer ou supprimer).
6. **L'ordre exact d'implémentation** (étapes courtes et testables).

Attends la validation de l'utilisateur sur ce plan avant de lancer les modifications.

---

## 1. Principes directeurs

1. **Zéro orchestration multi-API IA dans l'app** : l'application locale redevient un **exécuteur 100 % déterministe** qui lit un bon de commande JSON (`assets.json`) et exécute les scripts JS existants.
2. **Design & montage sur-mesure (pas de templates figés)** : la direction artistique et le code des animations (HTML/CSS/JS/GSAP, SVG, Canvas, Three.js) sont conçus sur-mesure sur une IA Web (Gemini Web, etc.) puis exécutés localement.
3. **100 % gratuit / sans facturation surprise** :
   * Aucune génération vidéo IA payante requise (Veo/etc. optionnel hors app).
   * Rendu vidéo final assuré en local par **navigateur headless (ex. Playwright/Puppeteer) + FFmpeg**.
   * **Une seule clé API gratuite optionnelle** dans l'app : **Google AI Studio (Gemini API Free Tier)**, réservée exclusivement à la vérification visuelle ciblée des extraits YouTube.
4. **Modulaire pour les longues vidéos (jusqu'à 1 h)** : tout projet est découpé par **scènes / chapitres** (1 à 3 minutes). Modifier un passage ne doit re-rendre que le segment concerné.

---

## 2. Répartition des rôles

| Acteur | Rôle exact | Sortie |
| --- | --- | --- |
| **Claude / ChatGPT (+ MCP vidIQ)** | Scriptwriter & Manager | Script final validé + intentions éditoriales |
| **Voix off (ElevenLabs, Edge TTS ou import)** | Génération ou import audio. *Edge TTS peut servir pour un test rapide comme pour la voix finale.* | Fichier audio final (`.mp3` / `.wav`) |
| **App locale (transcription)** | Génère le transcript horodaté **uniquement à partir de la voix off finale** (jamais sur un audio de test si une autre voix finale est prévue). | `transcript.json` (`text`, `start`, `end`) |
| **IA Web (Gemini Web, etc.)** | Direction artistique & animation sur-mesure à partir du transcript et des skills `.md`. | `assets.json` + fichiers de scènes HTML/CSS/JS (`scenes/scene_XX.html`) |
| **App locale (Exécuteur & Rendu)** | Télécharge/crée les assets, gère les slots manuels, permet le visionnement (player + poignées In/Out), rend les scènes déterministes et assemble le MP4 via **FFmpeg**. | Vidéo finale `.mp4` |
| **Gemini API Free Tier (Google AI Studio)** | Analyse visuelle **ciblée** sur de courtes séquences/images YouTube extraites après filtrage par transcript. | Timestamps visuels validés (`start`, `end`) |

---

## 3. Flux de travail complet

1. L'utilisateur rédige le script sur Claude / ChatGPT (+ vidIQ).
2. Il génère la voix off (Edge TTS ou ElevenLabs) ou importe son enregistrement dans l'app.
3. L'app génère le **transcript horodaté à partir de la voix off finale**.
4. L'utilisateur transmet le transcript (par bloc/chapitre de 1 à 3 min pour les longues vidéos) à son IA Web avec :
   * Son `CHANNEL_DA.md`
   * Le skill de **style visuel** choisi
   * L'`APP_CONTRACT.md`
5. L'IA Web renvoie **`assets.json`** + le **code sur-mesure** de la scène référençant `./assets/<id>.<ext>`.
6. L'utilisateur importe ces fichiers dans l'app :
   * L'app exécute automatiquement les scripts locaux selon `assets.json`.
   * Les assets introuvables/personnels apparaissent en **slots placeholders style Figma** (glisser-déposer).
   * Les URLs en ligne libres de droits sont **téléchargées une fois en local** avant le rendu (jamais de hotlink instable pendant le rendu FFmpeg/Playwright).
7. L'utilisateur prévisualise dans le **player**, ajuste si besoin les cuts `In/Out` sur les extraits YouTube, puis lance le **rendu FFmpeg**.

---

## 4. Contrat `assets.json` (Exécuteur déterministe)

L'app remplace tout ancien système d'agents/tool-calling interne par un simple routeur `switch (asset.tool)`. **Les scripts actuels fonctionnent déjà**, mais Antigravity/Codex peut les **adapter** (uniformiser leurs entrées/sorties, gérer les codes de retour et chemins `out`) et **créer de nouveaux scripts** nécessaires à cette architecture (ex. téléchargeur local d'images stock, extracteur de frames FFmpeg, wrapper transcript `yt-dlp`, cache d'analyse visuelle Gemini, concaténateur de segments FFmpeg) :

```json
{
  "projectId": "mon-projet-01",
  "fps": 30,
  "width": 1920,
  "height": 1080,
  "assets": [
    {
      "id": "logo_nike",
      "tool": "brandfetch",
      "domain": "nike.com",
      "out": "assets/logo_nike.svg"
    },
    {
      "id": "logo_psg",
      "tool": "football_logo",
      "query": "Paris Saint-Germain",
      "out": "assets/logo_psg.png"
    },
    {
      "id": "clip_action",
      "tool": "yt_dlp",
      "url": "https://www.youtube.com/watch?v=XXXX",
      "start": "04:09",
      "end": "04:31",
      "out": "assets/clip_action.mp4"
    },
    {
      "id": "bgm_main",
      "tool": "music",
      "prompt": "minimal dark ambient pulse",
      "duration": 62,
      "out": "assets/bgm_main.mp3"
    },
    {
      "id": "photo_stock",
      "tool": "stock_download",
      "url": "https://...",
      "out": "assets/photo_stock.jpg",
      "licenseNote": "Pexels / Unsplash / Wikimedia Commons"
    },
    {
      "id": "illu_custom",
      "tool": "manual",
      "aspectRatio": "16:9",
      "note": "Illustration spécifique fournie par l'utilisateur",
      "out": "assets/illu_custom.png"
    }
  ]
}
```

### Exigences UI pour les placeholders (`manual` ou échec de téléchargement)

* Afficher un **slot vide style Figma** indiquant l'`id`, le `note` et le `aspectRatio`.
* Permettre le **glisser-déposer** ou le bouton **Remplacer** : copier/convertir le fichier dans `out` et rafraîchir immédiatement le player.
* Vérifier avant le rendu qu'aucune balise `<img>` / `<video>` ne dépend d'une URL distante instable (tout doit être résolu en local dans `assets/`).

---

## 5. Contrat de rendu des scènes HTML (`window.setTime`)

Chaque scène générée par une IA Web doit être compatible avec un rendu **déterministe frame par frame** :

```js
window.SCENE_DURATION = 15.0; // durée exacte en secondes

window.setTime = function (seconds) {
  // Positionner la timeline GSAP / Canvas / Three.js exactement à `seconds`
  // Synchroniser les balises <video> locales si présentes (video.currentTime = ...)
};
```

### Règles de performance FFmpeg

* **Capturer en navigateur headless uniquement les scènes/overlays réellement animés** (support du fond transparent `background: transparent` si superposition sur rush via FFmpeg).
* **Traiter directement dans FFmpeg** tout ce qui ne nécessite pas de navigateur : découpe/enchaînement des rushs bruts, concaténation de segments, mixage voix + musique (avec ducking), et répétition de boucles (`ffmpeg -stream_loop -1`) pour les scènes en boucle continue.

---

## 6. Pipeline d'analyse visuelle YouTube (Transcript-First + Gemini API Free Tier)

Objectif : permettre à l'app de repérer un moment visuel précis dans une vidéo YouTube **sans analyser toute la vidéo en vision** et **sans exploser le quota gratuit**.

1. **Étape 1 — Transcript local (0 IA, 0 coût)** : récupérer les sous-titres horodatés via `yt-dlp` (`--write-auto-sub` / `--write-sub`).
2. **Étape 2 — Filtrage par texte** : isoler les fenêtres temporelles candidates par recherche de mots-clés (ou un seul appel texte léger si besoin).
3. **Étape 3 — Extraction courte locale** :
   * Télécharger **uniquement** le court créneau candidat avec **±3 à 5 secondes de marge** via `yt-dlp`.
   * Extraire quelques images horodatées (ex. `1 FPS`) via **FFmpeg** dans un dossier cache temporaire.
4. **Étape 4 — Vérification visuelle ciblée (Gemini API Free Tier)** :
   * Envoyer **uniquement** les images extraites (avec leur timestamp exact) à la Gemini API en demandant un retour JSON strict `{ "start": "MM:SS", "end": "MM:SS", "confidence": 0.0-1.0, "reason": "..." }`.
   * **Configuration obligatoire** :
     * Variable d'environnement unique `GEMINI_MODEL` (ne pas coder un nom de modèle en dur ; ex. `gemini-3.8-flash`, ou tout autre modèle du free tier actif sur Google AI Studio).
     * Gestion propre des erreurs HTTP `429` (message clair, aucune facturation automatique sur le free tier sans carte bancaire).
     * **Cache local persistant** indexé par `videoId + start + end + query` pour ne jamais ré-analyser un extrait déjà traité.
5. **Étape 5 — Ajustement humain rapide** : ouvrir le court extrait (10–25 s) dans le player avec des poignées **In / Out** pour permettre de caler le cut exact au frame près si l'action dure moins d'une seconde.

---

## 7. Architecture des Skills `.md` à créer dans le projet

Créer un dossier `skills/` (versionné dans le dépôt) organisé en **3 couches** — sans enfermer les styles visuels dans une niche ou un format rigide :

### Couche 1 — Identité de chaîne

* **`skills/GENERATEUR_DA.md`** : méta-prompt à donner une fois à l'IA Web. L'IA pose 6 à 8 questions ciblées au créateur (rythme, palette, typographies, ambiance, références visuelles, interdits) puis génère automatiquement son fichier **`CHANNEL_DA.md`**.

### Couche 2 — Contrat technique de l'app

* **`skills/APP_CONTRACT.md`** : documente de manière exhaustive les noms exacts des scripts JS locaux disponibles, leurs paramètres d'entrée, leurs extensions de sortie, le schéma `assets.json` et le contrat `window.setTime(t)`.

### Couche 3 — Grammaires visuelles (styles libres, réutilisables pour tout sujet)

1. **`skills/style-boucle-continue.md`** : une seule scène animée en boucle parfaite (*seamless loop*) + audio long (ex. ambiance type lofi-girl, utilisable pour n'importe quel sujet). Astuce rendu : générer 10–30 s de boucle en HTML puis répéter via `ffmpeg -stream_loop -1`.
2. **`skills/style-motion-design-epure.md`** : grammaire minimaliste/studio (typographie cinétique, éléments géométriques/UI nets, caméras fluides), inspirée des vidéos de présentation produit/SaaS mais applicable à **n'importe quel thème**.
3. **`skills/style-montage-rythme-extraits.md`** : montage dynamique combinant cuts, B-roll, extraits vidéo, titres et transitions — fonctionne **avec ou sans visage à l'écran** (*face-cam* ou *faceless* avec extraits).
4. **`skills/style-narrateur-illustration.md`** : composition associant la caméra du narrateur (en *split-screen* ou en coin) et un espace dédié à l'illustration (**2D le plus souvent, parfois 3D ou extrait vidéo fourni par l'utilisateur**). Valable en **`9:16` comme en `16:9`**.
5. **`skills/style-diaporama-anime.md`** : enchaînement d'images fixes avec mouvements de caméra lents (Ken Burns), légère parallaxe et transitions rythmées sur la voix ou la musique.

---

## 8. Changements Front-End attendus (refonte de l'interface)

Le **front-end déjà existant** doit être adapté pour refléter exactement le nouveau workflow déterministe (plus d'UI centrée sur un agent IA autonome) :

* **Module Voix off & Transcript** : permettre de tester le script avec Edge TTS, d'importer ou générer la voix off finale (Edge TTS, ElevenLabs ou fichier local), et n'activer la génération du **transcript horodaté** que sur la **voix off finale**.
* **Gestion par chapitres / scènes** : organiser un projet long (jusqu'à 1 h) en segments/chapitres indépendants (statut : brouillon, assets en attente, prêt, rendu).
* **Import de scène sur-mesure** : écran simple pour importer `assets.json` + le code HTML/JS de la scène générés par l'IA Web.
* **Tableau des assets & Slots Figma** : afficher chaque item de `assets.json` avec son statut (`pending`, `ready`, `missing_manual`, `error`), bouton de relance individuelle, et **zones glisser-déposer** (`aspectRatio` + `note`) pour les assets `manual` ou en échec.
* **Outil YouTube ciblé dans l'UI** : saisie d'URL + mot-clé/description visuelle → affichage des fenêtres candidates issues du transcript → lancement de l'analyse visuelle Gemini ciblée → lecture de l'extrait court dans le player avec poignées **In / Out** pour ajuster le cut exact.
* **Player & Rendu** : prévisualisation directe de la scène chargée avec ses vrais assets locaux, bouton **Rendre cette scène** (itération rapide) et bouton **Assembler le projet final** (FFmpeg).
* **Réglages simplifiés** : champ unique pour la clé Google AI Studio et la variable `GEMINI_MODEL` (avec affichage clair des erreurs `429` sans facturation).

---

## 9. Feuille de route d'implémentation pour Antigravity / Codex

1. **Phase 0 — Audit & Plan (aucune modification)** : inspecter le front-end, le back-end et tous les scripts existants. Présenter le plan structuré décrit en **Section 0** et attendre le feu vert de l'utilisateur.
2. **Phase 1 — Nettoyage de l'ancienne orchestration** : isoler / désactiver l'ancien routeur multi-API IA gratuit et ses anciens appels de skills autonomes sans casser les scripts qui fonctionnent.
3. **Phase 2 — Adaptation & création des scripts** : uniformiser les scripts existants (Brandfetch, API logos de foot, `yt-dlp`, musique, transcription, FFmpeg) et créer les nouveaux scripts manquants (téléchargement local stock, extraction de frames FFmpeg, cache Gemini, concaténation par segments).
4. **Phase 3 — Back-End déterministe (`assets.json` + YouTube)** : implémenter le routeur `runAssetsManifest`, la gestion des statuts d'assets, le pipeline YouTube transcript-first + client Gemini API configurable (`GEMINI_MODEL`, cache JSON local, gestion `429`).
5. **Phase 4 — Refonte Front-End** : mettre à jour l'interface existante selon la **Section 8** (voix test vs finale, chapitres, import `assets.json` + HTML, slots glisser-déposer, poignées In/Out, rendu segmenté).
6. **Phase 5 — Rendu déterministe segmenté** : adapter le pipeline headless (`window.setTime(t)`) + assemblage FFmpeg (concaténation par chapitre, `-stream_loop -1`, overlays transparents).
7. **Phase 6 — Création des fichiers `.md` de skills** : générer `skills/GENERATEUR_DA.md`, `skills/APP_CONTRACT.md` (pré-rempli depuis les vrais scripts finaux du repo) et les 5 skills de styles visuels listés en section 7.