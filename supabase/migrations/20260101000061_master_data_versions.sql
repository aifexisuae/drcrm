-- Version number, last-changed time and last-changed-by on master data.
-- The database raises the version by itself whenever a record really changes, so no screen or import can forget to.
-- Screens send the version they loaded; a save from an out-of-date screen is refused instead of silently overwriting.
-- Additive: existing rows start at version 1; nothing else changes.

alter table public.doctors              add column if not exists version int not null default 1, add column if not exists updated_at timestamptz not null default now(), add column if not exists updated_by uuid;
alter table public.pharmacies           add column if not exists version int not null default 1, add column if not exists updated_at timestamptz not null default now(), add column if not exists updated_by uuid;
alter table public.distributors         add column if not exists version int not null default 1, add column if not exists updated_at timestamptz not null default now(), add column if not exists updated_by uuid;
alter table public.products             add column if not exists version int not null default 1, add column if not exists updated_at timestamptz not null default now(), add column if not exists updated_by uuid;
alter table public.hq_cities            add column if not exists version int not null default 1, add column if not exists updated_at timestamptz not null default now(), add column if not exists updated_by uuid;
alter table public.pharmacy_distributors add column if not exists version int not null default 1, add column if not exists updated_at timestamptz not null default now(), add column if not exists updated_by uuid;

create or replace function public.master_version_bump() returns trigger language plpgsql as $$
declare skip text[] := array['version', 'updated_at', 'updated_by'];
begin
  if (to_jsonb(new) - skip) is distinct from (to_jsonb(old) - skip) then
    new.version := old.version + 1;
    new.updated_at := now();
    new.updated_by := auth.uid();
  else
    new.version := old.version; new.updated_at := old.updated_at; new.updated_by := old.updated_by;   -- a save that changes nothing is not a new version
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['doctors', 'pharmacies', 'distributors', 'products', 'hq_cities', 'pharmacy_distributors'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_version_bump', t);
    execute format('create trigger %I before update on public.%I for each row execute function public.master_version_bump()', t || '_version_bump', t);
  end loop;
end $$;
