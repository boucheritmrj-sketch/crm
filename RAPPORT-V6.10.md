# RAPPORT CRM v6.10 — Cold Emailing « workflow connecté à la base »

Date : 20/12/2026 · Base : v6.09 · Version serveur : 6.10.0

---

## 1. Ce qui change — exactement votre logique

Avant (mode « lots », qui reste disponible) : le CRM poussait des **listes de contacts** dans le webhook n8n, en petits groupes.

**Nouveau mode « workflow connecté à la base »** — le CRM ne transmet plus AUCUN contact dans le webhook :

1. Vous choisissez le **dossier** (la base), le contenu de l'email, les **pièces jointes** dans Cold Emailing, avec le mode « Workflow connecté à la base ».
2. Au lancement, le CRM envoie **une seule instruction** au workflow : quel dossier viser, quel objet, quel message, quelles pièces jointes (liens de téléchargement sécurisés), quel plafond du jour — plus les deux adresses de travail.
3. Le **workflow n8n tire lui-même les contacts** directement du CRM (`pull_url`), les uns après les autres ou par pages, en respectant le plafond (300/jour par défaut) : le CRM ne lui donne que les contacts encore à traiter.
4. Le workflow envoie chaque email (SMTP ou Gmail), puis son nœud **HTTP Request « Marquer Envoyé »** appelle le CRM (`mark_url`) : **la colonne Statut du contact passe à « Envoyé »** automatiquement — en mode connecté comme en mode lots.
5. Fin de campagne : `{campaign_id, event:"done"}` → la campagne passe « terminée » et vous recevez la notification dans le CRM.

Sécurités : un contact tiré n'est **jamais envoyé deux fois** (il passe « en cours » dès le tirage) ; si le workflow meurt en route, l'autopilote du CRM **remet les contacts non confirmés dans la file** (20 min sans retour) et **renvoie l'instruction automatiquement** — rien n'est perdu. Les erreurs d'envoi restent visibles dans le suivi.

## 2. Le workflow n8n est fourni prêt à importer

Dans **Cold Emailing → Réglages ⚙ → Mode d'envoi → « Workflow connecté à la base »** : un bouton **« Télécharger le workflow n8n (JSON prêt à importer) »** fournit le workflow complet (11 nœuds) :

`Instruction CRM (webhook, répond immédiatement)` → `Tirer les contacts` (HTTP Request sur l'adresse de tirage) → `Un item par contact` → `Pièce jointe ?` → `Télécharger la pièce jointe` → `Envoyer (avec PJ)` / `Envoyer (sans PJ)` → `Marquer « Envoyé » (Statut)` → `Synthèse` → `Terminer la campagne`.

Aucune clé n'est incrustée dans le JSON : les adresses de travail arrivent dans l'instruction à chaque lancement. Après import dans n8n : renseignez vos identifiants d'envoi et votre adresse d'expéditeur dans les deux nœuds « Envoyer », Activez le workflow, puis recopiez son adresse de production dans le champ « Webhook n8n — instruction de campagne » du CRM. Un **badge « Connecté à la base »** marque les campagnes de ce mode dans le suivi.

## 3. Vérifications

- **49/49 tests réussis**, dont un test de bout en bout du nouveau mode : création du dossier et de 3 contacts → démarrage (le webhook ne reçoit que l'instruction, `batch` absent) → tirage des 3 contacts avec `{prenom}`/`{entreprise}` rendus → marquage de 2 envois → **Statut = « Envoyé » sur les 2 contacts, inchangé pour le 3ᵉ** → event done → campagne « terminée » → workflow JSON valide (11 nœuds, nœud de marquage présent) → mode « lots » inchangé.
- Interface vérifiée au navigateur : sélecteur de mode, aide explicative avec bouton de téléchargement, libellés adaptés (« Webhook — instruction de campagne »), badge de campagne.

## 4. Déploiement

1. Remplacer les fichiers par ceux de `crm-n8n-v6.10.zip` et redémarrer (le serveur ajoute seul la colonne `mode` à sa base).
2. Recharger le CRM (Ctrl+F5) — première ouverture légèrement plus lente (nouvelle version), suivantes instantanées.
3. n8n : importer le workflow fourni (bouton dans Cold Emailing → Réglages), brancher vos identifiants d'envoi, activer. Votre workflow « lots » existant continue de fonctionner si vous gardez ce mode sur les anciennes campagnes.

## 5. v6.10.1 — Barre de recherche et champs d'origine hors Cold Emailing

Suite à votre retour : l'agrandissement des champs de la v6.09 avait été appliqué à **tout le CRM**. Désormais il ne concerne **que la page Cold Emailing** (conteneur `.clroot`) : ses champs (consigne IA, objet, message, plafond, lots, nom, webhooks) restent grands comme actuellement. **La barre de recherche en haut (« Rechercher — client, contrat, facture »), la recherche et tous les autres champs de saisie des autres pages (Contacts, documents, dialogues…) retrouvent leur taille d'origine.** Vérifié au navigateur : recherche globale 32 px sur toutes les pages, champ objet Cold Emailing 46 px. Tests : 49/49 réussis.
