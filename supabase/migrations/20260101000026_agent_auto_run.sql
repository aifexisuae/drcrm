-- One switch for the automatic daily check of the import agent, per organisation. On by default, as before.
alter table public.organizations add column if not exists agent_auto boolean not null default true;

-- Let the switch be audited.
create or replace function public.log_event(p_org uuid, p_action text, p_entity text, p_entity_id text, p_details jsonb default '{}')
returns bigint language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(p_org) then raise exception 'not a member' using errcode = '42501'; end if;
  if not (p_action in ('login','logout','export','download','view_sensitive','ai_call','mfa_enrolled',
                       'demo.viewed','statement.pdf_read','user.invited','role.permissions_changed',
                       'ai.settings_changed','ai.model_added','ai.key_rotated',
                       'agent.secret_changed','agent.run_now','agent.item_action','agent.webhook_token_created',
                       'agent.run_all_now','agent.cleared_and_rerun','agent.auto_run_changed',
                       'statement.cleared','statement.deleted','statement.matches_applied',
                       'exception.bulk_excluded','floating.rechecked','floating.moved_from_exceptions')
          or p_action like 'ai.assistant\_%') then
    raise exception 'unsupported event %', p_action;
  end if;
  return public.audit_write(p_org, p_action, p_entity, p_entity_id, p_details);
end $$;
