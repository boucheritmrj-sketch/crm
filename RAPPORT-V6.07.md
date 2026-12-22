# RAPPORT CRM v6.07 — Cold Emailing : lancement instantané + base de données réparée + design guidé en 3 étapes

Date : 20/12/2026 · Base : v6.06 · Version serveur : 6.07.0 · Cache PWA : `crm-v6.07`

---

## 1. Les problèmes que vous avez signalés — et leurs causes réelles

**« C'est trop lent quand je lance la campagne »** — Le bouton « Lancer » demandait au serveur d'**attendre la réponse du webhook n8n** (jusqu'à 30 s). Or votre workflow n8n ne répond qu'après avoir envoyé tout le lot d'emails via SMTP : le bouton tournait des minutes. → Le lot part désormais **en arrière-plan** : le CRM répond en quelques millisecondes et le suivi live affiche la progression.

**« La base de données crashe »** — La création d'une campagne insérait les contacts **un par un** (une requête par contact, chacune avec une écriture disque). Avec SQLite (mode par défaut de l'application) cela figeait toute l'application pendant l'opération, et des campagnes volumineuses mettaient des minutes. → Quatre correctifs : insertion **groupée** (300 lignes par requête), mode **WAL** de SQLite (écritures ~100× plus rapides, lecteurs jamais bloqués), compteurs de la vue d'ensemble calculés en **2 requêtes groupées** (au lieu de 5 par campagne), et compteur Redis mis en **cache 15 s** (le suivi ne frappe plus n8n à chaque sondage).

**« Il a un bug »** — Si l'URL de rappel n8n→CRM n'est pas branchée (le nœud « CRM — lot traité » pointait encore sur le placeholder `VOTRE-CRM`), les lots restaient « en cours » pour toujours et la campagne se bloquait. → Un **balayage automatique toutes les 60 s** passe en « erreur » tout lot sans confirmation après 15 min, avec un message clair (« vérifiez le nœud CRM — lot traité »), et la campagne repart.

## 2. Mesures avant/après (2000 contacts)

| Opération | Avant | Après |
| --- | --- | --- |
| Création d'une campagne de 2 000 contacts | 141 ms ici, minutes sur un volume Docker lent (2 000 requêtes) | **8 ms** (7 requêtes groupées) |
| Clic sur « Lancer » | bloqué jusqu'à ce que n8n ait envoyé tout le lot (30 s à plusieurs minutes) | **4 ms** — lot en arrière-plan |
| Suivi live (toutes les 10 s) | 1 appel webhook Redis de 10 s max à chaque sondage | cache 15 s, timeout ramené à 4 s |
| Vue d'ensemble (page Cold Emailing) | 5 requêtes par campagne + Redis | 2 requêtes groupées + Redis en cache |

## 3. Le nouveau design (format guidé, très facile pour vos clients)

- **① Choisir les contacts** — grandes tuiles de dossiers avec icône (nom + nombre d'emails), tuile sélectionnée en indigo, compteur géant « 4 009 destinataires prêts ».
- **② Le message** — objet + message pré-rempli (modifiable), 4 puces variables.
- **③ Envoyer** — très grand bouton dégradé « Envoyer la campagne », état vert immédiat « Campagne lancée — premier lot de 50 contact(s) en cours d'envoi », réglages fins (plafond, lots, nom, webhooks) repliés sous « Réglages ».
- **Suivi** : cartes à icônes (✓ Envoyés, ⚡ En cours · Redis, 🕓 En attente, ⚠ Erreurs), barre de progression, actions en icônes (▶ démarrer, ⏸ pause, ⋯ menu). Le sondage s'arrête automatiquement dès que la campagne n'est plus « en cours » (moins de charge).

Les modèles de messages restent dans leur rubrique dédiée ; rien n'a changé de ce côté.

## 4. Tests

- Chaîne complète avec webhooks simulés : lancement perçu **~2,5 s** jusqu'au message vert, lot marqué « en cours » immédiatement, 50 envoyés visibles en direct ~10 s plus tard, passage du lot suivant automatique — puis badge « Terminée » sans recharger la page.
- `npm test` : **48/48 réussis** (versions alignées sur 6.07.0). Schéma PostgreSQL inchangé, contrats des webhooks n8n inchangés.

## 5. À faire dans votre n8n (rappel important)

1. Dans le workflow **cold-emailing**, remplacer le placeholder `https://VOTRE-CRM/api/hooks/cold/VOTRE-TOKEN` du nœud **« CRM — lot traité »** par l'adresse réelle de votre CRM (bouton « Copier le webhook de fin » dans le menu ⋯ du suivi) — sinon les lots passent en « erreur » après 15 min (balayage anti-blocage) et la campagne s'arrête.
2. **Activer le workflow Redis** (`cold-redis-status` — il répondait encore 404 au 20/12) pour le compteur « En cours · Redis » en direct.
3. Vérifier les credentials SMTP et Redis des deux workflows.

## 6. Déploiement

Remplacer les fichiers par ceux de `crm-n8n-v6.07.zip` et redémarrer le serveur. Au premier rechargement (Ctrl+F5 ; téléphone : fermer/rouvrir l'onglet), le service worker bascule sur `crm-v6.07` et purge les anciens caches. La base SQLite passe automatiquement en mode WAL à la première ouverture — aucune manipulation.
