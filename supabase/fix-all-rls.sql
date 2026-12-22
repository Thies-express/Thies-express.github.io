-- Thies-Express — RÉPARATION GLOBALE des politiques RLS publiques
-- À exécuter dans le SQL Editor de Supabase, puis "Run".
-- Le durcissement a supprimé les politiques d'écriture (insert/update/delete)
-- sur plusieurs tables : les vues d'annonces, avis, messages et vendeurs
-- vérifiés échouaient silencieusement (HTTP 401). Ce script les restaure
-- exactement comme dans ecommerce-v1.2.sql / blocked-users.sql.

alter table public.ad_views enable row level security;
drop policy if exists "ad_views_public_all" on public.ad_views;
create policy "ad_views_public_all" on public.ad_views
  for all using (true) with check (true);

alter table public.reviews enable row level security;
drop policy if exists "reviews_public_all" on public.reviews;
create policy "reviews_public_all" on public.reviews
  for all using (true) with check (true);

alter table public.messages enable row level security;
drop policy if exists "messages_public_all" on public.messages;
create policy "messages_public_all" on public.messages
  for all using (true) with check (true);

alter table public.verified_sellers enable row level security;
drop policy if exists "verified_sellers_public_all" on public.verified_sellers;
create policy "verified_sellers_public_all" on public.verified_sellers
  for all using (true) with check (true);

alter table public.blocked_users enable row level security;
drop policy if exists "blocked_users_public_all" on public.blocked_users;
create policy "blocked_users_public_all" on public.blocked_users
  for all using (true) with check (true);

-- Annonces : lecture + publication déjà présentes ; restauration update/delete
-- (utilisés par l'admin : marquer vendu, supprimer une annonce).
alter table public.ads enable row level security;
drop policy if exists "ads_public_update" on public.ads;
create policy "ads_public_update" on public.ads
  for update using (true) with check (true);

drop policy if exists "ads_public_delete" on public.ads;
create policy "ads_public_delete" on public.ads for delete using (true);

-- Vérification : doit insérer une ligne de test dans ad_views.
insert into public.ad_views (ad_id) values ('__test_rls__');
select count(*) as total_ad_views from public.ad_views;
