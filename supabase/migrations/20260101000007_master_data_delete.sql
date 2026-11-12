-- Allow managers to remove a mistyped alias or a wrong distributor link.
-- Both tables are audited by their own triggers where applicable; nothing else changes.
grant delete on public.pharmacy_aliases, public.pharmacy_distributors to authenticated;

create policy pharmacy_aliases_delete on public.pharmacy_aliases for delete to authenticated
  using (public.has_permission(org_id, 'pharmacies.manage'));
create policy pharmacy_distributors_delete on public.pharmacy_distributors for delete to authenticated
  using (public.has_permission(org_id, 'pharmacies.manage'));
