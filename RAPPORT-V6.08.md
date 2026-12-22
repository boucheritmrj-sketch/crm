# RAPPORT CRM v6.08 — Cold Emailing : IA rédaction, pièces jointes, signature email, éditeur « comme Nouvel email », diagnostic webhook

Date : 20/12/2026 · Base : v6.07 · Version serveur : 6.08.0 · Cache PWA : `crm-v6.08`

---

## 1. Ce qui a été ajouté à l'étape « ② Le message »

L'étape message reprend **exactement les mêmes dispositifs que « Nouvel email »** de la boîte Email, arrangés dans le guide en 3 étapes :

- **Assistant IA** — un champ « Consigne pour l'IA » + bouton **« ✨ Générer avec l'IA »**. Le modèle rédige objet + message en imposant les variables `{prenom}` `{nom}` `{entreprise}` `{email}` (commence par « Bonjour {prenom}, », 60 à 120 mots, sans signature — elle est ajoutée à part). Fonctionne avec votre clé OpenRouter (Paramètres → Assistant IA) ou, sans clé, avec le générateur intégré. Testé : le texte généré contient bien les variables.
- **Pièces jointes** — deux boutons comme dans l'email : **« Ajouter des fichiers »** (téléverse vers l'onglet Documents) et **« Choisir dans les documents du CRM »** (sélecteur avec recherche). Puces de pièces jointes retirables, **max 10 fichiers / 20 Mo au total** (vérifié côté client ET serveur). Modifiables aussi sur une campagne existante (bouton Modifier).
- **Signature** — case **« Ajouter ma signature en fin de message »** (cochée par défaut) avec aperçu : c'est **la même signature que la boîte Email** (Réglages → Email → Signature), jointe automatiquement à chaque envoi.
- Le sujet et le message sont plus grands (zone de message 150 px minimum), les puces de variables restent sous le message.

La confirmation avant envoi affiche désormais : destinataires, lot/plafond, **pièces jointes et signature**.

## 2. Ce qui part réellement au webhook n8n (contrat enrichi, compatible)

Chaque email du lot contient en plus, sans rien casser pour votre workflow actuel :

| Champ | Contenu |
| --- | --- |
| `message` | texte du message **+ signature en texte** (comme avant si vous ne touchez à rien) |
| `message_html` | **nouveau** : message en HTML (paragraphes) + signature HTML complète |
| `attachments` | **nouveau** : `[{ "name": "catalogue.pdf", "mime": "application/pdf", "size": 20480, "url": "https://VOTRE-CRM/api/hooks/cold-file/TOKEN/8" }]` — URLs publiques tokenisées que n8n télécharge et joint à l'email (une entrée marqueur `{skip:1}` quand il n'y a aucune PJ) |

Le workflow **n8n-cold-emailing.json v6.08 livré dans le zip** est mis à jour : email envoyé **en HTML** (`message_html` sinon `message`), nœuds « Éclater les PJ → Télécharger une PJ → Joindre PJ et contacts » ajoutés, et le nœud d'envoi attache les fichiers téléchargés. **Réimportez-le dans n8n** (ou gardez l'ancien : il continue de fonctionner, sans HTML ni PJ).

Vérifié de bout en bout avec un capteur : signature présente en texte et en HTML, pièce jointe téléchargée via son URL tokenisée (HTTP 200).

## 3. « L'envoi du webhook ne marche pas » — le diagnostic intégré

Nouveau bouton **« Tester le webhook »** (Réglages à la création + fenêtre Modifier d'une campagne). Il envoie un lot de test technique à votre webhook et affiche le verdict avec la cause probable :

- **404** → « le workflow n8n n'est pas ACTIVÉ en production — bouton Active dans n8n, ou l'adresse ne correspond pas au nœud Webhook »
- **401/403** → « le nœud Webhook exige une authentification — mettez None »
- **5xx** → « le workflow a planté — ouvrez les Exécutions dans n8n »
- **Délai dépassé** → « n8n injoignable (serveur éteint, mauvaise adresse, pare-feu) »
- **200 OK** → « vérifiez dans n8n qu'une exécution est arrivée et que le nœud CRM — lot traité pointe sur l'URL de rappel du CRM »

Testé : OK sur le webhook simulé, et le message 404 s'affiche correctement sur une adresse inexistante. Les erreurs de lots réels sont désormais aussi explicites dans le suivi (ex. « workflow n8n non activé en production (404) »).

**Sur votre instance, le test pointe très probablement la cause** : au 20/12, votre workflow Redis répondait encore 404 (non activé) et le rappel « CRM — lot traité » pointait sur le placeholder `VOTRE-CRM`. Checklist n8n : 1) **Active** sur les deux workflows, 2) credentials SMTP, 3) URL de rappel réelle (bouton « Copier le webhook de fin » dans le menu ⋯ du suivi).

## 4. Tests

- `npm test` : **48/48 réussis** (version 6.08.0 alignée).
- Chaîne complète avec webhooks simulés : IA (variables imposées), PJ jointe au payload + téléchargement tokenisé OK, signature texte + HTML OK, lancement instantané, suivi live, 50 envoyés → lot suivant automatique.
- Migration base automatique : colonnes `attachments` + `signature` ajoutées à `cold_campaigns` (SQLite et PostgreSQL).

## 5. Déploiement

1. Remplacer les fichiers par ceux de `crm-n8n-v6.08.zip` et redémarrer.
2. Recharger l'application (Ctrl+F5 ; téléphone : fermer/rouvrir l'onglet) — le service worker bascule sur `crm-v6.08`.
3. Dans n8n : réimporter `n8n-cold-emailing.json` v6.08 (pour HTML + pièces jointes), renseigner `fromEmail` + identifiants SMTP, brancher l'URL de rappel du CRM, **activer** le workflow — puis utiliser « Tester le webhook » dans le CRM pour valider.
