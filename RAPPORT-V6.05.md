# RAPPORT CRM v6.05 — Refonte Clean Minimal de la rubrique Cold Emailing

Date : 20/12/2026 · Base : `crm-n8n-v6.04.zip` (dossier `crm-app/crm-v5.37/`) · Version serveur : 6.05.0 · Cache PWA : `crm-v6.05`

---

## 1. Objet

Refonte UI/UX de la rubrique **Cold Emailing** : interface minimaliste organisée en **trois zones — Préparation · Lancement · Suivi** — avec un seul bouton principal, des cartes de statistiques et un suivi en temps réel. **Aucune autre rubrique modifiée ; aucune fonctionnalité retirée ; contrats des webhooks n8n inchangés.**

## 2. Analyse préalable (code + workflows n8n + webhooks réels)

- **Workflow d'envoi** (`n8n-cold-emailing.json`, webhook `POST …/webhook/cold-emailing`) : reçoit `{event:'batch', campaign_id, campaign_name, batch:[{send_id, contact_id, email, prenom, nom, entreprise, subject, message}], batch_size, sent_today, quota, pending, hook}` et répond `{ok:true, received, campaign_id}` ; il envoie les emails (SMTP), incrémente/décrémente Redis (`cold:in_progress`, `cold:sent:today`) puis rappelle le CRM (`POST /api/hooks/cold/<token>` avec `{campaign_id, sent}`). **Ce webhook est déclenché PAR LE SERVEUR** (`coldDispatch`), jamais par le navigateur — le contrat est conservé à l'identique.
- **Workflow Redis** (`n8n-cold-redis.json`, webhook `GET …/webhook/cold-redis-status`) : répond `{"in_progress": n, "sent_today": x}`. Le serveur le lit avec une tolérance de format (`in_progress|inprogress|running|pending|count|value` et `sent_today|sent|sent_count`) et le expose au frontend via `GET /api/cold/<id>/status`.
- **Webhooks réels** : `https://n8n.kroma-cloud.site` répond (instance joignable) ; au moment des tests, le webhook Redis renvoie 404 « workflow non activé » (production URL inactive) — l'interface gère ce cas (état indisponible, voir §5). **Le webhook d'envoi n'a jamais été appelé** pendant ce travail (aucun envoi réel).
- Les contacts sont copiés dans la file `cold_sends` à la création de la campagne ; les lots partent via l'autopilote (60 s) tant que le plafond du jour n'est pas atteint et qu'aucun lot n'est en cours — logique serveur inchangée.

## 3. Nouvelle interface (une seule vue, `index.html`)

