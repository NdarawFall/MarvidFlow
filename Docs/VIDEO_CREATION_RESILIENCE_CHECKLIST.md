# Checklist — continuité des créations vidéo

Objectif : une création continue côté serveur quand l’utilisateur quitte `video_processus`, et une création interrompue reste visible et reprenable après une erreur, une fermeture de l’application ou une coupure réseau.

## Étapes

- [x] Cartographier le lancement asynchrone, le suivi, les checkpoints, le retour Studio et la reprise.
- [x] Préserver un état de reprise lisible dans la bibliothèque après un échec ou un redémarrage.
- [x] Refuser toute reprise d’un checkpoint déjà terminé et empêcher deux reprises simultanées du même fichier.
- [x] Recalculer la progression de reprise à partir des éléments persistés, sans conserver un ancien 99–100 % trompeur.
- [x] Permettre de quitter le suivi et d’y revenir depuis l’entrée de vidéo en cours ou interrompue du Studio.
- [x] Vérifier statiquement les chemins de statut, de reprise, de bibliothèque et de checkpoint.

## Diagnostic initial

- Le pipeline est lancé dans une tâche asynchrone côté `studio-server.cjs` ; la page de suivi ne possède pas le processus et sa navigation ne devrait pas l’annuler.
- Les checkpoints par vidéo conservent le prompt, le plan, les assets, la voix, les scènes, les étapes et les journaux.
- Le registre `activeCreationJobs` est uniquement en mémoire. Après redémarrage, le Studio ne peut retrouver qu’un brouillon HTML accompagné de son checkpoint.
- Le chemin d’erreur supprimait le brouillon HTML mais laissait le checkpoint ; après redémarrage, la bibliothèque ne voyait donc plus la vidéo à reprendre.
- La reprise acceptait aussi un checkpoint `completed`, et la progression de reprise conservait son ancienne valeur maximale même lorsque le pipeline revenait à une étape antérieure.

## Corrections appliquées

- Une erreur du pipeline conserve le HTML, enregistre `interrupted`, l’erreur et les journaux dans le checkpoint ; un brouillon de récupération est créé si le HTML manque.
- Après redémarrage, un checkpoint resté `processing` est reclassé `interrupted` et réapparaît dans la bibliothèque.
- Le Studio distingue les créations actives et celles à reprendre ; les deux ouvrent leur suivi avec le chemin vidéo.
- La route de reprise refuse un checkpoint terminé et une seconde reprise simultanée du même fichier.
- La progression repart de l’état durable (voix, assets et scènes marquées terminées) et reste sous 100 % jusqu’à la réussite du pipeline.
- Quitter la page de suivi n’interrompt pas le travail : le pipeline s’exécute côté serveur. Une fermeture de l’application interrompt le processus ; à la relance, le checkpoint permet de relancer les étapes non sauvegardées. Une requête externe interrompue en plein milieu reprend au dernier point sauvegardé, pas à l’intérieur de cette requête.
