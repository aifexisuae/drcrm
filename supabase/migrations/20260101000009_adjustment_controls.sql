-- Manual adjustments: the approver is stamped by the database (cannot be spoofed), approved rows are frozen,
-- and adjustments can only be proposed against a draft settlement.
alter table public.manual_adjustments add column if not exists approved_at timestamptz;

create trigger adjustments_a_stamp before update on public.manual_adjustments
  for each row execute function public.stamp_approval('approved');
create trigger adjustments_b_freeze before update on public.manual_adjustments
  for each row execute function public.freeze_approved('approved','','');

create or replace function public.adjustment_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  select status into v_status from public.settlements where id = new.settlement_id;
  if v_status is distinct from 'draft' then
    raise exception 'Adjustments can only be proposed while the settlement is a draft' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger adjustments_draft_only before insert on public.manual_adjustments
  for each row execute function public.adjustment_guard();

-- PDF statements are converted to a reviewable CSV; keep a pointer to the untouched original.
alter table public.statement_files add column if not exists original_path text;
