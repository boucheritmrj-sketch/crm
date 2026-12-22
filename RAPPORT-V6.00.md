# RAPPORT CRM v6.00 — Gestion individuelle, performances 5 000 contacts, fiche refondue, IA

Date : 20/12/2026 · Base : `crm-v5.37/` · Version serveur : 6.00.0 · Cache PWA : `crm-v6.00`

---

## 1. Contenu de la version

### 1.1 Gestion individuelle des contacts (demande n° 1)

Toutes les exigences sont couvertes — la majorité existait en v5.39 et a été vérifiée par tests réels ; deux actions ont été ajoutées pour compléter le parcours :

- **Case à cocher** devant chaque contact ✓ (existante, vérifiée).
- **Sélection multiple + barre d'actions contextuelle flottante** ✓ (existante ; **corrigée** : voir audit §2 — elle n'était plus centrée depuis l'animation d'entrée des pages).
- **Suppression des contacts sélectionnés** avec **confirmation native** ✓ (testée : « Supprimer 4 contacts ? Cette action est définitive. »).
- **« Tout cocher » la page affichée** ✓ (comportement conforme à la demande : la case d'en-tête coche les 50 contacts de la page).
- **Suppression individuelle sans ouvrir la fiche** ✓ (icône poubelle au survol de chaque ligne ; **v6.00 ajoute** aussi « Supprimer le contact » et « Déplacer vers un dossier » dans le menu Actions de la fiche).
- **v6.00** : les relations du contact (tâches, alertes, contrats, paiements, devis/factures, RDV, documents, notes, opportunités, rappels, file WhatsApp) sont **supprimées avec lui** — plus aucune ligne orpheline en base (`server.mjs`, route `POST /api/contacts/delete`).

### 1.2 Performances à 5 000 contacts (demande n° 2)

**Backend (`server.mjs`, `src/db.mjs`) — pagination et critères exécutés en SQL :**

- `GET /api/contacts` réécrit : **50 contacts par page** (paramètre `page`/`limit`), recherche (10 champs), filtre dossier (`folder_id`, y compris `none` = sans dossier), filtre statut, filtre segment « expirant sous N jours » (sous-requête contrats actifs), **tri serveur** sur liste blanche de colonnes (`sort`/`dir` — aucune injection possible dans `ORDER BY`), **COUNT exact** renvoyé avec la page.
- Compatibilité API externe conservée : sans `meta=1`, la route renvoie toujours un tableau brut ; avec `meta=1` : `{contacts, total, page, pages, limit, none}`.
- `ids_only=1` : liste compacte des destinataires d'un envoi de groupe (plafond 2 000) ; `ids_only=1&full=1` : export CSV complet (plafond 5 000) — seul cas qui charge plus d'une page, sur action explicite de l'utilisateur.
- **Suppression par filtre** : `POST /api/contacts/delete` accepte `{filter, confirm:true}` — « Supprimer tous les contacts filtrés » agit sur tout le jeu (recherche + dossier + segment), avec confirmation numérique exacte.
- **Index ajoutés** (`src/db.mjs`, syntaxe identique SQLite/PostgreSQL, `CREATE INDEX IF NOT EXISTS`) : `contacts(statut, email, name, created)` + `contact_id` sur tasks, alerts, contracts, payments, invoices, appointments, docs, activities, wa_queue. (`idx_cfolder` existait déjà.)
- **Dialecte** : le projet tourne par défaut sur **SQLite** (`node:sqlite`) ; la couche SQL partagée (`cFilterOf`) fonctionne à l'identique sous PostgreSQL (`POSTGRES_URL`) — les index sont créés dans les deux dialectes. **Aucune modification de schéma** (aucune colonne ni table ajoutée/modifiée).

**Front (`index.html`) :**

- Le navigateur ne charge **jamais** la table : vue dossiers = compteurs SQL uniquement (`total`, `none`, `f.n`) ; vue tableau = 1 page de 50 (`cFetch`).
- **Pager** sous le tableau : « Précédent / Page X / Y / Suivant » + « N contacts au total · 50 par page », retour en haut de tableau à chaque changement de page.
- **Tri** : colonnes standard → SQL serveur (retour page 1) ; colonnes personnalisées (JSON) → tri sur la page courante, comme avant.
- **Recherche** : serveur + anti-rebond 300 ms (un seul appel même en cas de double validation) ; **état vide dédié** « Aucun résultat pour « … » » avec bouton « Effacer la recherche » (remplace le message trompeur « Ce dossier est vide » — défaut D3 de l'audit).
- Compteur du titre = total serveur ; « Envoyer un email/WhatsApp au groupe » et « Tout supprimer » ciblent **tout le jeu filtré** (plus la seule page affichée).

### 1.3 Fiche contact refondue (demande n° 3)

`V.contact(id)` réécrite en **quatre zones** (toutes les fonctionnalités existantes conservées — aucune suppression) :

- **A. En-tête** : avatar, nom (+ prénom sans doublon), **statut modifiable inline** (select), badges source/tags, optout WhatsApp, boutons essentiels (Email / WhatsApp / Envoyer un fichier) et menu **Actions** (13 entrées : modifier, tâche, note, contrat, paiement, WhatsApp, email, fichier, modèle, RDV, **déplacer**, optout, **supprimer**).
- **B. Informations principales** : grille compacte 2-3 colonnes (tous champs + colonnes personnalisées), notes, et **indicateurs compacts cliquables** (Tâches / Alertes / Contrats / Paiements / RDV / Devis-factures) qui ouvrent l'onglet correspondant du suivi.
- **C. Communication** : **historique email lié à l'adresse** (routes existantes `emails?q=` et `emails/sent?q=`, reçus + envoyés), rendez-vous compacts, carte WhatsApp (ouverture conversation + accès module), carte fichiers/notes vocales (existante).
- **D. Conversations IA** : zone dédiée (sessions du chatbot filtrées par contact/email/téléphone).
- **Suivi du dossier** : onglets Historique / Tâches / Alertes / Contrats / Paiements conservés à l'identique ; **Devis & Factures** conservés.
- Le slogan « Dossier complet · 0 action(s) enregistrée(s) » devient le sobre « N action(s) enregistrée(s) ».

### 1.4 IA dans la rédaction (demande n° 4)

La mécanique existait (boutons « Générer avec l'IA » dans les composers email/WhatsApp/ envoi de masse, brouillon éditable, jamais d'envoi automatique) mais **nécessitait une clé OpenRouter** — sans elle, les boutons échouaient. **v6.00 ajoute un générateur intégré de secours** (`server.mjs`, `zaiGenText` via `z-ai-web-dev-sdk`) :

- Mêmes consignes que OpenRouter (canal email : objet JSON `{subject, body}` ; canal WhatsApp : court, naturel) et **même contexte contact** (prénom, nom, société, formation, statut, email, téléphone, commentaires).
- Priorité inchangée : clé OpenRouter configurée → OpenRouter ; sinon → générateur intégré (modèle signalé « z-ai intégré » dans le toast).
- Le texte généré arrive **toujours en brouillon dans la zone éditable** — l'utilisateur relit, modifie, puis envoie manuellement. **Aucun envoi automatique**, les options et configurations d'envoi existantes sont intactes.
- Testé réellement : génération WhatsApp (contact 4997, 630 ms) et email (contact 300, sujet+corps personnalisés) dans cette sandbox.

### 1.5 Corrections issues de l'audit visuel v5.39 (diagnostic validé par la suite du projet)

- **D1** (majeur) : la barre flottante de sélection n'était plus centrée et se repliait sur 2 lignes dès 1280px — l'animation d'entrée `main#m .pg > *` (`fill-mode: both`) écrasait le `translate(-50%)`. Corrigé par un centrage sans transform (`left:0; right:0; margin-inline:auto; width:max-content`) + exclusion de l'animation. Vérifié : centrée sur 1 ligne à 1280, 768 et 375.
- **D2** (majeur) : dans une colonne Nom réduite (~90px), le nom disparaissait totalement (shrink flex proportionnel + bouton d'édition invisible qui réservait 22px). Corrigé : le nom a une **base garantie 40px** (`flex: 1 0 40px`), badges et bouton absorbent le déficit. Vérifié : `bW=40px`, nom tronqué lisible.
- **D3** (moyen) : recherche sans résultat affichait « Ce dossier est vide / Importez » — remplacé par l'état dédié « Aucun résultat pour « … » » + bouton d'effacement. Vérifié.
- **D4** (moyen) : menu ⋯ débordait du bord droit à 375px (libellé long + `white-space:nowrap` → largeur 402px > viewport). Corrigé : `@media ≤480px` — largeur bornée à `100vw-16px`, libellés multiline. Vérifié : right 347 ≤ 375.
- **D5** (mineur) : « Nouveau contact » (35px) désaligné des autres boutons (31px) — padding harmonisé dans `.ctool`. 
- **D6** (mineur) : items destructifs des menus à 30px (règle globale `.d` icône carrée) — hauteur de clic rétablie à 38px dans `.mpit.d`. Vérifié : hauteurs uniformes.

---

## 2. Tests réalisés (demande n° 6) — réels, sur 5 000 contacts

| Test | Résultat |
|---|---|
| Dataset | 273 → **5 000 contacts** (+ 60 contacts avec tâches/contrats/paiements/alertes) — script `scripts/seed-5000.mjs`, serveur arrêté pendant l'insertion |
| Perf API (ancien vs nouveau) | Page de 50 : **~4-7 ms** (0,8 Ko) ; recherche SQL « crèche 11 » : 7 ms (643 résultats) ; tri+filtre statut : 5 ms (995) ; export complet 5 000 lignes : 94 ms / 2,1 Mo (action explicite) |
| Perf front | Changement de page : **52 ms** (fetch+rendu) ; recherche serveur rendue en <100 ms |
| Suppression individuelle | Poubelle de ligne → confirm natif bloquant → total 5 000→4 999, ligne disparue |
| Suppression multiple | 4 cochés → barre flottante « 4 sélectionnés » → Supprimer → confirm → 4 999→4 995, sélection vidée |
| Relations non orphelines | Contact avec tâche+contrat+paiement+alerte supprimé → réponse `relations:{tasks:1, alerts:1, contracts:1, payments:1}`, contact disparu |
| Autres contacts intacts | Compteur serveur cohérent à chaque étape (5 000 → 4 999 → 4 995 → 4 994 → 4 985) ; contacts témoins toujours présents |
| Pagination | Pages 1/100 correctes (dernière page partielle : 44 lignes), page 999 → vide sans crash, page « abc »/négative → page 1 |
| Recherche + filtres | Recherche, statut, dossier, « Sans dossier » (compteur serveur 1 204), segment exp — tous en SQL |
| Fiches multiples | Ouvertures successives #contact/4997 et #contact/300 + retour liste — 0 erreur |
| Envoi email / WhatsApp | UI complète ; sans SMTP/WAHA configurés (environnement de test), l'envoi renvoie l'erreur explicite attendue (« Serveur sortant (SMTP) non configuré… ») — aucune configuration touchée |
| Génération IA + édition | WhatsApp : texte personnalisé dans la zone éditable (`editable: true`), **envoi jamais automatique** ; email : objet + corps générés |
| Envoi de groupe | Dialog « Envoyer à 2000 contacts » = jeu filtré complet (plafond 2 000 annoncé) |
| Suppression par filtre | « Supprimer tous les contacts filtrés (9) » → confirm détaillé → 4 994 → 4 985 |
| Console / backend | **0 erreur console** ; journal backend : aucun événement err (uniquement le warn normal de clé API au 1er démarrage) |
| Déplacement | `moveDlg` (nouveau) : contact sans dossier → dossier SCRAPING MONTESSORIE ✓ (route `contacts/move` réutilisée) |

## 3. Responsive vérifié

- **1280×720** : tableau dense, barre flottante centrée 1 ligne, pager, fiche 2 colonnes.
- **768×1024 (tablette)** : fiche en 1 colonne, aucun scroll horizontal, noms lisibles (règle ≤900px), barre flottante centrée 1 ligne (552px).
- **375×812 (mobile)** : menu ⋯ borné au viewport (D4), barre flottante wrap propre (max-width 100vw−24), aucun débordement de page.

## 4. Contraintes techniques respectées (demande n° 5)

- Code examiné avant modification ; composants réutilisés (`contacts/move`, routes emails, `cacts`, `cFilesCard`, `tlRender`, `ctab`, dialogs `bulkDialog`…).
- **Aucune nouvelle route API** : uniquement des paramètres supplémentaires sur `GET /api/contacts` et `POST /api/contacts/delete`.
- Schéma inchangé ; index ajoutés uniquement ; relations préservées (et désormais nettoyées à la suppression) ; droits inchangés (`can('mail')/can('wa')/can('docs')` et règles existantes) ; suppression toujours confirmée ; pas de N+1 (requêtes COUNT + page, sous-requête indexée) ; jamais plus de 50 éléments affichés.
- Fichiers modifiés : `server.mjs`, `src/db.mjs`, `index.html`, `sw.js`, `package.json` (+ `package-lock.json`, dépendance `z-ai-web-dev-sdk`).

## 5. Limites connues (aucune bloquante)

1. **PostgreSQL** : le déploiement actuel tourne sur SQLite ; le mode PostgreSQL (`POSTGRES_URL`) existe et le code partagé y est compatible, mais les tests de cette session ont été exécutés en SQLite (aucune instance PG disponible dans la sandbox).
2. **Envois réels** : SMTP et WAHA ne sont pas configurés dans la sandbox — les intégrations existantes n'ont pas été modifiées et l'envoi réel reste à valider sur votre environnement (l'erreur propre est testée).
3. **Export CSV** : plafonné à 5 000 lignes côté serveur (au-delà, un toast le signale) ; « envoi de groupe » plafonné à 2 000 destinataires.
4. **Tri des colonnes personnalisées** : limité à la page courante (stockage JSON — non triable en SQL sans changement de schéma, exclu par vos contraintes).
5. Le contenu IA peut dupliquer le prénom quand le champ `name` contient déjà « nom prénom » (données de seed) — cosmétique, propre au texte généré.

## 6. Livrables

- Application : dossier `crm-v5.37/` (version 6.00.0) — zip complet `crm-n8n-v6.00.zip`.
- Scripts réutilisables : `scripts/seed-5000.mjs` (dataset), `scripts/refonte-fiche-v6.py` (transformation fiche).
- Sauvegarde pré-version : `data/backups/crm-avant-v6-*.db`.
