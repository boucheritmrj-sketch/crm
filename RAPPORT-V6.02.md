# RAPPORT CRM v6.02 — Case à cocher : carré parfait (coins droits)

Date : 20/12/2026 · Base : `crm-v5.37/` · Version serveur : 6.02.0 · Cache PWA : `crm-v6.02`

---

## 1. Objet

Suite au retour sur v6.01 : la case de sélection devait être un **carré parfait** et apparaissait encore comme un rectangle (arrondi) chez l'utilisateur. Deux causes possibles et traitées ensemble :

1. **Ancien `index.html` encore servi depuis le cache** (PWA `crm-v6.00` ou cache navigateur) : la case native de v6.00, forcée en 12 px, est dessinée par certains navigateurs comme un **rectangle arrondi** — c'est exactement l'aspect signalé. 
2. Robustesse du style face à toute variante d'environnement (navigateur, zoom, styles tiers).

## 2. Modifications (uniquement `index.html`, `server.mjs`, `sw.js`)

### 2.1 Carré strict et incompressible (CSS du tableau des contacts)

- **18 × 18 px**, `aspect-ratio: 1/1`, `box-sizing: border-box`, `min/max-width/height` verrouillés à 18 px.
- **Coins droits : `border-radius: 0`** — plus aucun arrondi : ni rond, ni rectangle arrondi, ni bouton.
- **`!important` sur toutes les propriétés de forme** (appearance, width, height, min/max, aspect-ratio, box-sizing, border, border-radius, display) : aucun style tiers ne peut l'étirer en rectangle ou la rendre ronde.
- Coche en crochet blanc (état coché) et tiret blanc (état indéterminé de l'en-tête) conservés, recalibrés pour 18 px.
- Colonne légèrement élargie (38 px) pour préserver le confort de clic.

### 2.2 Éviction des caches

- Version serveur `6.02.0`, cache PWA renommé `crm-v6.02` : à l'activation, le service worker **supprime tous les anciens caches** (`crm-v6.00`, `crm-v6.01`). L'index reste servi en `cache-control: no-cache` et le SW est « réseau d'abord » pour les navigations.

**Aucune autre modification** — la logique de sélection, de déplacement, de suppression et l'API de v6.01 sont inchangées.

## 3. Vérifications

- Style calculé mesuré dans le navigateur : `18px × 18px`, `border-radius: 0px`, `appearance: none`, `aspect-ratio: 1/1`.
- Mesure pixel des captures d'écran (analyse d'image) : blobs de cases **18 × 18 px, ratio 1.000**.
- Suite API complète rejouée sur le zip livré : **23/23 PASS** (sélection/déplacement/suppression de 1, 10, 100, 1 000+ contacts).
- Scénarios d'interface revérifiés : sélection 1 / 10 / page / « Sélectionner les N résultats », pagination, déplacement, suppression avec confirmation.

## 4. Déploiement conseillé

Remplacer les fichiers par ceux de `crm-n8n-v6.02.zip`, redémarrer le serveur, puis faire un **rechargement forcé** (Ctrl+F5 / Cmd+Shift+R) sur l'onglet du CRM la première fois : le service worker bascule alors sur `crm-v6.02` et purge lui-même les anciens caches.

## 5. Historique

- v6.01 : cases carrées dessinées (17 px, coins 3 px), « Sélectionner les N résultats », lots SQL de 500, envois de groupe multi-pages — voir `RAPPORT-V6.01.md`.
