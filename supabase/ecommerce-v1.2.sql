-- Thies-Express — v1.2 e-commerce : quartier, avis, messagerie, vendeurs vérifiés, vues
-- À coller dans le SQL Editor de Supabase (nouvel onglet, une requête à la fois si besoin), puis "Run"

-- 1) Colonne quartier sur les annonces
alter table public.ads add column if not exists district text default '';

-- 2) Table des avis (notes étoilées)
create table if not exists public.reviews (
  id bigint generated always as identity primary key,
  ad_id text not null,
  rating int not null default 5,
  comment text not null default '',
  author text not null default '',
  created_at timestamptz not null default now()
);

-- 3) Table des messages (contact acheteur -> vendeur)
create table if not exists public.messages (
  id bigint generated always as identity primary key,
  ad_id text not null,
  ad_title text not null default '',
  from_phone text not null default '',
  from_name text not null default '',
  to_phone text not null default '',
  to_name text not null default '',
  body text not null default '',
  read boolean not null default false,
  created_at timestamptz not null default now()
);

-- 4) Table des vendeurs vérifiés (badge ✓)
create table if not exists public.verified_sellers (
  phone_key text primary key,
  created_at timestamptz not null default now()
);

-- 5) Table des vues par annonce
create table if not exists public.ad_views (
  id bigint generated always as identity primary key,
  ad_id text not null,
  created_at timestamptz not null default now()
);

-- Sécurité : RLS + politiques publiques (comme les tables existantes)
alter table public.reviews enable row level security;
alter table public.messages enable row level security;
alter table public.verified_sellers enable row level security;
alter table public.ad_views enable row level security;

drop policy if exists "reviews_public_all" on public.reviews;
create policy "reviews_public_all" on public.reviews for all using (true) with check (true);

drop policy if exists "messages_public_all" on public.messages;
create policy "messages_public_all" on public.messages for all using (true) with check (true);

drop policy if exists "verified_sellers_public_all" on public.verified_sellers;
create policy "verified_sellers_public_all" on public.verified_sellers for all using (true) with check (true);

drop policy if exists "ad_views_public_all" on public.ad_views;
create policy "ad_views_public_all" on public.ad_views for all using (true) with check (true);

-- Index utiles
create index if not exists reviews_ad_idx on public.reviews (ad_id);
create index if not exists messages_to_idx on public.messages (to_phone, created_at desc);
create index if not exists ad_views_ad_idx on public.ad_views (ad_id);