# RAPPORT CRM v6.09 — Champs de saisie agrandis partout + corrections de la lenteur au chargement

Date : 20/12/2026 · Base : v6.08 · Version serveur : 6.09.0 · Cache PWA : `crm-v6.09`

---

## 1. Le champ où on écrit est plus grand — dans TOUT le CRM

Tous les champs de saisie ont été agrandis d'un seul bloc CSS appliqué à toute l'application :

| Élément | Avant | Maintenant |
| --- | --- | --- |
| Champs de texte / email / téléphone… (fiches, dialogues, filtres) | 10 px de marge interne, police 13,5 px, ~37 px de haut | **13–15 px de marge, police 15 px, 48 px de haut**, coins arrondis 12 px |
| Zones de texte multi-lignes (message, notes, templates) | ~60 px | **130 px minimum**, redimensionnables comme avant |
| Barre de recherche en haut | ~33 px, police 13 px | **46 px**, police 14 px |
| Recherche dans les en-têtes de tableaux | 33 px | **42 px** |

Exemple vérifié : le dialogue « Nouveau contact » — 17 champs agrandis d'un coup.

**Ce qui reste compact volontairement** (pour ne pas casser les tableaux) : les cases à cocher et boutons radio, la saisie en ligne dans les cellules de tableaux, et le champ de discussion de l'Assistant IA (il grandit tout seul quand vous écrivez). Sur téléphone, la police reste à 16 px (règle anti-zoom iOS conservée).

## 2. Pourquoi le CRM était devenu long à charger — 4 causes trouvées et corrigées

1. **Les polices Google bloquaient l'affichage** (cause principale des écrans blancs prolongés). Le navigateur attendait `fonts.googleapis.com` avant de dessiner quoi que ce soit ; si ce serveur est lent ou difficile à joindre (réseaux mobiles en Algérie), l'écran restait vide plusieurs secondes. Désormais les polices chargent **en arrière-plan** : la page s'affiche immédiatement avec la police système puis « habille » le texte quand les polices arrivent. Si Google Fonts est inaccessible, l'application s'affiche quand même.
2. **Le service worker re-téléchargeait toute l'application à chaque ouverture** (mode « réseau d'abord »). La page fait ~685 Ko (~179 Ko compressée) : sur une liaison mobile, c'était 1 à 3 s à chaque fois — et le fichier grossit à chaque version. Désormais : **cache d'abord, mise à jour en arrière-plan** — l'application s'ouvre instantanément ; la nouvelle version se charge silencieusement pour l'ouverture suivante. À noter : après chaque mise à jour, la première ouverture télécharge la nouvelle version (les suivantes sont instantanées).
3. **Le serveur recompressait le HTML à chaque requête** : ~15 ms de processeur bloqué par ouverture (et par l'installation PWA), sur un petit serveur Docker cela s'accumule avec plusieurs utilisateurs. Le HTML compressé est désormais **mis en cache** (recalculé seulement si le fichier change) : mesure faite — 2ᵉ appel passé de ~16 ms à **0,6 ms**. Les réponses JSON passent en compression rapide et sont aussi mises en cache par empreinte (le « polling » de l'interface ne recompresse plus rien).
4. **Le démarrage faisait 2 allers-retours réseau l'un après l'autre** (identité puis configuration). Les deux sont désormais **en parallèle** : le menu s'affiche après un seul aller-retour.

Vérifications : 48/48 tests réussis ; application testée en desktop et mobile ; service worker actif, cache gzip fonctionnel.

## 3. Déploiement

1. Remplacer les fichiers par ceux de `crm-n8n-v6.09.zip` et redémarrer.
2. Recharger l'application (Ctrl+F5 ; téléphone : fermer/rouvrir l'onglet). Le service worker bascule sur `crm-v6.09` — première ouverture un peu plus lente (nouvelle version), les suivantes instantanées.
3. Aucune action n8n requise pour cette version (aucun changement webhook).
