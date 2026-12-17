-- Security hardening: the approval-workflow helper functions are for signed-in users only.
-- They were callable by anyone holding the public key (not signed in). Two of them (workflow_rule,
-- workflow_entity, has_workflow_role) do no sign-in check inside and could reveal approval thresholds
-- or an entity's amount and maker to someone who knew its id. Signed-in behaviour is unchanged.

revoke execute on function public.workflow_rule(uuid, text, numeric) from public, anon;
revoke execute on function public.workflow_entity(text, uuid) from public, anon;
revoke execute on function public.has_workflow_role(uuid, uuid, uuid) from public, anon;
revoke execute on function public.workflow_applies(uuid, text, uuid) from public, anon;
revoke execute on function public.workflow_approve_step(uuid, text, uuid) from public, anon;
revoke execute on function public.workflow_approve_many(uuid, text, uuid[]) from public, anon;

grant execute on function public.workflow_rule(uuid, text, numeric) to authenticated;
grant execute on function public.workflow_entity(text, uuid) to authenticated;
grant execute on function public.has_workflow_role(uuid, uuid, uuid) to authenticated;
grant execute on function public.workflow_applies(uuid, text, uuid) to authenticated;
grant execute on function public.workflow_approve_step(uuid, text, uuid) to authenticated;
grant execute on function public.workflow_approve_many(uuid, text, uuid[]) to authenticated;
