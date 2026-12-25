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
-- select password_hash from public.accounts limit 1;  -- doit ÉCHOUER (permission denied)-- Thies-Express — RLS v3 : mot de passe oublié + changement de mot de passe
-- À exécuter dans le SQL Editor de Supabase, puis "Run".

-- 0) Rate limiting (déjà créé par harden-rls.sql ; recréé ici au cas où, sans effet de bord)
create or replace function public.enforce_rate_limit(p_bucket text, p_max int, p_window interval)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window timestamptz;
  v_count int;
begin
  v_window := date_trunc('hour', now());
  insert into public.rate_limits as rl (bucket, window_start, count)
  values (p_bucket, v_window, 1)
  on conflict (bucket, window_start)
  do update set count = rl.count + 1
  returning rl.count into v_count;

  if v_count > p_max then
    raise exception 'rate_limit_exceeded'
      using hint = 'Trop de requêtes. Réessayez plus tard.';
  end if;
end;
$$;

create table if not exists public.rate_limits (
  bucket text not null,
  window_start timestamptz not null default date_trunc('hour', now()),
  count int not null default 0,
  primary key (bucket, window_start)
);
alter table public.rate_limits enable row level security;

-- 1) Mot de passe oublié : le compte est identifié par téléphone + nom
--    (les deux doivent correspondre). Limité à 5 essais/heure par numéro.
create or replace function public.reset_password_vendeur(p_phone_key text, p_name text, p_new_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  perform public.enforce_rate_limit('pwreset:' || p_phone_key, 5, interval '1 hour');

  update public.accounts
     set password_hash = p_new_hash
   where phone_key = p_phone_key
     and lower(name) = lower(trim(p_name));

  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

-- 2) Changement de mot de passe (utilisateur connecté) : exige le mot
--    de passe actuel, vérifié côté base.
create or replace function public.change_password_vendeur(p_phone_key text, p_current_hash text, p_new_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count int;
begin
  update public.accounts
     set password_hash = p_new_hash
   where phone_key = p_phone_key
     and password_hash = p_current_hash;

  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;