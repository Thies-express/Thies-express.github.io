-- v1.8 : statut des annonces (dispo / vendu)
alter table public.ads add column if not exists status text default 'dispo';