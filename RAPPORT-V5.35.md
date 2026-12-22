# RAPPORT V5.35 — Import Contacts adaptatif : Excel (.xlsx) + colonnes qui s'adaptent au fichier

> Date : 20 décembre 2026 — application « CRM n8n », base : v5.34 (Cold Emailing conservé).
> Contexte : vous importez vos contacts depuis Excel ou CSV. Jusqu'ici seul le CSV était accepté et une colonne n'était reconnue que si son en-tête correspondait **exactement** à un nom connu. Désormais **tout s'adapte au fichier** : Excel lu directement, colonnes reconnues par mots-clés, et vous gardez la main sur chaque colonne avant d'importer.

## 1. Ce qui change

### 1.1 Fichiers acceptés

| Avant (v5.34) | Maintenant (v5.35) |
| --- | --- |
| CSV, TSV, copier-coller, Google Sheets | **+ Excel .xlsx natif** (feuille 1 du classeur), CSV/TSV, copier-coller, Google Sheets |
| Ancien .xls : plantage silencieux | Message clair : « enregistrez le fichier en .xlsx ou en CSV » |

Le classeur Excel est **lu par le serveur sans aucune dépendance** (nouveau module `xlsxParse` dans server.mjs) :

- décompression du classeur (format zip) et lecture de la première feuille, des chaînes partagées et des styles ;
- **les dates Excel sont converties** en « AAAA-MM-JJ » (les séries numériques 45123 → 2023-07-16, y compris les formats de date personnalisés des cellules) — une cellule date vide reste vide (pas de « 30/12/1899 ») ;
- les accents, guillemets et virgules dans les textes sont correctement décodés ;
- garde-fous : max ~10 Mo, 5 000 lignes, fichier non-zip rejeté avec un message explicite.

La route est `POST /api/contacts/import/xlsx` (protégée par session, rubrique Contacts) : elle renvoie le tableau 2D, qui suit ensuite **exactement le même chemin** qu'un CSV (écran de mapping → import).

### 1.2 Les noms de colonnes s'adaptent au fichier

Nouvelle détection en **deux niveaux** (fonction `IMPAUTO` du navigateur) :

1. **Égalité exacte** : en-tête normalisé (sans accents/majuscules) reconnu dans le dictionnaire (60+ alias existants conservés : « nom complet », « courriel », « raison sociale »…).
2. **Mots-clés contenus** : sinon, l'en-tête est analysé par mots-clés — « Adresse mail » → email, « N° de téléphone » → téléphone, « Société / Entreprise » → entreprise, « Statut du client » → statut, « Inscrit le » → date d'inscription, « Besoin / Remarque » → commentaire, « Canal » → source, « Client » → nom, anglais compris (« E-mail », « Phone Number », « Company », « Status », « Tags »…).

Règles de priorité : « Prénom » est reconnu avant « Nom » (le mot « nom » est contenu dans « prénom »), chaque champ n'est attribué qu'à une seule colonne (la première gagne), une colonne en trop (ex. « Email 2 ») devient une **colonne personnalisée du dossier** — jamais perdue.

### 1.3 Interface : vous gardez la main

- Onglet renommé « **Fichier Excel / CSV** » ; le sous-titre de l'assistant précise que tout s'adapte.
- Chaque colonne affiche un **badge** : 🟢 « reconnue » (champ standard), 🔵 « personnalisée » (colonne du dossier), 🟠 « ignorée » — et reste modifiable via le menu déroulant avant l'import.
- L'aperçu, le choix du dossier, l'option doublons et le récapitulatif final sont inchangés ; tout le reste (feuilles à 2 colonnes comme à 30 colonnes) s'adapte automatiquement.

## 2. Tests (vérifiés sur cette version)

- Suites existantes : **46/46 passent** (sécurité + intégration, version MCP mise à jour vers 5.35.0).
- Détection des colonnes : 4 jeux d'en-têtes réels testés (FR avec accents, EN, variantes, colonne en trop) — **4/4 mappés comme attendu**, le code testé est extrait du vrai index.html.
- Classeur Excel réel (généré zip + XML) envoyé au serveur : 3 contacts importés, **dates converties** (2023-07-16 / 2024-12-24 / 2023-03-15), textes avec guillemets et virgules intact ; contact vérifié en base (nom, entreprise, formation, statut, date).
- CSV à accents et point-virgule avec virgule **à l'intérieur d'un email cité** et date au format français : 2 contacts importés et vérifiés.
- Doublon réimporté → ignoré (1 doublon) ; fichier texte non-zip → rejeté avec message clair.

## 3. Détails techniques

- `server.mjs` : `readJson` conserve le tampon brut (`req._raw`) pour la route binaire ; `xlsxParse` (~90 lignes, zlib natif) dézippe et interprète sheet1/sharedStrings/styles, sélecteur de feuille via workbook.xml + relations, gestion `date1904`, entités XML.
- `index.html` : `IMPRULES` + `IMPAUTO` (détecteur), upload de l'ArrayBuffer avec détection du type par magic bytes (PK = zip → serveur, D0CF = .xls → message, sinon CSV/TSV local).
- Aucune nouvelle dépendance npm ; aucune table modifiée.
