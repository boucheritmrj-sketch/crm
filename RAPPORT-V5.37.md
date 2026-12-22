# RAPPORT V5.37 — Import : vos colonnes restent EXACTEMENT celles de votre feuille

> Date : 20 décembre 2026 — base v5.36. Demande : « quand j'importe depuis Excel ou Google Sheets, je veux que les colonnes soient les mêmes sans modifier, exactement comme je les envoie ».

## 1. Ce qui se passait avant
À l'import, chaque colonne était rangée dans un champ interne (Nom, Adresse email, Formation souhaitée…) :
- les titres de votre feuille étaient **remplacés** par les noms standards du CRM ;
- les colonnes « non reconnues » devenaient des colonnes personnalisées (déjà conservées), mais avec un plafond de 25 et **uniquement si un dossier était choisi** ;
- une colonne reconnue (ex. « Whatsapp », « Nom du stagiaire ») ne gardait **jamais** son titre d'origine dans le tableau.

## 2. Ce qui change (v5.37)
- **Nouvelle option « Garder mes colonnes exactement comme dans ma feuille — mêmes titres, mêmes valeurs, même ordre (recommandé) »**, affichée dans une bannière violette à l'étape 2 de l'assistant, **activée par défaut**.
- Avec cette option, **chaque colonne de la feuille est recréée à l'identique** dans le tableau du dossier (titre exact, valeurs exactes, ordre de la feuille) — Excel (.xlsx), CSV, copier-coller **et** Google Sheets, tous les chemins d'import.
- **En plus, silencieusement**, les colonnes reconnues remplissent toujours les champs du CRM (nom, WhatsApp/téléphone, statut, formation…) : les doublons, les envois groupés email/WhatsApp et les fiches continuent de fonctionner.
- Les menus de correspondance de l'étape 2 changent de rôle : ils ne décident plus « comment renommer » vos colonnes, mais « quels champs du CRM remplir en plus ». Sans reconnaissance, la colonne reste simplement affichée telle quelle (badge « conservée » au lieu de « ignorée »).
- **Import sans dossier** : les colonnes deviennent globales (visibles dans « Tous les contacts »), au lieu d'être perdues.
- **Plafond de colonnes relevé de 25 à 60** (import et ajout manuel).
- Sans l'option (case décochée), l'import fonctionne comme avant — l'option est réversible à chaque import.

## 3. Vérification à l'écran (navigateur réel, parcours complet)
Fichier de test créé avec des colonnes « de la vraie vie » : `Nom du stagiaire, Whatsapp, Niveau, Groupe de cours, Date d'inscription, Observations, Formation souhaitée` + 3 lignes.
1. Assistant ouvert depuis Contacts → upload du .xlsx → étape 2 avec la bannière « Garder mes colonnes… » cochée, badges « reconnue » (Nom du stagiaire → Nom, Whatsapp → Numéro WhatsApp) et « personnalisée » (Niveau).
2. Clic « Importer 3 contacts » → « Import terminé » → « Ouvrir le dossier ».
3. **Tableau obtenu, vérifié capture à l'appui** : colonnes `NOM DU STAGIAIRE / WHATSAPP / NIVEAU / GROUPE DE COURS / DATE D'INSCRIPTION / OBSERVATIONS` avec les valeurs exactes de la feuille (0555 10 20 30, Débutant, Groupe A - Soir, 20/01/2026, « Veut passer au niveau 2 en mars »…). Un bug détecté pendant la vérification (valeurs absentes des colonnes à nom exact quand la colonne remplissait aussi un champ standard) a été corrigé puis re-testé. ✓
4. Aucune erreur JavaScript ; **46/46 tests** du projet passent ; syntaxe vérifiée.

## 4. Détails techniques
- `server.mjs` : l'import accepte `keep_cols` — crée les `contact_columns` pour **tous** les en-têtes (dossier ciblé ou colonnes globales sinon, dédupliquées par nom, ordre = position de la feuille), et stocke chaque valeur dans la colonne au nom exact **en plus** du champ standard éventuel ; plafond 25 → 60 (import + POST `/api/contacts/columns`) ; version 5.37.0.
- `index.html` : `IMP.keep` (défaut vrai), case à cocher `#impkeep` qui relance l'étape 2, badges « conservée », textes de la section 2 adaptés, `go()` envoie `keep_cols`, message de limite à 60, version 5.37.0.
- L'export CSV du dossier inclut déjà ces colonnes personnalisées : l'aller-retour Google Sheets → CRM → CSV reste fidèle.
- Astuce d'affichage : les colonnes standards du CRM (Prénom, Adresse email…) s'affichent avant celles de la feuille ; via le menu « Colonnes », on peut les masquer pour que le dossier ressemble encore plus à la feuille (réglage mémorisé par navigateur).

## 5. Livrable
- `crm-n8n-v5.37.zip` : application complète prête à redéployer (backend + interface).
