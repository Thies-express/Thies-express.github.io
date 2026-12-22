-- Thies-Express — Auth Supabase, ÉTAPE 1 (fondations, NON cassante)
-- À exécuter dans le SQL Editor de Supabase, puis "Run".
-- Objectif : préparer l'authentification réelle sans couper les comptes
-- existants (qui restent connectables par téléphone + mot de passe).
-- Les politiques RLS ne sont PAS durcies ici : elles le seront à l'étape 2,
-- une fois que tous les vendeurs auront migré vers un compte e-mail.

-- 1) Lien comptes <-> utilisateurs Supabase Auth
alter table public.accounts
  add column if not exists user_id uuid unique,
  add column if not exists email text,
  add column if not exists is_admin boolean not null default false;

-- password_hash devient optionnel : les nouveaux comptes Auth n'en ont plus besoin.
alter table public.accounts alter column password_hash drop not null;

alter table public.ads
  add column if not exists user_id uuid;

create index if not exists accounts_user_id_idx on public.accounts (user_id);
create index if not exists ads_user_id_idx on public.ads (user_id);

-- 2) Helper : est-ce l'utilisateur connecté un admin ?
create or replace function public.is_current_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select is_admin from public.accounts where user_id = auth.uid() limit 1),
    false
  );
$$;

-- 3) Vérification : doit retourner les colonnes user_id / email / is_admin.
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'accounts'
order by ordinal_position;
