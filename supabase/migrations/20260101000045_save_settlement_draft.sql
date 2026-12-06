-- Saving or recalculating a settlement draft is now one transaction.
-- Before, the app deleted the old advance applications and lines, updated the header, then inserted the new lines in batches, as separate calls:
-- a failure part way left an empty or half-written settlement. This function does the whole replace together, so any failure rolls everything back
-- and the previous calculation survives. It runs as the signed-in user (security invoker), so row-level security and the settlement state machine still apply.
-- Additive: nothing is changed or dropped. Run migrations 1 to 44 first.

create or replace function public.save_settlement_draft(
  p_org uuid, p_settlement uuid, p_doctor uuid, p_start date, p_end date,
  p_header jsonb, p_lines jsonb, p_advances jsonb
) returns uuid
language plpgsql security invoker set search_path = public as $$
declare
  v_id uuid;
  v_status text;
  v_n bigint;
begin
  if p_settlement is null then
    insert into settlements (org_id, doctor_id, period_start, period_end, currency, rule_version_id, commitment_id, percentage,
                             eligible_business, entitlement, advances_applied, other_deductions, payable)
    values (p_org, p_doctor, p_start, p_end, p_header->>'currency', (p_header->>'rule_version_id')::uuid, (p_header->>'commitment_id')::uuid,
            (p_header->>'percentage')::numeric, (p_header->>'eligible_business')::numeric, (p_header->>'entitlement')::numeric,
            (p_header->>'advances_applied')::numeric, (p_header->>'other_deductions')::numeric, (p_header->>'payable')::numeric)
    returning id into v_id;
  else
    -- Lock the draft and check it is still a draft, so two edits or a status change cannot mix.
    select status into v_status from settlements where id = p_settlement and org_id = p_org for update;
    if not found then raise exception 'Settlement not found'; end if;
    if v_status <> 'draft' then raise exception 'Only a draft settlement can be recalculated; this one is %', v_status using errcode = '42501'; end if;
    delete from advance_applications where settlement_id = p_settlement and org_id = p_org;
    delete from settlement_lines where settlement_id = p_settlement and org_id = p_org;
    update settlements set
      rule_version_id = (p_header->>'rule_version_id')::uuid, commitment_id = (p_header->>'commitment_id')::uuid, currency = p_header->>'currency',
      percentage = (p_header->>'percentage')::numeric, eligible_business = (p_header->>'eligible_business')::numeric,
      entitlement = (p_header->>'entitlement')::numeric, advances_applied = (p_header->>'advances_applied')::numeric,
      other_deductions = (p_header->>'other_deductions')::numeric, payable = (p_header->>'payable')::numeric
    where id = p_settlement and org_id = p_org and status = 'draft';
    get diagnostics v_n = row_count;
    if v_n <> 1 then raise exception 'The settlement could not be updated; nothing was changed'; end if;
    v_id := p_settlement;
  end if;

  insert into settlement_lines (org_id, settlement_id, line_id, pharmacy_id, gross, returns, collected, eligible)
  select p_org, v_id, x.line_id, x.pharmacy_id, coalesce(x.gross, 0), coalesce(x.returns, 0), coalesce(x.collected, 0), coalesce(x.eligible, 0)
  from jsonb_to_recordset(coalesce(p_lines, '[]'::jsonb)) as x(line_id uuid, pharmacy_id uuid, gross numeric, returns numeric, collected numeric, eligible numeric);

  insert into advance_applications (org_id, settlement_id, advance_id, amount)
  select p_org, v_id, x.advance_id, x.amount
  from jsonb_to_recordset(coalesce(p_advances, '[]'::jsonb)) as x(advance_id uuid, amount numeric);

  return v_id;
end $$;

revoke all on function public.save_settlement_draft(uuid, uuid, uuid, date, date, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.save_settlement_draft(uuid, uuid, uuid, date, date, jsonb, jsonb, jsonb) to authenticated;
