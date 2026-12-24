-- Tickets de support (service d'assistance piloté par IA) — Thies-Express
-- À exécuter dans le SQL Editor de Supabase.

create table if not exists public.support_tickets (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  category text not null default 'autre',
  message text not null,
  screenshot text,
  contact_phone text,
  status text not null default 'nouveau' check (status in ('nouveau', 'traite'))
);

create index if not exists support_tickets_created_at_idx
  on public.support_tickets (created_at desc);

alter table public.support_tickets enable row level security;

-- Insertion publique : n'importe quel visiteur peut signaler un problème.
drop policy if exists "support_public_insert" on public.support_tickets;
create policy "support_public_insert" on public.support_tickets
  for insert to public with check (true);

-- Lecture publique (comme traffic_events) : à durcir plus tard
-- quand l'auth admin passera par Supabase Auth + rôle admin côté serveur.
drop policy if exists "support_public_select" on public.support_tickets;
create policy "support_public_select" on public.support_tickets
  for select to public using (true);

-- Mise à jour publique (marquer traité / supprimer), idem à durcir plus tard.
drop policy if exists "support_public_update" on public.support_tickets;
create policy "support_public_update" on public.support_tickets
  for update to public using (true) with check (true);

drop policy if exists "support_public_delete" on public.support_tickets;
create policy "support_public_delete" on public.support_tickets
  for delete to public using (true);