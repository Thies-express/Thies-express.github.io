-- Thies-Express — v1.4 : liste de blocage administrateur
-- À coller dans le SQL Editor de Supabase, puis "Run"

create table if not exists public.blocked_users (
  phone_key text primary key,
  reason text not null default '',
  created_at timestamptz not null default now()
);

alter table public.blocked_users enable row level security;

drop policy if exists "blocked_users_public_all" on public.blocked_users;
create policy "blocked_users_public_all" on public.blocked_users for all using (true) with check (true);