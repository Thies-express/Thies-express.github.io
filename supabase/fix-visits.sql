-- Thies-Express — RÉPARATION : compteur de visites (table visits)
-- À exécuter dans le SQL Editor de Supabase, puis "Run".
-- Le durcissement a supprimé la politique d'insertion publique :
-- chaque visite échouait (HTTP 401, RLS) et le compteur restait à 0.

alter table public.visits enable row level security;

drop policy if exists "visits_public_insert" on public.visits;
create policy "visits_public_insert" on public.visits
  for insert to public with check (true);

drop policy if exists "visits_public_select" on public.visits;
create policy "visits_public_select" on public.visits
  for select to public using (true);

-- Vérification : doit insérer une ligne de test (supprimable ensuite).
insert into public.visits (kind) values ('visit');
select count(*) as total_visites from public.visits;
