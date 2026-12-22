# CRM v6.16 — correctifs de sécurité

## 1. Protection SSRF des webhooks Cold Emailing
- `POST /api/cold/settings` et `POST /api/cold/test-webhook` refusent une `webhook_url` ou une `stats_url` qui vise une adresse interne : localhost, réseaux privés 10/8, 172.16/12 et 192.168/16, 169.254/16 (métadonnées cloud), IPv6 locales, ou un protocole autre que http/https. Chaque refus est journalisé.
- Le module Cold Emailing reçoit un dispatcher réseau qui refait ce contrôle au moment de la connexion. Il couvre aussi les redirections, un DNS qui change de réponse et les URL déjà enregistrées avant la mise à jour. Ce point suppose que `src/cold.mjs` passe bien `DISPATCH` à ses `fetch`.
- Hôtes de confiance toujours autorisés : celui de n8n (`N8N_URL`, ou le webhook configuré) et ceux de la nouvelle variable `OUTBOUND_ALLOW_HOSTS` (séparés par des virgules).

## 2. Sessions révocables
- Chaque jeton porte un identifiant unique et sa date d'émission.
- `POST /api/auth/logout` révoque le jeton côté serveur. Avec le corps `{"all": true}`, il ferme toutes les sessions de l'utilisateur.
- Changer le mot de passe d'un utilisateur ferme toutes ses sessions. Si c'est son propre compte, la session en cours est conservée.
- Les révocations sont enregistrées dans la table `auth_revoked`, créée automatiquement, et purgées toutes les 6 heures.

## 3. Cookie de session `Secure`
- L'attribut `Secure` est ajouté dès que le CRM est servi en HTTPS, directement ou derrière le proxy Coolify (`X-Forwarded-Proto`, ou `PUBLIC_URL` en https).
- La variable `COOKIE_SECURE` vaut `auto` par défaut. `1` force l'attribut, `0` le désactive (accès en http:// sur un réseau local).

## 4. Clé API refusée dans l'URL et comparaisons en temps constant
- `?key=` et `?token=` ne sont plus acceptés, ni sur l'API ni sur `/mcp`. Il faut utiliser `Authorization: Bearer CLE` (ou `x-api-key` sur `/mcp`).
- `ALLOW_KEY_IN_URL=1` réactive temporairement l'ancien comportement pour une intégration qui ne sait pas envoyer d'en-tête.
- L'adresse MCP affichée dans Paramètres ne contient plus la clé.
- Le contrôle CSRF n'est plus sauté par la simple présence d'un en-tête `Authorization`. Il faut une clé valable.
- La clé API, les signatures de session et les jetons de webhook sont comparés en temps constant (`crypto.timingSafeEqual`).

## À vérifier après déploiement
- Les clients MCP configurés avec `…/mcp?token=…` doivent passer à l'en-tête `Authorization: Bearer`.
- Si votre webhook n8n Cold Emailing pointe vers un hôte interne qui n'est pas celui de `N8N_URL`, ajoutez cet hôte à `OUTBOUND_ALLOW_HOSTS`.
- Après la mise à jour, les sessions ouvertes restent valables. Elles seront fermées à la prochaine déconnexion ou au prochain changement de mot de passe.

## Tests
- Suite complète (`npm test`, SQLite) : 52 tests, 50 réussis, 0 échec. Les 2 tests ignorés exigent PostgreSQL.
- Tests mis à jour : version 6.16.0, `/mcp` appelé avec l'en-tête `Authorization`, et `OUTBOUND_ALLOW_HOSTS=127.0.0.1` pour les webhooks simulés en local.
- Nouveau test « v6.16 — sécurité » : clé refusée dans l'URL, cookie `Secure`, révocation à la déconnexion et au changement de mot de passe, 5 URL internes refusées.
- PostgreSQL 16 réel : la révocation est enregistrée dans `auth_revoked` et survit à un redémarrage. Les 2 tests `pg.integration` échouent aussi sur la v6.12 d'origine en mode `POSTGRES_TEST_URL`. C'est un problème du script de test, sans lien avec ces correctifs.
