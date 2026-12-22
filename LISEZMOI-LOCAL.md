# Héberger le CRM sur votre PC (Windows)

Le CRM tourne dans Docker Desktop, avec sa propre base PostgreSQL. Vos données restent sur votre PC.

## 1. Installation, une seule fois

1. Installez **Docker Desktop** : https://www.docker.com/products/docker-desktop/ puis redémarrez le PC si on vous le demande.
2. Ouvrez Docker Desktop et attendez qu'il indique *Engine running*.
3. Téléchargez le projet depuis GitHub : bouton vert **Code**, puis **Download ZIP**. Décompressez-le, par exemple dans `C:\CRM`.

## 2. Lancer le CRM

Double-cliquez sur **`demarrer.bat`**.

- Au premier lancement, le script crée un fichier `.env` avec des mots de passe aléatoires, puis construit l'application (quelques minutes).
- Ensuite, il ouvre http://localhost:3000 et affiche l'identifiant et le mot de passe administrateur.
- Le CRM redémarre tout seul avec Docker Desktop. Les lancements suivants prennent quelques secondes.

À la première connexion, un assistant vous propose de choisir un nouveau mot de passe administrateur. Une fois changé, c'est **ce nouveau mot de passe** qui compte. Celui du fichier `.env` ne sert plus.

## 3. Au quotidien

| Fichier | Rôle |
|---|---|
| `demarrer.bat` | Lance le CRM et ouvre le navigateur |
| `arreter.bat` | Arrête le CRM (les données sont conservées) |
| `sauvegarder.bat` | Exporte la base dans `sauvegardes\crm-AAAA-MM-JJ_HH-MM.sql` |

Le CRM fait aussi ses propres sauvegardes automatiques (Paramètres, puis Sauvegarde).

## 4. Réglages (fichier `.env`)

Ouvrez `.env` avec le Bloc-notes, modifiez la valeur, puis relancez `demarrer.bat`.

- **Port** : `CRM_PORT=3000`.
- **Accès depuis les autres PC du réseau** : dans `docker-compose.yml`, remplacez `"127.0.0.1:${CRM_PORT:-3000}:3000"` par `"${CRM_PORT:-3000}:3000"`. Ensuite, ouvrez `http://ADRESSE-IP-DU-PC:3000` depuis les autres postes.
- **n8n installé sur ce même PC** : `N8N_URL=http://host.docker.internal:5678` et `OUTBOUND_ALLOW_HOSTS=host.docker.internal`.
- **Email (SMTP)** : `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`.
- **Clé API** (n8n, agents IA, MCP) : `API_KEY`, à envoyer dans l'en-tête `Authorization: Bearer`.

⚠️ Ne partagez jamais le fichier `.env` : il contient vos mots de passe.

## 5. Mettre à jour

1. Téléchargez la nouvelle version.
2. Remplacez tous les fichiers **sauf `.env`**.
3. Relancez `demarrer.bat`.

Vos données sont dans les volumes Docker `crm_crm_pg` et `crm_crm_data`. Elles ne sont pas touchées.

## 6. En cas de problème

- **« Docker n'est pas lancé »** : ouvrez Docker Desktop et attendez *Engine running*.
- **Voir les journaux** : ouvrez un terminal dans le dossier et tapez `docker compose logs crm`.
- **Tout effacer et repartir de zéro** (⚠️ supprime toutes les données) : `docker compose down -v`, puis supprimez `.env`.
