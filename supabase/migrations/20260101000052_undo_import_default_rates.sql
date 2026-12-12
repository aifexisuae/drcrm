-- Undo of a doctors import also removes the untouched default percentage (version 1, note 'Default rate (system)') those new doctors were given.
-- A doctor whose percentage was changed (or that is used in mappings or statements) is still refused, as before.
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
      delete from public.commitments where org_id = b.org_id and doctor_id = any (b.created_ids) and version = 1 and note = 'Default rate (system)'
        and not exists (select 1 from public.commitments c2 where c2.org_id = b.org_id and c2.doctor_id = commitments.doctor_id and c2.version > 1);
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
    raise exception 'Some of these records are already used elsewhere (for example in mappings or statements, or the percentage was changed), so the import cannot be undone.';
  end;
  update public.import_batches set undone_at = now(), undone_by = auth.uid() where id = p_batch;
  return n;
end $$;
revoke all on function public.undo_import_batch(uuid) from public;
grant execute on function public.undo_import_batch(uuid) to authenticated;
