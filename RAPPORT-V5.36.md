# RAPPORT V5.36 — Refonte de l'UI Contacts : intuitive, sans explication nécessaire

> Date : 20 décembre 2026 — application « CRM n8n », base : v5.35 (import Excel adaptatif conservé).
> Demande : « j'aime pas le design, les boutons sont trop difficiles à voir et comprendre — refaire toute l'UI pour que le client comprenne sans qu'on lui montre ». Tout a été vérifié **à l'écran dans un vrai navigateur** (desktop 1400 px et mobile 375 px), y compris un import Excel complet réalisé par l'interface.

## 1. Diagnostic (ce qui rendait l'écran incompréhensible)

| Problème constaté | Conséquence pour un nouveau client |
| --- | --- |
| Boutons « Modifier » et « Supprimer » de chaque ligne **invisibles** (opacité 0, apparaissaient seulement au survol de la souris) | Le client ne trouve jamais comment modifier un contact |
| Toutes les actions principales (« Nouveau contact », « Importer », « Exporter ») enterrées dans un menu déroulant « Menu » | Le client ne sait pas où cliquer pour commencer |
| Boutons **icônes seules** sur les dossiers (avion ✈, crayon ✏, poubelle 🗑 sans texte) | Impossible de deviner « Envoyer / Renommer / Supprimer » |
| Assistant d'import en onglets techniques, sans indication d'étape | Le client se perd entre « fichier » et « mapping » |
| Barre de sélection illisible (cases à cocher sans consigne) | On ne comprend pas à quoi servent les cases |
| États vides = une phrase grise sans bouton | Écran vide = bloque sans aide |

## 2. Ce qui a été refait

### 2.1 Boutons enfin visibles et compréhensibles
- Chaque ligne du tableau a désormais un bouton **« ✏ Modifier »** toujours visible (plus jamais caché au survol) et la poubelle rouge à côté, plus grandes et plus lisibles.
- Les cartes de dossier portent des boutons **avec libellé** : « Envoyer », « Renommer », « Supprimer » — fini les icônes à deviner.
- Les deux actions principales sont des **boutons explicites dans l'en-tête**, sur chaque vue Contacts : **« + Nouveau contact »** (violet, action principale) et **« Importer » / « Importer Excel / CSV »**. Ce qui reste rare (export CSV, envoi groupe email/WhatsApp) est regroupé sous « Plus d'actions ▾ » clairement nommé.
- Quand un dossier est ouvert : boutons « Renommer » et « Supprimer » **avec leur texte**, plus de crayons muets.

### 2.2 La barre de sélection explique elle-même son usage
- Tant que rien n'est coché, une **consigne en pointillés** affiche : « ✨ Cochez des contacts pour les déplacer ou les supprimer en une fois » (elle se replie proprement sur mobile).
- Dès qu'une case est cochée, la consigne disparaît, la barre **s'illumine en violet** et les boutons « Déplacer (n) » / « Supprimer (n) » s'activent.

### 2.3 Assistant d'import guidé en 3 étapes
- **Fil d'étapes permanent** : `1 Choisir la source → 2 Vérifier les colonnes → 3 Importer`, avec pastille courante en violet et ✓ vert sur les étapes faites.
- Les onglets deviennent **3 grandes cartes explicites** : « Fichier Excel ou CSV — le plus simple… », « Copier-coller — copiez des cellules depuis Excel ou Google Sheets… », « Google Sheets — collez l'adresse d'une feuille partagée… ».
- La zone de fichier devient une **grande zone violette en pointillés : « Cliquez pour choisir votre fichier — ou glissez-le ici »**, avec **glisser-déposer** fonctionnel.
- L'étape 2 est titrée et numérotée (1 · dossier de classement, 2 · correspondance des colonnes, 3 · aperçu) avec une bannière « Votre fichier est lu ✓ — chaque colonne a été rangée automatiquement… » et les badges verts « reconnue » par colonne (v5.35).
- L'écran final affiche le fil d'étapes complété, le récapitulatif et les boutons « Fermer » / « Ouvrir le dossier ».

### 2.4 États vides qui débloquent la situation
Chaque tableau vide explique pourquoi et propose **directement les deux boutons utiles** : « + Ajouter un contact » et « Importer Excel / CSV » (messages différents pour « aucun contact », « dossier vide », « sans dossier »).

### 2.5 Aide contextuelle mise à jour
Le bouton « ? » de la page Contacts explique désormais le fonctionnement complet (dossiers = cartes, importer = colonnes reconnues, modifier = bouton Modifier, déplacer = cocher puis Déplacer).

## 3. Vérification à l'écran (navigateur réel)

- **Vue dossiers** : boutons « Importer Excel / CSV » + « Nouveau dossier » visibles en haut ; cartes avec boutons étiquetés — ✓ capture desktop et mobile.
- **Vue tableau** : « + Nouveau contact » violet, « Importer », « Colonnes », « Plus d'actions » ; consigne de sélection affichée puis remplacée par la barre active — ✓.
- **Parcours d'import complet réalisé par l'interface** (pas par l'API) : ouverture de l'assistant → upload d'un vrai .xlsx de test → étape 2 avec badges « reconnue » sur les 8 colonnes → clic « Importer 3 contacts » → « Import terminé · 2 contact(s) importé(s) · 1 doublon(s) ignoré(s) » (le doublon était déjà en base — preuve que la détection marche) → « Ouvrir le dossier » ramène dans le dossier créé. ✓
- **Mobile 375 px** : boutons empilés lisibles, aucune troncature après correction du repli de la consigne ; cartes sources en une colonne. ✓
- Aucune erreur JavaScript relevée pendant toute la session (`errors` navigateur vide). ✓
- Suites du projet : **46/46 tests passent** (sécurité + intégration, version 5.36.0).

## 4. Détails techniques
- Un seul bloc CSS ajouté (`<style id="v536">`) : boutons de ligne toujours opaques, cartes dossiers réorganisées (boutons sous le compteur), consigne de sélection, fil d'étapes `.wsteps`, cartes `.srccard` (avec `white-space: normal` — les `<button>` héritent d'un nowrap qui faisait déborder la grille), zone `.dz`, états vides `.emp`.
- JS : `cFolders()` et `cView()` réécrits pour les barres d'actions ; `selSync()` met à jour l'état « on » ; assistant `IMP` : `steps()`, cartes sources, `readFile()` centralisé (clic OU dépôt), numérotation des sections de l'étape 2.
- Aucune route, aucune table, aucune dépendance modifiée — tout le backend v5.35 est intact.
