# Sauvegardes — Thiès-Express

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
