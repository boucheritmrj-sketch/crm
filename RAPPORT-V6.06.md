# RAPPORT CRM v6.06 — Cold Emailing ultra-simple : icônes, dossiers cliquables, quasi zéro texte

Date : 20/12/2026 · Base : v6.05 · Version serveur : 6.06.0 · Cache PWA : `crm-v6.06`

---

## 1. Ce qui change par rapport à la v6.05 (retour client : « trop compliqué, plus beau, moins d'écriture, que des boutons, choisir le dossier »)

- **Sélection du dossier par tuiles cliquables** (icône dossier + nom + nombre d'emails) : « Tous les contacts », chaque dossier existant, « Sans dossier ». Tuile sélectionnée = bordure indigo. Plus aucun menu déroulant de filtre.
- **Le sélecteur de Modèle disparaît de Cold Emailing** : les modèles de messages se créent et se gèrent uniquement dans la rubrique **Modèles de messages** (comme demandé). Cold Emailing garde un objet + un message pré-rempli (modifiable) avec les 4 variables cliquables.
- **La catégorie (statut), le nom de campagne et les réglages quittent l'écran principal** : plafond/jour, taille des lots, nom (auto « Campagne du 20/12/2026 » si vide) et les deux webhooks sont regroupés sous **⚙ Options** (une seule ligne fermée au repos). Les webhooks y sont pré-remplis avec vos URLs `n8n.kroma-cloud.site`.
- **Gros bouton dégradé « Lancer la campagne »** (pleine largeur mobile), état de lancement en vert/rouge avec icône et spinner, **confirmation compacte** (« Lancer la campagne ? · 📁 Sans dossier · 👥 9 · ⚡ 50 · 300/jour »).
- **Suivi en cartes à icônes** : ✓ Envoyés (vert), ⚡ En cours · Redis (indigo), 🕓 En attente (ambre), ⚠ Erreurs (rouge), barre de progression dégradée, « x/y · p% » et « n/plafond aujourd'hui ». Actions = icônes : ▶ démarrer/reprendre, ⏸ pause, ⋯ menu (Modifier, Lot suivant, Journal, Copier le webhook de fin, Supprimer).
- Textes réduits à l'essentiel : deux intitulés de section (DESTINATAIRES, MESSAGE) + badges. Aucun paragraphe explicatif dans la page (l'aide « ? » reste disponible).

## 2. Corrections techniques de cette version

- **Badge périmé corrigé** : le statut affiché (badge, boutons d'action, libellé du sélecteur) suit désormais le statut frais renvoyé par le suivi (`/api/cold/<id>/status`) au lieu de l'instantané de l'overview — la transition « En cours → Terminée » s'affiche maintenant en direct (testé : badge passant à « Terminée · 9 Envoyés · 100 % » sans recharger, puis l'actualisation s'arrête).
- Aucune modification du schéma PostgreSQL ni des workflows n8n ; les contrats des webhooks (payload d'envoi, réponse Redis, rappel `/api/hooks/cold/<token>`) restent ceux de la v6.05 (correctif critique du rappel déjà intégré).

## 3. Tests (navigateur réel desktop 1280×900 + iPhone 14 390×844, webhooks simulés localement fidèlement aux workflows)

- Tuiles : sélection « Tous les contacts » → « Sans dossier », compteur « 👥 9 destinataires » actualisé à chaque clic.
- Lancement : 5 clics consécutifs → **1 seule campagne, 1 seul lot** ; formulaire remis à zéro après lancement (aucun doublon possible au rafraîchissement) ; état « Campagne lancée — premier lot de 9 email(s) parti au webhook n8n ».
- Suivi live : 9 En cours (Redis) → 9 Envoyés · 100 % → badge « Terminée » → actualisation stoppée (0 requête ensuite) ; pause de l'actualisation quand un dialogue/menu est ouvert ou l'onglet masqué.
- Erreurs : webhook Redis injoignable → carte « En cours » retombe sur le compteur CRM + message « Compteur Redis indisponible » ; webhook d'envoi injoignable → alerte rouge `last_error` dans la zone Suivi.
- `npm test` : **48/48 réussis** (assertions de version alignées sur 6.06.0).

## 4. Points d'attention n8n (état réel vérifié le 20/12/2026)

- **`POST …/webhook/cold-emailing` : actif** (répond 200). Un lot de test de 9 contacts fictifs (`client1@test.dz`, données de démonstration du CRM) a transité par ce webhook lors du test de disponibilité ; il n'a pas pu être confirmé car le nœud final « CRM — lot traité » du workflow pointe encore sur le placeholder `https://VOTRE-CRM/api/hooks/cold/VOTRE-TOKEN`.
- **À faire dans n8n** : 1) remplacer ce placeholder par l'adresse réelle du CRM (`https://<votre-crm>/api/hooks/cold/<token>` — bouton « Copier le webhook de fin » dans le menu ⋯ du suivi) ; 2) **activer le workflow Redis** (`GET …/webhook/cold-redis-status` répond encore 404 « non activé ») ; 3) vérifier les credentials SMTP du nœud « Envoyer l'email » et Redis sur les deux workflows.
- Tant que le rappel n8n→CRM n'est pas branché, les lots restent « en cours » dans le CRM (comportement attendu : le CRM attend la confirmation du workflow).

## 5. Déploiement

Remplacer les fichiers par ceux de `crm-n8n-v6.06.zip`, redémarrer le serveur, puis rechargement forcé (Ctrl+F5 ; sur téléphone fermer/rouvrir l'onglet) : le service worker bascule sur `crm-v6.06` et purge les anciens caches.
