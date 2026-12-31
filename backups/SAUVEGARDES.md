# Sauvegardes — Thiès-Express

## 30/12/2026 — Pages « À propos » et « Confidentialité »
- Nouveaux liens dans le pied de page ouvrant une modale d'information (`infoModal`) :
  - **À propos** : présentation du site, gratuité, aspects local/direct/modéré, contact WhatsApp +221 77 726 86 53.
  - **Confidentialité** : données collectées, utilisation, conservation/sécurité, droits des utilisateurs, cookies.
- Version bump : `app.js?v=20261230a`.
- ⚠️ **Déploiement Pages lent ce jour** : la file de build GitHub est bloquée (« building » depuis >40 min, builds c45f159 en « errored »). Le code est poussé (commit `8264151`) ; la publication se fera automatiquement dès que GitHub terminera le build. Le site reste en ligne sur la version précédente (20261227d).

## 27/12/2026 — Bug doublon d'annonce corrigé
- **Signalement** : annonce « BMW X4 » dupliquée (2 cartes identiques).
- **Cause vérifiée en base** : 2 lignes Supabase créées à 1,7 s d'intervalle (double tap sur « Publier » sans garde anti-double-envoi).
- **Correctifs** : (1) verrou `publishLock` + bouton désactivé « ⏳ Publication en cours… » pendant l'insertion ; (2) ligne dupliquée supprimée de Supabase (`thies-1798332181356`). Le cache local des appareils est remplacé par la liste serveur au prochain chargement complet.
- Version bump : `app.js?v=20261227d`, `CACHE_NAME` = `thies-express-v12`.

## 27/12/2026 — Bug #1 corrigé (arguments inversés dans ensureVendeurAuth)
- **Signalement** : « Arguments inversés dans sbUpdate() au sein de ensureVendeurAuth() (app.js:155) » — **bug confirmé et corrigé**.
- La signature de `sbUpdate(table, query, row)` (app.js:366) était appelée avec les 2 derniers arguments inversés dans `ensureVendeurAuth()` (ligne 155) : le lien `accounts.user_id ↔ auth.uid()` échouait silencieusement (`.catch(() => {})`), bloquant la migration Auth des vendeurs.
- **Correctif** : appel corrigé en `sbUpdate('accounts', 'phone_key=eq.…', { user_id: user.id })`. Tous les autres appels `sbUpdate` vérifiés : cohérents.
- Version bump : `app.js?v=20261227c`, `CACHE_NAME` = `thies-express-v12`.

## 27/12/2026 — Fix critique + début migration Supabase Auth
- ⚠️ **Incident détecté et corrigé** : la clé `sb_publishable_...` utilisée par le site avait été révoquée (réponse « Unregistered API key » / HTTP 401) → le site était hors ligne pour tous les visiteurs.
- **Correctif** : bascule de `SB_KEY` vers la clé **anon JWT** du projet (conçue pour être publique, protégée par RLS). Commits `b8407fc` + `6de0deb` (SW v11). Vérifié en live : REST 200, Auth 200.
- **Migration progressive vendeurs → Supabase Auth** (commit `d1443c8`) : à chaque connexion/inscription téléphone réussie, un compte Auth est créé/vérifié en arrière-plan (e-mail synthétique `{numéro}.vendeur@thiesexpress.com`) et `accounts.user_id` est lié à `auth.uid()`. Aucune session Auth conservée (évite les 401 après expiration) ; non bloquant en cas d'échec.
- État RLS constaté : RLS activé partout mais plusieurs politiques « public ALL » trop permissives (accounts, messages, reviews, verified_sellers, blocked_users) — à durcir progressivement après la migration.

