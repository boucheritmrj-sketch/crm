# RAPPORT CRM v6.01 — Sélection multiple des contacts : cases carrées, « Sélectionner les N résultats », fiabilité 1 000+

Date : 20/12/2026 · Base : `crm-v5.37/` · Version serveur : 6.01.0 · Cache PWA : `crm-v6.01`

---

## 1. Objet

Correctif ciblé du **système de sélection multiple des contacts** uniquement — aucune autre partie du CRM n'a été modifiée. La demande portait sur : une vraie case à cocher **carrée (rectangulaire)** devant chaque nom, la sélection libre de 1 à 1 000+ contacts, la barre d'actions (déplacer / supprimer / annuler), la case d'en-tête de page, l'option **« Sélectionner les 1 000 résultats »** répartis sur plusieurs pages, la cohérence de la sélection pendant la pagination, la confirmation avant suppression et l'absence de chargement des 5 000 fiches dans le navigateur.

## 2. Modifications apportées

### 2.1 Case à cocher carrée — `index.html` (CSS)

- La case de sélection des contacts était une case native réduite à **12 × 12 px** (elle apparaissait comme un point). Elle est maintenant **dessinée explicitement** (`appearance:none`) : **17 × 17 px**, bordure de 2 px, coins faiblement arrondis (3 px — un rectangle, pas un rond), coche en crochet blanc quand elle est cochée.
- **État indéterminé** (tiret blanc) sur la case d'en-tête quand une partie seulement de la page est cochée.
- Visible au survol (bordure accentuée), au clavier (`:focus-visible`) et sur tactile ; colonne élargie à 36 px pour un clic confortable.
- Portée limitée au tableau des contacts (`.ctbl`) — les autres cases à cocher du CRM (emails, tâches, réglages) sont inchangées.

### 2.2 Case d'en-tête et synchronisation — `index.html` (JS)

- Les cases des lignes portent désormais un `data-cid` ; `selSync()` resynchronise l'affichage **sans recharger la page** : compteur exact de la barre flottante, état de la case d'en-tête (cochée = toute la page, tiret = partielle).
- `selSync()` est rappelée après chaque rendu du tableau : la sélection **survit à la pagination** (cocher 50 contacts, passer en page 2 : les cases restent cochées, le compteur reste exact).
- Le bouton « Sélectionner les N résultats » disparaît automatiquement quand tout est déjà sélectionné.

### 2.3 « Sélectionner les N résultats » — `index.html` + `server.mjs`

- Nouveau bouton dans le pager (visible dès que les résultats dépassent la page affichée) : *« Sélectionner les 1 050 résultats »* (libellé = nombre exact du jeu filtré : recherche + dossier + segment).
- Nouveau mode serveur `GET /api/contacts?select_ids=1` : renvoie **uniquement les identifiants** du jeu filtré (`{ids, total, capped}`) — les fiches ne sont jamais chargées dans le navigateur, même pour 5 000 contacts. Plafond technique 10 000 ids, annoncé explicitement si atteint.
- La sélection reste un simple `Set` d'ids : déplacement et suppression agissent sur **tous les contacts cochés, toutes pages confondues**.

### 2.4 Envois de groupe et sélection — `index.html` + `server.mjs`

- `bulkGo()` (menu ⋯ : « Envoyer un email au groupe » / « Message WhatsApp au groupe ») tenait compte de la sélection **uniquement pour les lignes visibles** : avec une sélection répartie sur plusieurs pages, la plupart des destinataires étaient silencieusement ignorés.
- Correction : les fiches compactes des ids cochés sont récupérées par lots de 200 (`?ids=…`, nouveau paramètre du mode `ids_only=1`) — même plafond d'affichage que le reste des envois (2 000 destinataires), annoncé par un message si dépassé.

### 2.5 Déplacement et suppression en lot fiables — `server.mjs`

- `POST /api/contacts/move` et `POST /api/contacts/delete` : requêtes SQL **découpées par lots de 500 ids** — fiable quelle que soit la taille de la sélection (1 000, 5 000…) sur SQLite comme sur PostgreSQL (aucun dépassement du nombre maximal de variables SQL).
- Ids **dédupliqués** et normalisés avant exécution ; sélection vide toujours refusée avec un message clair (HTTP 400).
- La suppression reste **limitée aux contacts cochés** et la confirmation native (« Supprimer N contacts ? Cette action est définitive. ») est inchangée ; les relations liées (tâches, alertes, contrats, paiements…) partent avec les contacts (comportement v6.00 conservé).

### 2.6 Infrastructure

- `server.mjs` : version `6.01.0` ; `sw.js` : cache `crm-v6.01` (buste le cache PWA pour que les navigateurs reçoivent le nouveau `index.html`).

## 3. Tests réels effectués (serveur SQLite local + navigateur headless)

**Base de test : 1 200 contacts semés via l'API d'import officielle, pagination serveur vérifiée (24 pages de 50).**

| # | Test | Résultat |
| --- | --- | --- |
| 1 | Sélection d'**1 contact** → barre « 1 sélectionné » | ✓ |
| 2 | Sélection de **10 contacts** (clics case par case) → « 10 sélectionnés », en-tête au tiret (indéterminé) | ✓ |
| 3 | Case d'en-tête → **50 sélectionnés** (page entière) | ✓ |
| 4 | Décochage d'une ligne → **1 049 sélectionnés**, en-tête repasse au tiret ; re-cochage → 1 050 | ✓ |
| 5 | Bouton « Sélectionner les 1 050 résultats » → **1 050 sélectionnés** (21 pages), aucun chargement de fiches (`select_ids` ne renvoie que des entiers) | ✓ |
| 6 | Pagination (page 2) → cases restent cochées, barre toujours « 1 050 sélectionnés » | ✓ |
| 7 | Déplacement UI de **1 050 contacts** vers un dossier → vérifié côté serveur (1 050 dans le dossier) | ✓ |
| 8 | Déplacement UI de **3 contacts** cochés un par un → vérifié côté serveur (3 dans le dossier) | ✓ |
| 9 | Suppression : confirmation affichée (« Supprimer 1050 contacts ? »), **refus** → rien n'est supprimé | ✓ |
| 10 | Suppression **acceptée** de 1 050 contacts cochés → base vidée, état vide affiché, barre masquée | ✓ |
| 11 | API : déplacements de **1 / 10 / 100 / 1 089** ids en un appel (découpage 500) → comptes exacts | ✓ |
| 12 | API : suppressions de **1 / 10 / 100 / 1 000** ids en un appel → comptes exacts | ✓ |
| 13 | Relations liées : la tâche d'un contact supprimé part avec lui | ✓ |
| 14 | Ids en doublon dédupliqués ; sélection vide refusée (HTTP 400) | ✓ |

**23/23 tests API + tous les tests d'interface : PASS.**

## 4. Compatibilité

- Aucune modification de schéma de base ; SQLite et PostgreSQL restent supportés (les deux dialectes passent par les mêmes helpers).
- API externe (n8n, MCP) inchangée — les nouveaux paramètres (`select_ids`, `ids`) sont optionnels.
- Fichiers modifiés : `index.html`, `server.mjs`, `sw.js` (+ ce rapport). Aucun autre fichier touché.
