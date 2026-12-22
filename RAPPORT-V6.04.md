# RAPPORT CRM v6.04 — Menu « Actions » réparé + en-tête fiche épuré + cases de sélection redesignées

Date : 20/12/2026 · Base : `crm-n8n-v6.03.zip` (dossier `crm-app/crm-v5.37/`) · Version serveur : 6.04.0 · Cache PWA : `crm-v6.04`

---

## 1. Objet

Trois demandes sur le **tableau de bord d'un contact (fiche)** et la **liste des contacts** :

1. **Le menu déroulant « Actions » s'ouvre puis se referme tout de suite**, et « quand on essaie de dérouler la liste, elle se ferme aussi » — le rendre réellement utilisable.
2. **Retirer le bouton « Modifier la fiche » à côté de « Actions »** (ainsi que les raccourcis Email / WhatsApp / Envoyer un fichier) : ces actions existent déjà toutes dans le menu « Actions », les boutons ne servaient à rien.
3. **Changer le design de la case à cocher** devant chaque contact (celle qui sert à sélectionner des contacts à supprimer ou déplacer) — l'ancien carré gris aux coins droits était peu lisible et peu moderne.

Aucune route API, aucune intégration (email, WhatsApp, IA, n8n), aucun modèle de données modifié.

## 2. Cause racine du bug du menu (diagnostiquée et reproduite en navigateur réel)

- La liste « Actions » de la fiche contient **14 entrées (~600 px de haut)** mais le menu est borné à **340 px** avec défilement interne.
- Le gestionnaire qui ferme le menu écoutait l'événement `scroll` **en phase de capture sur `window`** : il recevait donc **aussi le défilement À L'INTÉRIEUR du menu**. Résultat : dès qu'on faisait défiler la liste pour atteindre les dernières entrées (obligatoire, la liste dépasse le cadre), le menu se fermait instantanément. Sur téléphone, les micro-défilements tactiles au moment du clic fermaient même le menu dès l'ouverture — d'où « il s'ouvre et se ferme rapidement ».
- Reproduction : mobile 390×844, menu ouvert → `scrollHeight` 602 px vs cadre 338 px → un simple défilement interne fermait le menu (avant) ; il reste ouvert (après).

## 3. Corrections

