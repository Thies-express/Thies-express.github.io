-- Thies-Express — Nettoyage espace base
-- ⚠️ À EXÉCUTER EN DEUX FOIS (VACUUM ne peut pas tourner dans une transaction) :

-- ===== PARTIE 1 : coller SEUL et exécuter, puis Run =====
delete from public.traffic_events where created_at < now() - interval '30 days';
delete from public.visits where created_at < now() - interval '30 days';
delete from public.rate_limits where window_start < now() - interval '7 days';
delete from public.ad_views where created_at < now() - interval '90 days';

-- ===== PARTIE 2 : exécuter SÉPARÉMENT (nouvelle requête, une seule ligne) =====
-- vacuum full;

-- ===== CONTRÔLE (taille de la base après nettoyage) =====
-- select pg_size_pretty(pg_database_size(current_database())) as taille_base;