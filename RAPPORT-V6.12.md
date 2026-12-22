# CRM v6.12 — ce qui a été fait

Dossier modifié : `crm/crm-app/crm-v5.37/` (version passée à **6.12.0**).

## 1. Cold Emailing refait (bug de lenteur + nouveau design)

**Pourquoi le CRM ralentissait :**
- la page appelait le webhook Redis de n8n (HTTP) à chaque affichage ;
- elle relançait des requêtes lourdes toutes les 60 s ;
- les requêtes `date(sent_at)` ne pouvaient pas utiliser d'index ;
- des envois restaient bloqués « en cours » et étaient retraités en boucle ;
- toute la page se redessinait à chaque rafraîchissement.

**Ce qui le remplace :**
- Redis est lu directement (lecture limitée à 0,8 s).
- Un index `cold_sends(status, sent_at)` accélère les requêtes.
- Le suivi en direct est léger : `/api/cold/live`, toutes les 5 s, seulement quand une campagne tourne et que la page est visible.

**Nouvelle page (version simple) :**
- 3 menus déroulants : **Dossier**, **Modèle** (de la rubrique Modèles, ou « + Nouveau modèle » avec l'IA), **Pièce jointe**.
- Le nombre de destinataires s'affiche, avec « Voir l'email » replié pour l'aperçu.
- Un seul bouton : **Envoyer**.
- Les campagnes s'affichent en lignes : nom, barre de progression, « envoyés / total », statut. Les actions (pause, reprise, renvoyer les erreurs, détail, supprimer) sont dans un menu « ⋯ ».
- Les **Réglages** sont dans le menu « ⋯ » en haut : webhook, maximum par jour, et le reste replié sous « Avancé ».
- La signature est toujours ajoutée. Un modèle n'est jamais renvoyé à quelqu'un qui l'a déjà reçu.
- Correction générale : les « il y a … » affichaient 1 h de trop en Algérie (dates UTC lues en heure locale).

**Pas de doublon, pas de faute :**
- Les doublons d'adresse sont écartés, même avec une casse ou des espaces différents.
- Les adresses invalides et les désinscrits sont écartés.
- Un contact déjà dans une campagne active n'est pas ajouté à une autre.
- Un modèle qui contient une variable inconnue (ex. `{echeance}`) est **refusé** : elle serait restée telle quelle dans l'email.
- Côté n8n, un envoi ne peut être réservé qu'**une** fois et marqué « envoyé » qu'**une** fois.
- Un envoi jamais confirmé passe en « erreur ». Il n'est jamais renvoyé automatiquement.

**Désinscription :** chaque email contient un lien « Se désinscrire » (page `/d/…`). Le contact est alors marqué `optout_email` et exclu de toutes les campagnes suivantes.

## 2. Le workflow n8n (`n8n-cold-emailing.json`, aussi téléchargeable depuis Réglages)

Ce que le CRM envoie au webhook :
- le **nom du dossier** ;
- le **modèle** (objet et message) ;
- les **identifiants des envois et des contacts** ;
- la signature, les pièces jointes (liens), le lien de désinscription et l'adresse de rappel.

**Aucune adresse email ne passe dans le webhook.**

Ce que fait le workflow :
1. **PostgreSQL** (base du CRM) réserve les envois et lit le prénom, le nom, l'entreprise et l'email.
2. Il prépare chaque email (même rendu que l'aperçu du CRM).
3. Il télécharge les pièces jointes une seule fois, puis les joint à chaque email.
4. Il envoie **un email à la fois** en SMTP, avec une pause anti-spam.
5. **PostgreSQL** écrit `envoyé` dans l'envoi et **« Envoyé » dans la colonne Statut du contact**. En cas d'échec, il écrit `erreur` avec la raison.
6. **Redis** tient les compteurs : `crm:cold:<id>:en_cours`, `crm:cold:<id>:envoyes`, `crm:cold:envoyes:<jour>` et `crm:cold:<id>:etat` (fin du lot).
7. À la fin du lot, il prévient le CRM, qui envoie le lot suivant en respectant le plafond quotidien.

**À faire dans n8n après l'import :**
- choisir les identifiants **Postgres** (la même base que `POSTGRES_URL`), **Redis** et **SMTP** ;
- cliquer **Active** ;
- coller l'URL *Production* du nœud « Campagne CRM » dans CRM → Cold Emailing → Réglages.

Le fichier obsolète `n8n-cold-redis.json` a été supprimé.

## 3. IA
- Le générateur de secours « z-ai » a été **supprimé** : il ne fonctionnait pas hors de son environnement d'origine.
- L'IA passe maintenant **uniquement par OpenRouter**. Sans clé, le message d'erreur est clair.
- Dans **Modèles**, un champ « Rédiger avec l'IA » génère l'objet et le message, avec les variables.
- Les prompts ne parlent plus d'« assurance ».

## 4. Problème n°4 — droits d'accès
- Les tables Cold Emailing, les règles WhatsApp, les dossiers de documents et l'IA n'étaient protégés par **aucun** droit. Ils le sont maintenant.
- La clé et l'adresse OpenRouter ne sont modifiables que par l'admin ou un compte ayant l'accès Paramètres.

## 5. Problème n°5 — envois de masse limités à 50
`n8n-envois-masse.json` charge maintenant **tous** les contacts du dossier, jusqu'à 5 000. Il ignore aussi les doublons et les désinscrits. La clé API passe dans l'en-tête `Authorization`, et non plus dans l'adresse.

## 6. Données dans PostgreSQL
Les **fichiers** des Documents (pièces jointes, notes vocales…) étaient **uniquement sur le disque** du conteneur. Sans volume, ils étaient perdus à chaque redéploiement.
- Ils sont maintenant **aussi enregistrés dans PostgreSQL** (table `doc_blobs`).
- Les fichiers existants sont recopiés automatiquement en base au démarrage.

Les sauvegardes automatiques restent sur le disque : gardez le workflow de sauvegarde vers Drive, ou un volume `/data`.

## 7. Autres bugs importants corrigés
- **Clé API maîtresse** : elle n'apparaît plus dans le lien de téléchargement des sauvegardes (remplacée par un lien à jeton).
- **Pièces jointes de campagne** : le lien public ne donne accès qu'aux documents **joints à une campagne**.
- **Mot de passe admin généré** : il n'est plus stocké en clair. Seule son empreinte est gardée, et l'ancienne valeur est effacée.
- **Taille des requêtes** : elles sont limitées à 10 Mo (`JSON_MAX_MB`), avec une erreur 413 au-delà, au lieu de saturer la mémoire.
- **Filtre anti-XSS renforcé** : il bloque `<img/src=x/onerror=…>`, `java&#x09;script:`, svg, style…
- **Limite de tentatives de connexion** : l'adresse IP retenue est maintenant celle ajoutée par le proxy Coolify, qui ne peut pas être falsifiée.
- **En-têtes des emails** : retours à la ligne interdits dans l'objet et les destinataires (empêche l'ajout d'un `Bcc:` caché).
- **Journal système** : plusieurs écritures échouaient en silence (IA, notifications push). C'est corrigé.
- **Notifications push** : un utilisateur ne voit plus la notification d'un autre.
- **Reconnaissance par téléphone** : un contact est retrouvé par son téléphone OU son WhatsApp.
- **`/health`** vérifie maintenant la base de données (réponse 503 si elle ne répond pas) : Coolify peut ainsi redémarrer le conteneur.
- **Liens transmis à n8n** : ils sont en `https://` derrière Coolify.
- **`.dockerignore`** a été recréé (il n'avait pas été copié) et le Dockerfile inclut le nouveau workflow.

**Au premier démarrage**, les campagnes « en cours » de l'ancienne version sont mises **en pause**, une seule fois, et l'ancien webhook est repris dans les Réglages. Rien ne repart tout seul.

## 8. À régler dans Coolify (variables d'environnement)
| Variable | Valeur conseillée |
|---|---|
| `PUBLIC_URL` | `https://votre-crm.domaine` (adresse publique exacte, utilisée dans les liens donnés à n8n) |
| `TZ` | `Africa/Algiers` (le plafond « par jour » se calcule à minuit heure locale) |
| `OPENROUTER_KEY` | votre clé (ou à saisir dans Paramètres → Assistant IA) |
| `REDIS_URL` | facultatif : le même Redis que n8n, pour voir le compteur « en cours dans n8n » |

## 9. Vérifications faites
- Syntaxe validée : serveur, modules, les 5 blocs de script de `index.html`, et le code des nœuds n8n.
- Tests automatiques : **46/48 réussis**. Les 2 échecs viennent de Windows : le test ne trouve pas le programme à lancer (`spawn ENOENT`). Ce n'est pas un bug du CRM.
- **Test de bout en bout sur un vrai PostgreSQL** : réussi. Il a vérifié :
  - les migrations ;
  - les documents stockés en base, y compris quand le fichier est supprimé du disque ;
  - les 3 requêtes SQL du workflow, exécutées comme n8n le fait ;
  - le statut « Envoyé » écrit dans la fiche du contact ;
  - l'absence de double réservation ;
  - l'enchaînement des lots et la fin de campagne ;
  - la relance des erreurs et la désinscription.
- **Non testé ici :** l'import réel dans votre n8n et l'envoi SMTP réel. Faites un premier essai sur un petit dossier de 2 ou 3 adresses à vous.

## Cold Emailing — 2 webhooks, workflow calqué sur le workflow Google Sheets + Brevo

- **Clic « Envoyer » instantané** : le CRM répond tout de suite, le webhook part en arrière-plan (avant : jusqu'à 4 s d'attente). Correction : le bouton ne reste plus bloqué sur « Envoi… » après une erreur.
- **Webhook 1** (CRM → n8n) : `dossier`, `ids`, `contacts`, `message` (modèle, objet, texte), `pieces_jointes`. n8n met ces ids en file dans la base du CRM.
- **Workflow n8n** (`n8n-cold-emailing.json`) — même structure que le workflow du client, la feuille Google remplacée par le CRM : Schedule Trigger (`*/15 8-15 * * 0-4`) → Redis lock → Quota (8h30–15h45) → Redis poser lock → Get rows (CRM) → Préparer les emails → Loop Over Items → Send Email (Brevo) → Envoi réussi ? → Marquer envoyé / Marquer erreur (Statut « Envoyé » dans le CRM) → Redis +1 → Wait 15 secondes → … → Redis liberer lock.
- Le nombre d'emails par passage (12) et le maximum par jour (300) se règlent dans le CRM ; « Get rows (CRM) » les applique et ne prend jamais deux fois le même contact.
- **Webhook 2** (CRM → n8n, toutes les 15 min + « Actualiser ») : n8n renvoie le compteur Redis du jour.
