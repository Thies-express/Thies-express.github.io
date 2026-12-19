-- v1.8 : statut des annonces (dispo / vendu)
alter table public.ads add column if not exists status text default 'dispo';

-- v1.8 : autoriser modification/suppression d'annonces pour le site (clé anon)
drop policy if exists ads_anon_update on public.ads;
create policy ads_anon_update on public.ads for update using (true) with check (true);
drop policy if exists ads_anon_delete on public.ads;
create policy ads_anon_delete on public.ads for delete using (true);