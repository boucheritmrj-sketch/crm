# RAPPORT CRM v6.11 — Cold Emailing : bug d'ouverture corrigé + « Envoyer » et « Le suivi » redessinés

Date : 21/12/2026 · Base : v6.10.1 · Version serveur : 6.11.0

---

## 1. Le bug d'ouverture : trouvé et corrigé

**Symptôme** : la rubrique Cold Emailing « bugge un moment » avant de s'ouvrir, comme si l'écran était figé.

**Cause trouvée (deux problèmes qui s'additionnaient)** :

1. **Côté navigateur** : la page attendait la réponse complète du serveur avant d'afficher quoi que ce soit. Pendant tout l'aller-retour réseau, l'écran restait vide et figé.
2. **Côté serveur** : pour préparer sa réponse, le serveur interrogeait votre **webhook Redis chez n8n** (le compteur « emails en cours ») et **attendait sa réponse** — jusqu'à 4 secondes. Comme le résultat n'était gardé que 15 secondes en cache, ce blocage se reproduisait à quasiment chaque ouverture de la rubrique. Si n8n était lent ou injoignable, c'était encore plus long : d'où le « bug » puis l'ouverture en retard.

**Correctif v6.11** :

- **La rubrique s'affiche instantanément.** Dès le clic, la page se peint avec le dernier état connu (ou un léger squelette de chargement : « Chargement de vos bases de contacts… », « Chargement du suivi… »). Les données fraîches arrivent juste derrière et complètent l'affichage — vous ne voyez plus jamais la page gelée.
- **Le serveur n'attend plus jamais n8n.** La valeur Redis en cache est rendue immédiatement ; si elle a plus de 15 s, elle est quand même renvoyée tout de suite et le rafraîchissement part **en arrière-plan**. La lecture du webhook Redis ne bloque qu'une seule fois dans la vie du serveur (première lecture, plafond 4 s), jamais après.

**Mesuré en conditions réelles** (serveur démarré, campagne active, webhook Redis volontairement lent qui met 12 s à répondre) :

| Appel | Avant | Après |
| --- | --- | --- |
| 1ʳᵉ ouverture après démarrage du serveur | jusqu'à 4 s de blocage | 4 s la toute première fois, **la page s'affiche quand même instantanément** |
| Ouvertures suivantes | 2 à 4 s à chaque fois (cache de 15 s) | **1 à 4 ms** (mesuré : 4 ms, 1 ms, 2 ms) |

## 2. « Envoyer » redessiné — le contrôle avant envoi

Vos étapes **« Choisir les contacts »** et **« Le message »** n'ont **pas changé** (comme demandé). C'est l'étape **« Envoyer »** qui a été refaite :

- **Un contrôle « prêt à envoyer » en 5 lignes**, visibles en permanence : destinataires (avec le nom de la base choisie), objet, message, pièces jointes + signature, connexion n8n. Chaque ligne est **verte** si c'est prêt, **orange** si quelque chose manque.
- Chaque ligne orange a un bouton **« Corriger »** qui vous conduit directement au bon champ (par exemple : objet vide → le curseur se place dans le champ Objet ; webhook non renseigné → les Réglages s'ouvrent). Plus besoin de deviner pourquoi l'envoi refuse.
- Les lignes se mettent à jour **en direct** pendant que vous tapez : le récapitulatif est toujours exact au moment de cliquer sur « Envoyer la campagne ».
- **Les Réglages avancés sont rangés en 2 blocs clairs** au lieu d'un mélange de champs :
  - **Rythme d'envoi** (plafond/jour avec son explication anti-spam, taille des lots, nom de campagne) ;
  - **Connexion n8n** (mode d'envoi, webhook d'envoi, webhook Redis marqué « optionnel », bouton Tester le webhook).
- Le gros bouton violet **« Envoyer la campagne »** est conservé, avec la même confirmation récapitulative qu'avant.

## 3. « Le suivi » redessiné — plus lisible et plus direct

- **Choisir la campagne suivie = un clic sur une pastille.** Le menu déroulant est remplacé par des **pastilles de campagne** avec un point de statut coloré (vert = en cours, orange = en pause, gris = brouillon). Elles défilent horizontalement quand il y a beaucoup de campagnes, et fonctionnent très bien sur téléphone.
- **Les actions principales sont désormais visibles** : **Démarrer** (ou **Pause**), **Lot suivant** et **Journal** sont des boutons à l'écran — avant, « Lot suivant » et « Journal » étaient cachés dans le menu ⋯. Le menu ⋯ garde les actions rares : Modifier, Copier le webhook de fin, Supprimer.
- **La progression d'abord, en grand** : le pourcentage en gros (ex. « 100 % — 6 sur 6 contacts traités »), une barre de progression plus haute, et la ligne « Aujourd'hui : 0 / 300 emails » avec le compteur Redis « en direct » quand il est relié.
- **Les 4 compteurs** (Envoyés, En cours, En attente, Erreurs) restent sous la progression, dans le même style que le reste du CRM.
- **Plus de clignotement** : l'actualisation automatique ne re-dessine plus toute la carte — elle ne remplace que les chiffres qui changent. Les menus ouverts ne se referment plus tout seuls pendant le suivi.
- État de chargement propre : « Chargement du suivi… » au lieu d'une carte vide pendant le premier chargement.

## 4. Ce qui ne change pas

- Le **contrat des webhooks n8n est inchangé** : même format d'envoi, même webhook de fin, même compteur Redis — vos workflows actifs continuent de fonctionner sans modification.
- Choisir les contacts, Le message, assistant IA, pièces jointes, signature, mode « workflow connecté à la base », journal, modification de campagne : tout fonctionne comme avant.
- Version du cache PWA passée à `crm-v6.11` : les téléphones reprendront automatiquement la nouvelle version au rechargement.

## 5. Vérifications

- **49/49 tests réussis** (`npm test`), dont les tests de bout en bout du module Cold Emailing (mode lots + mode connecté).
- **Test réel du correctif de lenteur** : serveur démarré avec un webhook Redis qui met 12 s à répondre → la vue d'ensemble répond en 4 ms / 1 ms / 2 ms après la première lecture. Voir le tableau du §1.
- **Interface vérifiée au navigateur** (bureau 1280 px + mobile 390 px) : contrôle avant envoi avec lignes verte/orange et bouton « Corriger » qui met le focus au bon champ, pastilles de campagne cliquables (bascule Campagne Décembre ↔ Campagne Formation IA), boutons Démarrer/Pause/Lot suivant/Journal, progression 0 → 100 %, aucun débordement horizontal, aucune erreur console.
- Syntaxe vérifiée : `node --check` sur server.mjs, sw.js et les 5 blocs de script du front.
