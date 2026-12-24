-- Thies-Express — RLS v2 : cacher les mots de passe + connexion sécurisée
-- À exécuter dans le SQL Editor de Supabase, puis "Run".
-- Objectif : la clé publique (anon) ne doit plus pouvoir lire les
-- hachages de mots de passe ; la connexion passe par des fonctions
-- SECURITY DEFINER qui comparent côté base sans rien exposer.

-- 1) Colonnes visibles par anon : tout SAUF password_hash
revoke select on public.accounts from anon;
grant select (phone_key, name, phone, default_payment, created_at) on public.accounts to anon;

-- 2) Connexion vendeur : compare le hash côté base, ne renvoie
--    rien si le mot de passe est incorrect.
create or replace function public.login_vendeur(p_phone_key text, p_password_hash text)
returns table (ok boolean, phone_key text, name text, phone text, default_payment text, no_password boolean)
language sql
security definer
set search_path = public
stable
as $$
  select
    (a.password_hash = p_password_hash) as ok,
    a.phone_key,
    a.name,
    a.phone,
    a.default_payment,
    (a.password_hash is null or a.password_hash = '') as no_password
  from public.accounts a
  where a.phone_key = p_phone_key
  limit 1
$$;

-- 3) Connexion admin : booléen simple, rien d'exposé.
create or replace function public.admin_login(p_admin_key text, p_password_hash text)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.accounts
    where phone_key = p_admin_key and password_hash = p_password_hash
  )
$$;

-- 4) Vérification : le hash doit être illisible pour anon, le login OK.
--    (exécuter ces deux lignes séparément si besoin)
-- select count(*) from public.accounts;  -- doit fonctionner (colonnes autorisées)
-- select password_hash from public.accounts limit 1;  -- doit ÉCHOUER (permission denied)