1. **Défilement interne du menu** (`V.menuPop`, `index.html`) : le gestionnaire de fermeture **ignore désormais tout `scroll` qui se produit dans le menu lui-même** (test `p.contains(ev2.target)` avec garde `instanceof Node` — un `resize` a `window` comme cible, pas un Node), et **ignore tout scroll/resize pendant les 450 ms qui suivent l'ouverture** (absorbe les parasites tactiles : barre d'adresse, rebonds). La fermeture au clic à l'extérieur reste immédiate.
2. **Menus orphelins** : après une fermeture par clic extérieur ou par second clic sur le bouton, le popup restait détaché dans `<body>` au lieu de retrouver son bouton. `menuPop` passe maintenant par `V.ddClose()` (qui referme ET remet chaque popup dans son `.coldd`), et l'écouteur `click` de document fait pareil. Fini les popups qui peuvent rester flottants.
3. **Changement de page** : un menu laissé ouvert **survivait au changement de rubrique** (le popup détaché dans `<body>` n'était pas touché par le re-rendu) et restait affiché au-dessus de la nouvelle page. Un écouteur `hashchange` referme maintenant tous les menus déroulants et la cloche de notifications à chaque navigation.
4. **En-tête de la fiche épuré** : supprimés les boutons en doublon « Email », « WhatsApp », « Envoyer un fichier » (rangée `V.cacts`) et « Modifier la fiche » (crayon) — **tout est déjà dans le menu « Actions »** (14 entrées : Modifier la fiche, Nouvelle tâche, Nouvelle note, Nouveau contrat, Nouveau paiement, Message WhatsApp, Envoyer un email, Envoyer un fichier, Envoyer un message (modèle), Programmer un rendez-vous, Déplacer vers un dossier, Ne plus contacter par WhatsApp, Supprimer le contact). L'en-tête garde : identité, statut (sélecteur), métadonnées, **un seul bouton « Actions ▾ »**.
5. **Cases à cocher de sélection redesignées (v6.04)** — remplace le carré strict v6.02 (18 px, coins droits, bordure grise 2 px) par un design arrondi moderne :
   - case **19 px, coins arrondis 6 px**, bordure fine qui passe à l'indigo au survol avec léger halo ;
   - cochée : **remplissage indigo + coche blanche animée** (petit « pop » 160 ms), ombre douce ; clic : micro-échelle 0.88 ;
   - état **indéterminé** (case d'en-tête quand une partie de la page est cochée) : indigo + tiret blanc ;
   - **la ligne cochée prend un fond indigo très léger + un liseré indigo à gauche** (classe `rowchk` posée par `V.selSync`, donc appliquée aussi au re-rendu et à la pagination) : la sélection se repère d'un coup d'œil ;
   - les garde-fous `!important` (taille, ratio 1/1, `appearance:none`) sont conservés : aucun style tiers ne peut la déformer ; accessible au clavier (focus visible) et au tactile.
6. **Version** : `server.mjs` 6.04.0, `package.json` 6.04.0, cache PWA `crm-v6.04` (purge des anciens caches à l'activation — nécessaire pour que les téléphones reçoivent la correction), `manifest.webmanifest` inchangé.

## 4. Technique

- Fichier `index.html` uniquement côté interface : `V.menuPop` (gestionnaire scroll/resize), `V.ddClose` réutilisé dans `menuPop`, écouteur `click` document (re-hébergement), écouteur `hashchange` (fermeture des menus), bloc CSS « v6.04 » des cases `.ctbl`, `V.selSync` (classe `rowchk`).
- `tests/integration.test.mjs` : l'assertion de version MCP est passée à 6.04.0 (elle était restée à 5.39.0 depuis la v5.39 — échouait déjà avant ce correctif) ; le test IA accepte les deux comportements « sans clé OpenRouter » (400, ou brouillon rédigé par le générateur intégré v6.00 via le SDK z-ai — présent dans certains environnements).
- Aucune route, aucune requête, aucune donnée modifiée ; le menu « Actions » garde exactement les mêmes 14 entrées qu'en v6.03.

## 5. Vérifications (navigateur réel : Chromium desktop 1280×900 + iPhone 14 390×844, application servie par `server.mjs` sur SQLite)

- **T1** clic « Actions » → menu ouvert. **T2/T3** défilement DANS la liste (avant et après la période de grâce) → **le menu reste ouvert** (c'était le bug). **T4** resize après la période de grâce → fermeture normale. **T5** réouverture OK. **T6** clic à l'extérieur → fermeture + popup remis dans son bouton. **T7** double clic sur le bouton (ouvrir/fermer) → fermeture + remise en place. **T8/T9** menu ouvert + changement de page → menu refermé, plus de popup flottant. **Aucune erreur console.**
- **Fiche** : en-tête réduit à un seul bouton « Actions » (desktop et mobile 390 px) ; le menu déroulé reste ouvert pendant qu'on le fait défiler et montre toutes les entrées jusqu'à « Programmer un rendez-vous ».
- **Contacts** : 3 contacts cochés → cases indigo arrondies, lignes teintées avec liseré, case d'en-tête en état indéterminé (tiret), barre flottante « 3 sélectionnés · Déplacer vers · Déplacer · Supprimer · ✕ » inchangée ; sélection conservée à la pagination.
- **Suite API complète** : `npm test` → **48/48 réussis, 0 échec** (les 2 tests PostgreSQL sont inclus dans l'environnement avec SQLite ; l'assertion de version MCP et le test IA ont été alignés — voir §4).

## 6. Déploiement

Remplacer les fichiers par ceux de `crm-n8n-v6.04.zip`, redémarrer le serveur, puis **rechargement forcé (Ctrl+F5)** sur un onglet du CRM : le service worker bascule sur `crm-v6.04` et purge les anciens caches (sur téléphone : fermer et rouvrir l'onglet, ou actualiser deux fois).
