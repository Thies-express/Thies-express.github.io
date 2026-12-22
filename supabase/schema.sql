-- Schéma Thies-Express — à coller dans le SQL Editor de Supabase puis "Run"

-- Table des annonces
create table if not exists public.ads (
  id text primary key,
  title text not null,
  category text not null default '',
  price numeric not null default 0,
  condition text not null default '',
  badge text not null default '',
  payment_method text not null default '',
  seller text not null default '',
  phone text not null default '',
  image text not null default '',
  description text not null default '',
  created_at timestamptz not null default now()
);

-- Table des comptes vendeurs
create table if not exists public.accounts (
  phone_key text primary key,
  name text not null,
  phone text not null default '',
  password_hash text not null,
  default_payment text not null default '',
  created_at timestamptz not null default now()
);

-- Sécurité : activer RLS et autoriser le site public (anon) à lire/écrire
alter table public.ads enable row level security;
alter table public.accounts enable row level security;

drop policy if exists "ads_public_read" on public.ads;
create policy "ads_public_read" on public.ads for select using (true);

drop policy if exists "ads_public_insert" on public.ads;
create policy "ads_public_insert" on public.ads for insert with check (true);

drop policy if exists "accounts_public_read" on public.accounts;
create policy "accounts_public_read" on public.accounts for select using (true);

drop policy if exists "accounts_public_insert" on public.accounts;
create policy "accounts_public_insert" on public.accounts for insert with check (true);

-- Index pour la recherche par catégorie
create index if not exists ads_category_idx on public.ads (category);
create index if not exists ads_created_idx on public.ads (created_at desc);
-- v2.5 : suppression de comptes par l'admin (politique DELETE publique sur accounts)
create policy "accounts_public_delete" on public.accounts for delete using (true);