**Zone A — Préparation** : Base de contacts (dossier / Tous / Sans dossier) ▾, Catégorie ▾, **compteur de destinataires actualisé** (nouvelle route `GET /api/cold/count` — un `COUNT(*)` filtré, **aucun contact chargé**), Modèle ▾ (insère objet + message d'un modèle existant, canaux email), Nom de la campagne, Objet, Message avec variables cliquables `{prenom} {nom} {entreprise} {email}`, et **Options d'envoi regroupées dans un menu déroulant** (plafond/jour, taille des lots, webhook n8n d'envoi, webhook Redis — pré-remplis avec les adresses `n8n.kroma-cloud.site` fournies, modifiables).

**Zone B — Lancement** : bouton principal **« Lancer la campagne »** (pleine largeur sur mobile) → **dialogue de confirmation** (destinataires, base × catégorie, plafond · lots, webhook) → création (`POST /api/cold`) puis démarrage (`POST /api/cold/<id>/start`, qui déclenche le premier lot vers le webhook). État de lancement affiché en continu (spinner → « Campagne lancée — premier lot de N email(s) parti au webhook n8n » ou message d'erreur exact du serveur). **Anti double-clic à deux niveaux** (garde `V._CL_BUSY` + boutons désactivés) ; **le formulaire est remis à zéro après un lancement réussi** : un rafraîchissement de la page ne peut pas recréer la même campagne ; côté serveur, les garde-fous existants restent (un seul lot à la fois, plafond du jour, file déjà traitée → message clair).

**Zone C — Suivi en temps réel** : campagne suivie (sélecteur ▾ si plusieurs campagnes), badge de statut, actions contextuelles (Démarrer / Reprendre / Pause) et **menu ⋯** (Modifier, Lot suivant, Journal des envois, Copier le webhook de fin n8n, Supprimer), **5 cartes** — En cours (Redis), Envoyés, En attente, Erreurs, Aujourd'hui / plafond — **barre de progression** (« x / y traités · z% »), date du dernier lot, bandeau d'erreur éventuel.

**Actualisation automatique** : `GET /api/cold/<id>/status` (compteurs SQL + lecture du webhook Redis par le serveur) toutes les **10 s quand la campagne est « en cours »**, 30 s sinon (brouillon/pause), et :
- **arrêt définitif quand la campagne passe « terminée »** (vérifié : 0 requête après clôture) ;
- mise en pause quand l'onglet est masqué (`document.hidden`), quand un dialogue est réellement ouvert ou qu'un menu déroulant est affiché (le rendu ne touche que la zone Suivi **en place** — la saisie de la préparation n'est jamais interrompue, plus aucun re-rendu complet de la page) ;
- arrêt quand on quitte la rubrique (relancé au retour) ;
- **compteur Redis indisponible** : la carte « En cours » retombe sur le compteur CRM et un message discret « Compteur Redis indisponible — … » s'affiche (les autres statistiques continuent de vivre).

Fonctionnalités conservées : création, modification, suppression (confirmation), démarrer/reprendre/pause, lot suivant, journal détaillé, copie du webhook de fin de campagne, plafond et lots, notification de fin (cloche + Alertes).

## 4. Bug critique découvert et corrigé (bloquait toute campagne réelle)

En testant le rappel du workflow n8n, `POST /api/hooks/cold/<token>` avec le format **exact du workflow fourni** (`{"campaign_id": 1, "sent": 8}`) échouait en **500 « column index out of range »** : l'UPDATE de confirmation n'avait qu'un seul paramètre SQL (`id`) alors que `sent_at` était aussi passé en paramètre. **Conséquence : chaque lot traité par n8n restait « en cours » pour toujours** — la campagne n'avançait jamais et ne se terminait jamais. Corrigé (`sent_at=?` rétabli) : le rappel renvoie 200, les emails passent « envoyés », la file se vide et la campagne se clôt automatiquement avec notification. Deuxième correction associée : **« Sans dossier » cible désormais réellement les contacts sans dossier** (avant, `folder_id=0` était ignoré et la campagne partait sur *tous* les contacts) — à la création comme dans le compteur de la préparation, qui partagent les mêmes filtres.

## 5. Vérifications (navigateur réel Chromium desktop 1280×900 + iPhone 14 390×844 ; CRM réel sur SQLite ; webhooks simulés par un serveur local reproduisant fidèlement les deux workflows n8n, y compris le rappel CRM après traitement du lot)

- **Lancement** : formulaire → compteur 8/9 destinataires selon filtres → confirmation → lot parti au webhook → payload contrôlé (`event:'batch'`, `campaign_id`, emails, objet/message rendus avec les variables). **5 clics consécutifs sur « Lancer » → 1 seule campagne créée, 1 seul lot envoyé.**
- **Suivi** : cartes et progression mises à jour en place (9 En cours (Redis) → 9 Envoyés · 100 %), cadence mesurée (2 appels / 18 s), **arrêt après « Terminée »** (0 appel en 25 s), pause pendant l'ouverture d'un menu (le menu ⋯ ne se referme plus pendant l'actualisation), message « Compteur Redis indisponible » avec un webhook HS, état de lancement et message d'erreur exact si le serveur/webhook échoue.
- **Actions** : pause (« En pause » + bouton Reprendre), journal (9 lignes), dialogue Modifier, suppression + re-sélection automatique de la campagne suivie, sélecteur multi-campagnes, notification « Cold emailing terminé » reçue dans le CRM.
- **Responsive** : zones empilées, bouton pleine largeur, cartes 2 par colonne sur mobile ; champs pleine largeur corrigés sur desktop (règles `.clform`, hors dialogues).
- **Suite API** : `npm test` → **48/48 réussis, 0 échec** (assertions de version MCP alignées sur 6.05.0).

## 6. Déploiement

Remplacer les fichiers par ceux de `crm-n8n-v6.05.zip`, redémarrer le serveur, puis rechargement forcé (Ctrl+F5 ; sur téléphone fermer/rouvrir l'onglet) : le service worker bascule sur `crm-v6.05` et purge les anciens caches. Dans n8n, **activer les deux workflows** pour que les URLs de production répondent (le webhook Redis renvoyait 404 « non activé » au moment de ce travail).
