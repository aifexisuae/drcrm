-- Import history with one-click undo for NEW doctors and NEW HQ / Cities created by a bulk import.
-- Additive: one new table and one function; nothing existing changes. Run after migration 50.
create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('doctors', 'hqs')),
  file_name text not null check (length(file_name) <= 300),
  created_ids uuid[] not null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by uuid,
  unique (org_id, id)
);
create index import_batches_org on public.import_batches (org_id, created_at desc);

alter table public.import_batches enable row level security;
grant select, insert on public.import_batches to authenticated;
create policy import_batches_select on public.import_batches for select to authenticated using (public.has_permission(org_id, 'doctors.manage'));
create policy import_batches_insert on public.import_batches for insert to authenticated with check (public.has_permission(org_id, 'doctors.manage'));
create trigger import_batches_zz_audit after insert or update or delete on public.import_batches for each row execute function public.audit_row_change();

-- Undo: deletes only the records that import created. Refuses (and changes nothing) if any of them is already used elsewhere.
create or replace function public.undo_import_batch(p_batch uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare b public.import_batches; n integer;
begin
  select * into b from public.import_batches where id = p_batch for update;
  if not found then raise exception 'Import not found.'; end if;
  if not public.has_permission(b.org_id, 'doctors.manage') then raise exception 'You do not have permission to undo this import.'; end if;
  if b.undone_at is not null then raise exception 'This import was already undone.'; end if;
  begin
    if b.kind = 'doctors' then
      delete from public.doctors where org_id = b.org_id and id = any (b.created_ids);
    else
      if exists (select 1 from public.hq_cities h join public.doctors d on d.org_id = h.org_id and lower(btrim(d.hq)) = lower(btrim(h.name))
                  where h.org_id = b.org_id and h.id = any (b.created_ids)) then
        raise exception 'Some of these HQ / Cities are already used by doctors, so the import cannot be undone.';
      end if;
      delete from public.hq_cities where org_id = b.org_id and id = any (b.created_ids);
    end if;
    get diagnostics n = row_count;
  exception when foreign_key_violation then
    raise exception 'Some of these records are already used elsewhere (for example in mappings or statements), so the import cannot be undone.';
  end;
  update public.import_batches set undone_at = now(), undone_by = auth.uid() where id = p_batch;
  return n;
end $$;
revoke all on function public.undo_import_batch(uuid) from public;
grant execute on function public.undo_import_batch(uuid) to authenticated;
