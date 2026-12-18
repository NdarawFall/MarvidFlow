---
name: chain_brand_generator
description: Génère une fiche d'identité complète (CHAIN_BRAND.md) pour une chaîne vidéo MarvidFlow à partir de l'explication fournie par l'utilisateur.
---

# Générateur de Fiche Chaîne (`CHAIN_BRAND.md`)

Donne ce fichier à ton assistant IA (Claude, ChatGPT, Grok, Gemini…) suivi de l'explication de ta chaîne (niche, public, style, couleurs, format). L'assistant doit te retourner **uniquement** le fichier Markdown ci-dessous rempli avec précision.

---

## Consignes pour l'IA

À partir de la description de la chaîne fournie par l'utilisateur, produis un fichier `CHAIN_BRAND.md` court, structuré et directement exploitable par **MarvidFlow** (moins de 1 500 caractères).

### Structure obligatoire à retourner

```markdown
# CHAIN_BRAND — [Nom de la chaîne]

## 1. Identité & Positionnement
- **Plateforme principale** : [YouTube / TikTok / Reels / Shorts / LinkedIn]
- **Format vidéo par défaut** : [16:9 | 9:16 | 1:1]
- **Durée type** : [ex. 30-45s | 3-5 min]
- **Thématique / Niche** : [Sujet précis]
- **Public cible** : [Audience]
- **Ton éditorial** : [ex. Percutant, pédagogique, cinématique, sobre...]

## 2. Direction Artistique & Design Tokens
- **Thème de fond** : [Sombre / Clair] — Couleur CSS : `[#090d16]`
- **Couleur primaire** : `[#hex]`
- **Couleur d'accent** : `[#hex]`
- **Couleur texte principal** : `[#hex]`
- **Typographie titres** : `[ex. Outfit, Montserrat, Playfair Display]`
- **Typographie corps** : `[ex. Inter, JetBrains Mono]`

## 3. Règles de Montage, Caméra & Audio
- **Rythme des scènes** : [ex. coupes dynamiques 2-4s / plans posés 5-8s]
- **Style visuel préféré** : [ex. Typo cinétique, schémas vectoriels, 2D minimaliste]
- **Voix off** : [Oui/Non — style de narration]
- **Musique & SFX** : [Ambiance musicale et niveau d'effets sonores]
- **Sous-titres** : [Oui/Non — style & position]

## 4. Interdits & Garde-fous
- [Ce qu'il ne faut jamais montrer ou faire sur cette chaîne]
```
