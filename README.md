# N5 Révisions

Web app de révision du vocabulaire JLPT N5 en répétition espacée, calée sur Genki I. Voir le PRD dans le projet.

- Aucune dépendance ni étape de build : des fichiers statiques à servir tels quels (GitHub Pages).
- Données : `data/vocab.json` et `data/kanji.json`, générés depuis `contenu-n5/n5_contenu.json` ; `data/blocs.json` contient les blocs de dessin (5 mots à dessiner, des mots en cartes, 1 kanji). Ajouter un bloc = ajouter une entrée avec les ids de `vocab.json`.
- Règles : un bloc validé par le rappel met ses mots en révision (« Je savais » → 3 jours, « Pas encore » → demain) et débloque 2 cartes kanji (lecture, écriture, en QCM). Un mot est acquis au palier 80 jours.
- Progression : `localStorage` du téléphone, export/import en JSON depuis l'écran Sauvegarde.
- Hors ligne : `sw.js` met tout en cache. Incrémenter `VERSION` dans `sw.js` à chaque mise en ligne.

Test local : `python3 -m http.server` dans ce dossier, puis ouvrir http://localhost:8000.
