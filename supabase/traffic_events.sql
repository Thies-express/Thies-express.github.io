-- Journal global du trafic (tous visiteurs) — Thies-Express
-- À exécuter dans le SQL Editor de Supabase, après visits.sql.
create table if not exists public.traffic_events (
  id bigint generated always as identity primary key,
  type text not null check (type in ('visit', 'click', 'search', 'publish', 'moderation')),
  detail text not null,
  created_at timestamptz not null default now()
);

create index if not exists traffic_events_created_at_idx
  on public.traffic_events (created_at desc);

alter table public.traffic_events enable row level security;

drop policy if exists "traffic_events_public_insert" on public.traffic_events;
create policy "traffic_events_public_insert" on public.traffic_events
  for insert to public with check (true);

-- Lecture publique : les détails ne contiennent que des titres/prix
-- d'annonces, pas de données personnelles. À durcir (lecture service_role
-- uniquement) quand l'auth admin passera par Supabase Auth.
drop policy if exists "traffic_events_public_select" on public.traffic_events;
create policy "traffic_events_public_select" on public.traffic_events
  for select to public using (true);
