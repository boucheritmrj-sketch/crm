# RAPPORT V5.34 — Module « Cold Emailing » (branché sur vos webhooks n8n)

> Date : 20 décembre 2026 — application « CRM n8n », base : v5.33 (module Élèves et tous les correctifs conservés).
> Contexte : vous envoyez du cold emailing avec vos workflows n8n. Le CRM choisit la **base de contacts** (dossier) et la **catégorie** (statut) à prospecter, envoie les lots à votre **webhook d'envoi n8n** dans la limite du **plafond quotidien (300 par défaut)**, affiche le **nombre d'emails en cours** renvoyé par votre **webhook Redis**, et vous **notifie dans le CRM dès que la campagne est terminée**.

## 1. Ce qui a été ajouté

### 1.1 Navigation

- Nouvelle rubrique **« Cold Emailing »** dans le groupe **Communication**, entre Email et WhatsApp (icône enveloppe « envoyer »).
- Permission par compte : « Cold Emailing » est cochable dans la page Utilisateurs (comme les autres rubriques) ; côté serveur les routes `/api/cold/*` sont protégées par la règle `cold`.
- Paramètres → « Toutes les connexions du CRM » : nouvelle carte **« 2 bis · Webhook Cold Emailing — fin de campagne »** avec l'adresse à coller dans n8n (bouton Copier).

### 1.2 Données (2 tables, SQLite et PostgreSQL)

| Table | Contenu |
| --- | --- |
| `cold_campaigns` | campagne : nom, **base** (dossier), **catégorie** (statut), objet, message, **daily_quota (défaut 300)**, batch_size (défaut 50), **webhook_url** (envoi n8n), **redis_url** (compteur), statut (brouillon / en cours / en pause / terminée), dates et erreurs |
| `cold_sends` | file d'envois : une ligne par contact de la campagne (email, nom, prénom, entreprise), statut (en attente / en cours / envoyé / erreur), date d'envoi, erreur |

Règles de sécurité appliquées : whitelist stricte des champs (même mécanique que les autres tables), identifiants SQL contrôlés, index sur (campagne, statut) et sur la date d'envoi.

### 1.3 Fonctionnement du moteur (côté serveur)

- **Création** : au moment de créer la campagne, les contacts de la base (dossier) filtrés par la catégorie (statut), **ayant une adresse email** et hors liste d'oubli (`optout_wa`), sont **copiés dans la file** de la campagne — la campagne ne change pas si la base évolue ensuite.
- **Envoi par lots** : « Démarrer » envoie le premier lot au **webhook d'envoi n8n** (POST JSON, 30 s de délai). Le payload contient `campaign_id`, le nom de la campagne, la taille du lot, les compteurs `sent_today` / `quota` / `pending` et, pour chaque contact : `send_id`, `contact_id`, `email`, `prenom`, `nom`, `entreprise`, ainsi que l'**objet et le message déjà personnalisés** (variables `{prenom} {nom} {entreprise} {email}` rendues par le CRM).
- **Un seul lot à la fois** : les lignes du lot passent « en cours » ; le CRM n'envoie le lot suivant qu'après le rappel du workflow n8n (pas de doublons).
- **Plafond quotidien** : appliqué **par le CRM** — aucun lot ne part au-delà du quota du jour (compté sur `sent_at`). Une campagne dont la file n'est pas terminée **reprend automatiquement le lendemain**.
- **Autopilote (60 s)** : une boucle interne enchaîne les lots des campagnes « en cours » tant que le quota du jour n'est pas atteint, puis clôture les campagnes terminées.
- **Webhook Redis** : pour chaque campagne active, le CRM appelle l'URL « Redis » de l'utilisateur (délai 10 s, format souple accepté : `in_progress`, `count`, `pending`, `running`, `value`…) et affiche le **nombre d'emails en cours** sur la carte de campagne.
- **Fin de campagne** : quand toute la file est traitée (ou sur réception de `{"event":"done"}`), la campagne passe « terminée » et une **notification est créée dans le CRM** (cloche 🔔 + onglet Alertes, type workflow, source n8n) avec le nombre d'emails envoyés et les erreurs éventuelles.

### 1.4 Webhook entrant « fin de campagne » (n8n → CRM)

Adresse : `/api/hooks/cold/<token>` (token généré automatiquement, affiché dans la rubrique Cold Emailing et dans Paramètres → 2 bis).

| Payload reçu | Effet |
| --- | --- |
| `{"campaign_id": 1, "sent": 50}` ou avec `send_ids: [...]` | marque le lot courant « envoyé » (par send_ids si renvoyés, sinon les N plus anciens « en cours ») |
| `{"campaign_id": 1, "sent": 48, "failed": 2, "error": "…"}` | 48 « envoyés » + 2 « erreur » avec le motif |
| `{"campaign_id": 1, "event": "done", "sent": 300}` | campagne « terminée » **+ notification CRM immédiate** |
| sans rappel | l'autopilote clôt et notifie de lui-même dès que la file est vide |

### 1.5 Interface « Cold Emailing »

