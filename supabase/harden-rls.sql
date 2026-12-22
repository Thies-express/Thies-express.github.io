-- Thies-Express — Durcissement sécurité (v1.5)
-- À exécuter dans le SQL Editor de Supabase, puis "Run".
-- Objectif : limiter le spam/abus possibles via la clé publique (anon),
-- sans casser le fonctionnement actuel du site.

-- ============================================================
-- 1) Limitation de débit (rate limiting) côté base
-- ============================================================

-- Table de comptage interne (pas d'accès anon : RLS activée sans politique = tout refusé)
create table if not exists public.rate_limits (
  bucket text not null,          -- ex: 'reviews:author', 'messages:from_phone'
  window_start timestamptz not null default date_trunc('hour', now()),
  count int not null default 0,
  primary key (bucket, window_start)
);
alter table public.rate_limits enable row level security;

-- Fonction SECURITY DEFINER : le déclencheur incrémente le compteur même
-- pour le rôle anon, sans que celui-ci puisse lire/modifier la table.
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

-- Déclencheurs : anti-spam par identifiant
create or replace function public.trg_reviews_rate_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.enforce_rate_limit('reviews:' || coalesce(nullif(new.author, ''), new.ad_id), 10, interval '1 hour');
  return new;
end; $$;

create or replace function public.trg_messages_rate_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.enforce_rate_limit('messages:' || coalesce(nullif(new.from_phone, ''), 'inconnu'), 20, interval '1 hour');
  return new;
end; $$;

create or replace function public.trg_ads_rate_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.enforce_rate_limit('ads:' || coalesce(nullif(new.phone, ''), 'inconnu'), 30, interval '1 hour');
  return new;
end; $$;

drop trigger if exists reviews_rate_limit on public.reviews;
create trigger reviews_rate_limit before insert on public.reviews
  for each row execute function public.trg_reviews_rate_limit();

drop trigger if exists messages_rate_limit on public.messages;
create trigger messages_rate_limit before insert on public.messages
  for each row execute function public.trg_messages_rate_limit();

drop trigger if exists ads_rate_limit on public.ads;
create trigger ads_rate_limit before insert on public.ads
  for each row execute function public.trg_ads_rate_limit();

-- Nettoyage automatique des compteurs (une fois par jour via pg_cron si dispo,
-- sinon appeler cette fonction depuis un Edge Function / cron externe)
create or replace function public.cleanup_rate_limits()
returns void language sql security definer set search_path = public as $$
  delete from public.rate_limits where window_start < now() - interval '48 hours';
$$;

-- ============================================================
-- 2) Garde-fous de taille (anti-injection / anti-abus de stockage)
-- ============================================================
create or replace function public.enforce_text_limits()
returns trigger language plpgsql as $$
begin
  if char_length(coalesce(new.comment, '')) > 2000 then
    raise exception 'comment_too_long';
  end if;
  if char_length(coalesce(new.author, '')) > 100 then
    raise exception 'author_too_long';
  end if;
  if new.rating < 1 or new.rating > 5 then
    raise exception 'rating_invalid';
  end if;
  return new;
end; $$;

create or replace function public.enforce_message_limits()
returns trigger language plpgsql as $$
begin
  if char_length(coalesce(new.body, '')) > 2000 then
    raise exception 'body_too_long';
  end if;
  if char_length(coalesce(new.from_phone, '')) > 30 then
    raise exception 'phone_too_long';
  end if;
  return new;
end; $$;

drop trigger if exists reviews_limits on public.reviews;
create trigger reviews_limits before insert or update on public.reviews
  for each row execute function public.enforce_text_limits();

drop trigger if exists messages_limits on public.messages;
create trigger messages_limits before insert or update on public.messages
  for each row execute function public.enforce_message_limits();

-- ============================================================
-- 3) Restreindre les politiques trop ouvertes
-- ============================================================

-- blocked_users : la politique publique est conservée pour l'instant,
-- car le front (tableau de bord admin) la lit/écrit avec la clé anon.
-- Elle sera verrouillée (auth.uid()) lors de la migration Supabase Auth.

-- NOTE IMPORTANTE :
-- Les tables ads / accounts / reviews / messages / visits gardent des
-- politiques permissives pour anon, car le site actuel n'a pas
-- d'authentification serveur. Le vrai saut de sécurité consiste à :
--   1) activer Supabase Auth (téléphone OTP ou e-mail) ;
--   2) remplacer les politiques "using (true)" par des politiques
--      basées sur auth.uid() / auth.role() ;
--   3) supprimer la colonne password_hash de accounts (Auth le gère).
-- Ce chantier est décrit séparément ; dites-moi si vous voulez que je
-- prépare la migration Auth complète.