## Dernière sauvegarde
- **Fichier** : `thies-express-sauvegarde-20261223-mobile.zip`
- **Date** : 2026-12-23 (avant l'optimisation smartphone)
- **Contenu** : index.html, app.js, sw.js, manifest, config Tailwind, logos et icônes — version du commit `4146e3d`
- **Suite** : commit « Format smartphone optimisé » (suppression du débordement horizontal, en-tête compact, modales scrollables, champs 16 px anti-zoom iOS)

## Sauvegarde précédente
- **Fichier** : `thies-express-sauvegarde-20261223-88b5de1.zip` (1,3 Mo, 26 fichiers)
- **Date** : 2026-12-23
- **Commit Git** : `88b5de1` — Phase 2 étape 1 (Supabase Auth e-mail en double mode)
- **Contenu** : code complet du site + tous les SQL de réparation + Edge Function admin + affiche/QR
- **État Supabase au moment de la sauvegarde** : tables `ads`, `accounts` (password_hash restauré), `visits`, `traffic_events`, `ad_views`, `reviews`, `messages` fonctionnelles ; Auth e-mail actif (« Confirm email » désactivé).

## Restaurer
Dire à l'assistant : *« Restaure la dernière version »* — il restaurera ce fichier
(ou le commit `88b5de1`) et redéploiera sur les deux dépôts GitHub.

## Historique
- `expat-thies-v1.0-2026-12-19.zip`, `expat-thies-v1.1-compteur-2026-12-19.zip` — versions d'avant le renommage.

## 25/12/2026 19h55 — Galerie photos améliorée
- app.js commit bb14743 (push org/Thies-express)
- Flèches ‹ › + compteur « 1/5 » + points + swipe tactile sur la photo principale
- Vignettes synchronisées avec centrage auto
- Démo validée via Playwright (aperçu preview/galerie-demo.html)

## 25/12/2026 soir — Profil vendeur redesigné (build v3.0)
- Commits 076e137 + 4b7a178 (push org/Thies-express)
- Hero dégradé avec avatar, badges et 3 compteurs (Publiées/En vente/Vendues)
- Cartes annonces en grille 2 colonnes avec photo (lazy), tag VENDU, compteur photos
- Messagerie style WhatsApp : bulles reçues/envoyées, ✓✓, séparateurs de jour, bouton WhatsApp
- Cache-buster app.js v=20261225f

## 26/12/2026 — Lot 1+2+3 appliqué + nom du vendeur sur les cartes
- Accueil compressé (lot 3) : H1 réduit, pavé descriptif supprimé, recherche en 2 rangées, bandeau d'installation sobre
- Cartes annonces v2 (lot 2) : titre d'abord, prix ensuite, description 1 ligne, compteur photos 📷, nom du vendeur 👤 affiché
- OG tags (lot 1) : aperçu WhatsApp/Facebook au partage du lien (og:title/description/image)
- Cache-buster app.js v=20261226a

## 26/12/2026 — Boutique vendeur publique (commit 670c493)
- Le nom du vendeur (👤 sur les cartes + bloc vendeur de la fiche détail) est cliquable
- Ouvre la page « Boutique de X » accessible à tous : hero, 3 compteurs, grille d'annonces en lecture seule (bouton 👁️ Voir), bouton WhatsApp
- Section messages cachée en mode public ; cache-buster app.js v=20261226c

## 26/12/2026 — Champ adresse à l'inscription + compteurs retirés (commits 5d18b78, c141655)
- Formulaire d'inscription : nouveau champ « Adresse / Quartier » (accAddress)
- Compteurs (Publiées/En vente/Vendues) masqués sur la boutique publique
- Fonction SQL sécurisée shop_address(p_name) créée côté Supabase (testée OK) : renvoie l'adresse d'une boutique sans exposer la table accounts
- Cache-buster app.js v=20261226e

## 26/12/2026 — Refonte console admin à onglets (en attente validation)
- Navigation par onglets : Vue d'ensemble / Annonces / Vendeurs / Trafic / Support / Réglages
- En-tête dégradé sombre + badge version, onglets en pilules avec état actif
- Nouveau filtre de recherche dans la modération (compteur visible/total)
- Cache-buster app.js v=20261226f

## 26/12/2026 — Menu compte fusionné (profil + notifications + déconnexion)
- Un seul bouton « Nom ▾ » avec menu déroulant façon site pro
- Items : Mon profil, Notifications (badges synchronisés), Se déconnexion
- Anciens boutons masqués par CSS ; cache-buster app.js v=20261226g

## 26/12/2026 — Option « Notifications » retirée du menu compte (commit 6345e17)
- Menu compte simplifié : Mon profil + Se déconnecter uniquement
- Les messages restent accessibles via la page « Mon profil » (section discussion + badge non-lus)
- Cache-buster app.js v=20261226h

## 26/12/2026 — Cloche 🔔 remise dans l'en-tête (commit 0aaee62)
- La cloche de notifications est réaffichée à côté du bouton compte (badge non-lus)
- Clic sur la cloche = messages lus + ouverture de la page profil
- Masquage CSS limité à #openProfileBtn et #connectedChip

## 2026-12-26 — SEO Google (commit a0d7b2a)
- index.html : title enrichi, meta description, robots meta, canonical, JSON-LD schema.org WebSite
- robots.txt + sitemap.xml créés et servis (vérifiés en ligne)
- Objectif : indexation Google Search

## 2026-12-26 — Google Search Console
- Propriete thiesexpress.com verifiee (fichier googlec5268116fa53ff8e.html, commit adb5943)
- Sitemap.xml soumis a Google Search Console
- Suivre : Indexation > Pages ; test "site:thiesexpress.com" dans quelques jours

## 26/12/2026 — Audit sécurité & corrections P0/P1
### Sécurité critique (app.js)
- Supprimé l'auto-création de compte admin côté client (risque : n'importe qui pouvait créer un compte admin)
- Supprimé le repli « mot de passe vide = connexion ouverte » (risque : prise de compte / ATO)
- Supprimé le repli lecture directe password_hash dans la connexion vendeur
- « Changer de mot de passe » (vendeur) utilise desormais login_vendeur (etait admin_login = toujours « incorrect »)
### Bugs corrigés
- CSP : ajout du domaine Worker R2 → les photos ne retombent plus en base64 dans Supabase
- Liens WhatsApp : helper buildWhatsAppNumber (plus de wa.me/221221... si le numéro a deja l'indicatif)
- Filtres : « aucun résultat » s'affiche desormais pour prix min / paiement / quartier
- Badge « Vendeur vérifié » plus affiché a tort sur son propre profil
- Export CSV : neutralisation injection formules Excel + BOM UTF-8 (accents)
- URL hash mal formées : plus d'exception au chargement ; captures support ouvertes uniquement si URL sûre
- Service Worker : ne met plus en cache que les GET réussi (v10)
### Textes
- « interested » → « intéressés par » ; « soldo » → « solde » ; « Ex: » → « Ex. : » partout
- Bandeau obsolète « Passage en production publique » supprimé
- Champ connexion : type text (le clavier autorise desormais l'e-mail) ; placeholder avec exemple e-mail
- Manifest : entrées d'icônes any/maskable distinctes

## 26/12/2026 — Polling ads 10 s → 60 s (audit eco data/batterie)
- Grille d'annonces : actualisation légère toutes les 60 s (au lieu de 10 s), complète toutes les 10 min
- Messages vendeurs (30 s) : pause aussi quand l'onglet est masqué
- Reprise immédiate au retour sur l'onglet (inchangé)

## 2026-12-26 — Rotation du secret d'upload R2 + renforcement du Worker
- Nouveau secret d'upload : régénéré et intégré dans `app.js` (PHOTO_SECRET).
- Worker `thies-photos` redéployé via wrangler : vérification des magic bytes (JPEG/PNG/WebP/GIF), limite 3 Mo, rate limit 60 uploads/h/IP (KV `thies-express-ratelimit`), origines restrictives.
- Tests validés : upload valide 200 + URL R2 publique, ancien secret 401, faux fichier 415, >3 Mo 413.

## 2026-12-30 (bis) — Aperçu photo par annonce au partage (WhatsApp/Facebook)
- Worker `thies-photos` : nouvelle route publique `GET /og/<id>` qui génère les meta
  tags Open Graph (og:title, og:description, og:image = 1re photo de l'annonce)
  puis redirige vers `https://thiesexpress.com/#ad-<id>` — testé OK (200, photo R2 affichée)
- `app.js` : le bouton « Partager l'annonce » envoie cett URL dédiée au lieu du lien `#ad-...`
  (les messageries ignorent le fragment d'URL et ne lisent les meta tags que côté serveur)
- Versions : `app.js?v=20261230b`, cache SW `thies-express-v13`
- Source du worker conservée dans `cloudflare/worker.js` (+ `cloudflare/wrangler.toml`)

## 2026-12-31 (ter) — Réparation du Worker (erreur 1042) + route /og en attente de jeton
- Le déploiement wrangler précédent avait laissé le script dans un état invalide
  (erreur CF 1042 sur toutes les URL workers.dev, y compris la racine).
- Redéploiment propre via `wrangler deploy` (section [[routes]] commentée dans
  `cloudflare/wrangler.toml`) : `/og/<id>` renvoie 200 avec les bons meta tags
  (titre, prix, description, photo R2) — vérifié en production.
- GitHub Pages débloqué : la version `app.js?v=20261230b` (commit 951c9fb) est en ligne.
- EN ATTENTE : création de la route `thiesexpress.com/og/*` (nécessite un jeton API
  Cloudflare avec la permission « Account → Workers Scripts → Edit », ou ajout manuel
  dans le dashboard : Workers & Pages → thies-photos → Settings → Routes → Add).
  Une fois la route active, basculer `adShareUrl` vers `https://thiesexpress.com/og/...`.

## 2026-12-31 (quater) — Route /og active sur le domaine officiel ✅
- Route Cloudflare `thiesexpress.com/og/*` créée via l'API (POST /zones/{zone}/workers/routes,
  nouveau jeton utilisateur) : `https://thiesexpress.com/og/<id>` renvoie 200 avec les meta
  tags Open Graph (titre+prix, description, photo) puis redirige vers `#ad-<id>` — vérifié en prod.
- `app.js` : `adShareUrl` pointe désormais vers `https://thiesexpress.com/og/...` (domaine officiel).
- Versions : `app.js?v=20261231a`, cache SW `thies-express-v14`.
- NOTE : le lien workers.dev fonctionne aussi en secours ; le domaine officiel est plus propre
  pour le partage WhatsApp/Facebook.
