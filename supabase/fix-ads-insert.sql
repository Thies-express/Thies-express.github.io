-- Thies-Express — RÉPARATION : publication d'annonces (table ads)
-- À exécuter dans le SQL Editor de Supabase, puis "Run".
-- La politique d'insertion publique sur ads a été supprimée par le durcissement :
-- aucune nouvelle annonce ne peut être publiée (HTTP 401, RLS).
-- Les annonces existantes ne sont pas affectées.

alter table public.ads enable row level security;

drop policy if exists "ads_public_read" on public.ads;
create policy "ads_public_read" on public.ads for select using (true);

drop policy if exists "ads_public_insert" on public.ads;
create policy "ads_public_insert" on public.ads for insert with check (true);

-- Vérification : doit insérer puis supprimer une ligne de test.
insert into public.ads (id, title, price) values ('__test_rls__', '__test__', 1);
delete from public.ads where id = '__test_rls__';
select count(*) as total_annonces from public.ads;
