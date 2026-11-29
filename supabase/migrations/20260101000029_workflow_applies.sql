-- Does the organisation's approval rule apply to this record? False when the step is not ticked in Approval workflow, or when the amount is at or below
-- the step's threshold. The app uses it to let a record take effect straight away instead of leaving it waiting for an approval nobody has to give.
create or replace function public.workflow_applies(p_org uuid, p_step text, p_entity uuid) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare e record; r record;
begin
  if (select auth.uid()) is null or not public.is_member(p_org) then raise exception 'not a member' using errcode = '42501'; end if;
  select * into e from public.workflow_entity(p_step, p_entity);
  if e.o_org is distinct from p_org then raise exception 'Not found' using errcode = '42501'; end if;
  select * into r from public.workflow_rule(p_org, p_step, e.o_amount);
  return r.applies;
end $$;
grant execute on function public.workflow_applies(uuid, text, uuid) to authenticated;
