-- Thies-Express — RLS v3 : mot de passe oublié + changement de mot de passe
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