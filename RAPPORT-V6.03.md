# RAPPORT CRM v6.03 — Fiche contact : redesign Clean Minimal

Date : 20/12/2026 · Base : `crm-v5.37/` · Version serveur : 6.03.0 · Cache PWA : `crm-v6.03`

---

## 1. Objet

Refonte **uniquement de la fiche d'un contact** (page ouverte en cliquant sur un contact) : l'existant était fonctionnellement complet mais visuellement chargé — trop de texte, trop d'informations affichées simultanément, descriptions répétitives. Objectif : minimaliste, moderne, interactif, inspiré des CRM type Twenty. Structure et fonctionnalités 100 % conservées.

## 2. Nouvelle structure (de haut en bas)

1. **En-tête épuré** : avatar, statut (sélecteur), source/étiquettes, une ligne de métadonnées (email, téléphone, entreprise, formation, ancienneté). Actions principales toujours visibles : Email, WhatsApp, Envoyer un fichier, modifier (crayon) ; toutes les autres actions regroupées dans le menu **« Actions ▾ »** (15 entrées, inchangées).
2. **9 tuiles compactes** (icône + nombre + libellé court) : Emails, IA, RDV, Factures, Tâches, Alertes, Contrats, Paiements, Fichiers. Un clic ouvre l'onglet correspondant (et le sous-onglet du suivi) et y amène directement.
3. **Deux cartes** : « **Activité récente** » — les 8 derniers événements toutes sections confondues (emails reçus/envoyés, RDV, tâches, alertes, contrats, paiements, factures, notes) avec badge d'état et date ; un clic ouvre la section concernée, et le bouton **« Voir tout l'historique »** ouvre un **panneau latéral** avec la chronologie complète. « **Détails** » — les 6 premiers champs remplis, **« Tous les détails (n) »** ouvre le panneau avec tous les champs (y compris colonnes personnalisées) et les notes internes en clair.
4. **7 onglets** : Emails (reçus/envoyés avec compteurs), WhatsApp (ouvrir la conversation), Rendez-vous, Devis & factures, Fichiers (notes vocales + fichiers), Suivi (sous-onglets Chronologie, Tâches, Alertes, Contrats, Paiements — inchangés), Conversations IA.

## 3. Réduction du texte

Supprimés : phrase de sous-titre de page (« Fiche du contact : … »), « Renseignez la fiche — cliquez sur Modifier… », texte d'explication WhatsApp, sous-titre de la carte fichiers, longs libellés d'états vides, compteur « N action(s) enregistrée(s) » en double. Remplacés par des états vides courts (« Aucun email. », « Aucun rendez-vous. »…). Les détails ne s'affichent que sur clic (panneau) ou dans leur section.

## 4. États visuels

Badges discrets réutilisant la palette existante : Reçu (bleu) / Envoyé (vert), prévu / fait / annulé, payé / en attente / En retard, Terminée / En cours, Critique / Avertissement / Info, envoyé / brouillon / signé ✓ / refusé.

## 5. Technique

- Fichier `index.html` uniquement côté interface : bloc CSS « v6.03 » (~90 règles), réécriture du rendu `V.contact()`, `cFilesCard` en contenu seul, `cFilesRefresh` re-ciblé (`#cf-files-body`), `tlRender(H, plain)` pour le panneau, nouvelles méthodes `cftab`, `cftabGo`, `cfHist`, `cfDetails`, `cfDrawer`, `cfDrawerClose` (panneau latéral : fermeture par ✕, clic hors panneau ou touche Échap).
- **Aucune route API, aucune intégration (email, WhatsApp, IA), aucun modèle de données modifié** — les mêmes appels alimentent la nouvelle présentation ; aucune nouvelle requête (performances inchangées, mêmes plafonds).
- Corrections rendu au fil des tests : onglets horizontaux (wrapper `.cftabs` manquant), libellés de tuiles raccourcis puis largeur min. 150 px (fin de troncature « Paiements »), panneau latéral en `<div>` et non `<aside>` (la règle globale du menu latéral le rejetait hors écran en mobile).
- `server.mjs` : version `6.03.0` ; `sw.js` : cache `crm-v6.03` (purge des anciens caches à l'activation).

## 6. Vérifications

- **Desktop 1280×900** : capture validée (en-tête, tuiles, activité, détails, onglets) ; aucun débordement.
- **Tablette 768×1024** : aucun débordement ; grille à 1 colonne sous 980 px ; tuiles non tronquées.
- **Mobile 390×844** : aucun débordement ; tuiles 2 colonnes ; onglets à défilement horizontal masqué ; panneau plein écran.
- **Interactions testées** : tuile → onglet + sous-onglet + défilement ; « Voir tout l'historique » (15 événements) ; « Tous les détails (8) » ; 7 onglets avec contenus et boutons ; menu Actions → « Nouvelle tâche » ; composeur email ; « Modifier le contact » ; « Nouveau RDV » ; changement de statut **persisté en base** ; fermeture du panneau (✕ / clic extérieur / Échap) ; ajout de fichier → rafraîchissement du volet Fichiers (route inchangée).
- **Non-régression** : liste des contacts, tableau, cases de sélection et les autres pages inchangés.
- **Suite API complète sur le build** : 22/22 PASS (sélection, déplacement et suppression de 1/10/100/1 000+ contacts, relations, doublons, messages d'erreur).

## 7. Déploiement

Remplacer les fichiers par ceux de `crm-n8n-v6.03.zip`, redémarrer, puis rechargement forcé (Ctrl+F5) sur un onglet du CRM : le service worker bascule sur `crm-v6.03` et purge les anciens caches.