- Bandeau de compteurs : emails envoyés aujourd'hui (toutes campagnes), nombre de bases, nombre de campagnes.
- Carte « Webhook de fin de campagne » avec l'adresse à copier dans n8n.
- Carte par campagne : badges statut/base/catégorie/plafond/lot, **5 compteurs** (envoyés, **en cours via Redis**, aujourd'hui / quota, en attente, erreurs), **barre de progression**, dernier lot, dernière erreur.
- Actions : **Démarrer / Reprendre / Pause / Lot suivant / Modifier / Journal / Supprimer**.
- Formulaire de création guidé : **Base de données** (dossier du CRM, avec le nombre de contacts « avec email » de chaque dossier, option « sans dossier ») et **Catégorie** (statut du contact, avec les comptes réels) ; objet + message avec variables cliquables ; plafond (défaut **300**) et taille des lots (défaut 50) ; les deux webhooks n8n.
- Journal détaillé : les 100 derniers envois de la campagne (destinataire, statut, date, erreur).
- Rafraîchissement automatique des compteurs toutes les 30 s tant que la page est ouverte.

## 2. Branchement n8n (2 workflows fournis, à importer)

### 2.1 `n8n-cold-emailing.json` — envoi des lots

Importez-le dans n8n puis :

1. **Webhook (réception du lot)** — POST `cold-emailing` : c'est **cette URL de production** que vous collez dans la campagne (champ « Webhook n8n — envoi »). Elle répond immédiatement au CRM puis traite le lot.
2. **Envoyer l'email** — nœud SMTP : choisissez vos credentials SMTP et votre expédieur. Le sujet et le texte arrivent déjà personnalisés depuis le CRM (`$json.subject`, `$json.message`).
3. **Redis INCR/DECR** — nœuds Redis : choisissez vos credentials. Clés utilisées : `cold:in_progress` (incrémente avant l'envoi, décrémente après) et `cold:sent:today`.
4. **CRM — lot traité** — nœud HTTP Request : collez l'adresse **Webhook Cold Emailing** affichée dans le CRM. Il renvoie `{campaign_id, sent}` : le CRM marque le lot « envoyé » et, si la file est vide, clôt la campagne et **vous notifie**.

Le workflow envoie **un email à la fois** (boucle) : le compteur Redis « en cours » est donc toujours fidèle.

### 2.2 `n8n-cold-redis.json` — compteur « emails en cours »

Webhook GET `cold-redis-status` → lit les deux clés Redis → répond `{ "in_progress": n, "sent_today": x }`. Collez son URL de production dans le champ **« Webhook Redis »** de la campagne : la carte affiche « En cours (Redis) » en direct.

### 2.3 Ordre de branchement

1. Importez les deux workflows, configurez SMTP + Redis, **activez-les**.
2. Dans le CRM : Cold Emailing → **Nouvelle campagne** → base + catégorie + objet + message → collez les deux URLs → Créer.
3. **Démarrer** : le premier lot part immédiatement, puis les lots s'enchaînent automatiquement (60 s) dans la limite du plafond.
4. À la fin : notification dans la cloche et l'onglet Alertes ; la carte passe « Terminée ».

## 3. API (protégées par session / clé API)

| Méthode + route | Rôle |
| --- | --- |
| `GET /api/cold/overview` | bases + catégories avec compteurs, campagnes + stats (dont Redis), plafond du jour, adresse du hook |
| `POST /api/cold` | création de campagne (base, catégorie, objet, message, quota, lot, webhooks) + copie de la file |
| `PUT /api/cold/{id}` | modification (nom, webhooks, objet, message, quota, lot) |
| `POST /api/cold/{id}/start` · `/pause` · `/resume` | cycle de vie (start envoie le premier lot) |
| `POST /api/cold/{id}/dispatch` | forcer le lot suivant sans attendre l'autopilote |
| `GET /api/cold/{id}/status` | compteurs + appel du webhook Redis |
| `GET /api/cold/{id}/log` | 100 derniers envois |
| `DELETE /api/cold/{id}` | supprime la campagne et sa file (les contacts du CRM ne sont pas touchés) |
| `POST /api/hooks/cold/{token}` | webhook public : rappel n8n (lot envoyé / fin de campagne) |

## 4. Tests (vérifiés sur cette version)

- Tests unitaires sécurité : **17/17 passent** ; tests d'intégration : **29/29 passent** (assertions de version MCP mises à jour vers 5.34.0).
- Scénario end-to-end réel exécuté sur un CRM local (SQLite) : 22 contacts (dont 14 « Nouveau »), campagne sur la base « Prospection Alger » / catégorie « Nouveau » (file = 14, les contacts sans email et les autres statuts exclus), lots de 5 vers un **mock n8n** qui rappelle le CRM, autopilote → lots 5 + 5 + 4 → campagne « terminée », **notification « Cold emailing terminé »** reçue dans les Alertes, webhook Redis interrogé avec succès (`in_progress: 3, sent_today: 17`), journal = 14 lignes « envoyé ».
- Cas d'erreur vérifié : webhook n8n injoignable → les lignes du lot passent « erreur » avec le motif, la campagne affiche l'alerte, aucune perte de file (relance possible).
