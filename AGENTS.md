# Instructions permanentes pour les assistants IA

Ces règles s'appliquent à toute intervention d'un assistant IA dans ce dépôt.

## Protéger l'application et son architecture

- Commencer par examiner l'architecture, les dépendances et les outils déjà présents. Réutiliser les solutions prévues par le projet ; ne pas installer une technologie redondante ni en ajouter une pour contourner un problème ponctuel d'exécution ou d'environnement.
- Une installation est permise si la fonctionnalité la requiert réellement selon l'architecture du projet, qu'aucun outil déjà disponible ne la fournit et que l'ajout s'intègre proprement. Expliquer ce qui manque, pourquoi l'ajout est nécessaire et où il s'intègre. Ne pas changer de pile ou de configuration par préférence personnelle.
- Les modifications du code sont appropriées quand la tâche porte sur l'application : les garder dans le périmètre demandé et suivre ses conventions. Une simple création vidéo autorise la composition vidéo, pas une refonte du moteur, des dépendances ou des pages.
- Si un outil existant échoue, déterminer si le problème vient de l'environnement ou de l'architecture avant d'agir. Ne pas remplacer ou détourner silencieusement un binaire, une dépendance ou une configuration pour faire passer une génération.
- Ne pas publier, pousser ou téléverser de livrable ou de changement sans demande explicite.

## Respecter le design de l’application

- Pour toute modification d’interface, lire et suivre `Docs/DESIGN_SYSTEM.md` ainsi que les composants et styles déjà présents.
- Ne pas ajouter par automatisme des micro-surtitres génériques, slogans de remplissage, badges décoratifs ou icônes étoiles/étincelles. Chaque élément visible doit avoir une fonction claire et cohérente avec l’UX/UI de MarvidFlow.

## Créer des vidéos pertinentes et vérifiables

- Un storyboard approuvé définit la direction et les contraintes à respecter ; son approbation n'excuse ni les visuels hors sujet ni une réalisation médiocre. Avant génération, vérifier que chaque scène sert une idée précise, que la promesse est tenue et que la conclusion paie réellement le récit. Signaler les lacunes du plan avant de demander son approbation.
- Pour chaque asset nécessaire, chercher d'abord dans les dossiers de ressources pertinents par nom exact, nom normalisé et synonymes (par exemple `Bayern`, `Bayern Munich`, `Bayern München`, `bayern-munchen`). Vérifier le contenu réel du fichier avant de le sélectionner et réutiliser un asset déjà présent au bon endroit au lieu de créer un doublon.
- Si l'asset n'existe pas localement, utiliser d'abord le script spécialisé déjà prévu par le projet : par exemple `fetch_football_logo.cjs` pour un blason de club ou `brandfetch.cjs` pour un logo de marque. Laisser le script utiliser sa source/cache documenté et vérifier que le fichier obtenu existe, n'est pas vide/corrompu, correspond au bon sujet et a une provenance adaptée.
- Les autres méthodes de téléchargement sont réservées aux cas où le script prévu ne trouve pas l'asset. Elles doivent utiliser une source fiable et un usage autorisé ; consigner l'URL et la provenance. Une recherche Brave peut aider à trouver des sources mais ne prouve ni que l'image est officielle ni qu'elle peut être réutilisée. Ne jamais insérer de photo, capture de tutoriel, avatar ou référence visuelle hors sujet.
- Quand les images pertinentes manquent, construire les plans en motion design original avec les outils déjà présents (SVG, HTML/CSS, GSAP ou Three.js selon le besoin et les compétences du projet). Une animation vectorielle conçue pour le sujet vaut mieux qu'une image générique décorative.
- Le fond, la palette, la lumière, la typographie et les mouvements de caméra doivent exprimer l'univers précis du sujet. Éviter la succession de cartes génériques, les fonds sombres interchangeables, les fondus seuls et les slogans vagues.
- Une fin doit conclure l'idée et former une image finale voulue, lisible et cohérente ; un logo ajouté à la fin n'est pas à lui seul une conclusion.
- Lire les règles et skills pertinents, puis vérifier le livrable contre leur contenu. Le fait qu'un skill figure dans un journal de génération ne prouve pas qu'il a été suivi.
- Prévisualiser la vidéo entière avant de la qualifier de terminée : début, transitions, lisibilité, rythme, synchronisation sonore, climax et image finale. Si la prévisualisation n'est pas possible, le dire clairement et ne pas annoncer une validation visuelle.
- Viser au moins **85/100 avant la première présentation** : fidélité au brief 25, récit et conclusion 20, direction artistique 20, pertinence/provenance des assets 15, animation/caméra 10, typographie/audio/finition 10. Toutes les contraintes explicites — sujet, durée, format, son et identité visuelle — doivent aussi passer ; une moyenne élevée ne compense pas une contrainte manquée. Corriger en interne les défauts évidents avant de demander à l'utilisateur son temps ou ses crédits pour la revue.
- Contrôler le contenu et le rendu des assets, pas seulement leurs chemins. Le SVG OpenAI local utilise un tracé noir par défaut, invisible sur un fond sombre : vérifier le logo dans l'aperçu final. Un nom de marque écrit ne remplace pas un logo demandé. Vérifier que titre, sous-titre et autres textes ne se chevauchent à aucun moment.
- Tenir un inventaire par scène indiquant l'asset, son rôle, sa provenance, s'il était déjà local ou s'il a été téléchargé, et son statut de validation. Une ressource trouvée n'est pas automatiquement une ressource retenue ; une ressource annoncée comme téléchargée doit réellement avoir été obtenue et contrôlée.
- Employer d'abord les moyens de prévisualisation déjà installés. La vérification de syntaxe et l'existence des fichiers ne valident ni l'apparence ni la composition. Si aucun aperçu visuel n'est possible avec les moyens présents, dire exactement ce qui n'a pas été contrôlé.
