-- Table du compteur de visites global (Thies-Express)
create table if not exists public.visits (
  id bigint generated always as identity primary key,
  kind text not null default 'visit',
  created_at timestamptz not null default now()
);

alter table public.visits enable row level security;

drop policy if exists "visits_public_insert" on public.visits;
create policy "visits_public_insert" on public.visits
  for insert to public with check (true);

drop policy if exists "visits_public_select" on public.visits;
create policy "visits_public_select" on public.visits
  for select to public using (true);