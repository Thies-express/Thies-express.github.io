-- Thies-Express — RÉPARATION : colonne password_hash supprimée par le durcissement
-- À exécuter dans le SQL Editor de Supabase, puis "Run".
-- Sans cette colonne, la création ET la connexion vendeur échouent (HTTP 400).
-- Les anciens comptes sont irrécupérables : ils devront recréer leur compte
-- (les mots de passe n'étaient conservés que sous forme de haché SHA-256,
-- et la table a été vidée lors du durcissement).

alter table public.accounts
  add column if not exists password_hash text not null default '';

-- Restaurer les politiques nécessaires au site public (anon).
alter table public.accounts enable row level security;

drop policy if exists "accounts_public_read" on public.accounts;
create policy "accounts_public_read" on public.accounts for select using (true);

drop policy if exists "accounts_public_insert" on public.accounts;
create policy "accounts_public_insert" on public.accounts for insert with check (true);

drop policy if exists "accounts_public_update" on public.accounts;
create policy "accounts_public_update" on public.accounts for update using (true) with check (true);

drop policy if exists "accounts_public_delete" on public.accounts;
create policy "accounts_public_delete" on public.accounts for delete using (true);

-- Vérification : doit retourner la liste des colonnes, password_hash comprise.
select column_name, data_type
from information_schema.columns
where table_schema = 'public' and table_name = 'accounts'
order by ordinal_position;
