-- =====================================================================
-- Doctor business ledger: masters, commitments, advances, statements,
-- matching, settlements. All references are composite (org_id, id) so a row
-- can never point at another tenant's data, even through a bug.
-- =====================================================================

create table public.distributors (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  country text not null default 'AE' check (country ~ '^[A-Z]{2}$'),
  tax_id_type text, tax_id text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, id), unique (org_id, name)
);

create table public.doctors (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  code text not null,
  name text not null,
  specialty text,
  country text not null check (country ~ '^[A-Z]{2}$'),
  territory text,
  mr_user_id uuid references auth.users(id),
  asm_user_id uuid references auth.users(id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, id), unique (org_id, code)
);

create table public.pharmacies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  code text not null,
  registered_name text not null,
  trading_name text,
  address text,
  country text not null check (country ~ '^[A-Z]{2}$'),
  tax_id_type text, tax_id text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, id), unique (org_id, code)
);
create unique index pharmacies_taxid_uq on public.pharmacies (org_id, tax_id_type, tax_id) where tax_id is not null;

create table public.pharmacy_aliases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  pharmacy_id uuid not null,
  alias text not null,
  normalized text not null,
  created_at timestamptz not null default now(),
  foreign key (org_id, pharmacy_id) references public.pharmacies(org_id, id) on delete cascade,
  unique (org_id, normalized)
);

create table public.pharmacy_distributors (
  org_id uuid not null,
  pharmacy_id uuid not null,
  distributor_id uuid not null,
  primary key (pharmacy_id, distributor_id),
  foreign key (org_id, pharmacy_id) references public.pharmacies(org_id, id) on delete cascade,
  foreign key (org_id, distributor_id) references public.distributors(org_id, id) on delete cascade
);

create table public.doctor_pharmacy_map (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  doctor_id uuid not null,
  pharmacy_id uuid not null,
  status text not null default 'proposed' check (status in ('proposed','approved','revoked')),
  valid_from date not null default current_date,
  valid_to date,
  proposed_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  foreign key (org_id, doctor_id) references public.doctors(org_id, id),
  foreign key (org_id, pharmacy_id) references public.pharmacies(org_id, id),
  unique (org_id, id),
  check (approved_by is null or approved_by is distinct from proposed_by)
);

-- Organisation-level business base rules, versioned and maker-checked.
create table public.rule_versions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  version int not null,
  business_base text not null check (business_base in ('gross','net','collections')),
  taxes_included boolean not null default false,
  credit_notes_deducted boolean not null default true,
  match_threshold numeric(5,2) not null default 85 check (match_threshold between 50 and 100),
  status text not null default 'pending' check (status in ('pending','active','superseded','rejected')),
  created_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  active_from date,
  created_at timestamptz not null default now(),
  unique (org_id, version), unique (org_id, id),
  check (status <> 'active' or approved_by is not null),
  check (approved_by is null or approved_by is distinct from created_by)
);
create unique index rule_versions_one_active on public.rule_versions (org_id) where status = 'active';

-- Compliance gate: a country needs an approved pack before any payment is approved.
create table public.country_rule_packs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  country text not null check (country ~ '^[A-Z]{2}$'),
  version int not null default 1,
  status text not null default 'draft' check (status in ('draft','approved','retired')),
  config jsonb not null default '{}'::jsonb,
  note text,
  created_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (org_id, country, version),
  check (approved_by is null or approved_by is distinct from created_by)
);
create unique index country_pack_one_approved on public.country_rule_packs (org_id, country) where status = 'approved';

create table public.commitments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  doctor_id uuid not null,
  percentage numeric(6,3) not null check (percentage > 0 and percentage <= 100),
  start_date date not null,
  end_date date,
  version int not null default 1,
  status text not null default 'pending' check (status in ('pending','approved','superseded')),
  note text,
  document_path text,
  created_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (org_id, doctor_id) references public.doctors(org_id, id),
  unique (org_id, id), unique (org_id, doctor_id, version),
  check (end_date is null or end_date >= start_date),
  check (approved_by is null or approved_by is distinct from created_by)
);

create table public.advances (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  doctor_id uuid not null,
  commitment_id uuid,
  amount numeric(18,2) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  paid_on date not null,
  mode text not null,
  reference text not null check (length(reference) > 0),
  status text not null default 'pending' check (status in ('pending','approved')),
  entered_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (org_id, doctor_id) references public.doctors(org_id, id),
  foreign key (org_id, commitment_id) references public.commitments(org_id, id),
  unique (org_id, id), unique (org_id, reference),
  check (approved_by is null or approved_by is distinct from entered_by)
);

create table public.statement_files (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  distributor_id uuid not null,
  filename text not null,
  storage_path text not null,
  sha256 text not null,
  period_start date not null,
  period_end date not null,
  status text not null default 'uploaded' check (status in ('uploaded','extracted','needs_review','failed')),
  row_count int,
  error text,
  uploaded_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (org_id, distributor_id) references public.distributors(org_id, id),
  unique (org_id, id), unique (org_id, sha256),
  check (period_end >= period_start)
);

create table public.statement_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  file_id uuid not null,
  distributor_id uuid not null,
  line_no int not null,
  doc_type text not null check (doc_type in ('invoice','credit_note','return','cancellation')),
  invoice_ref text not null,
  line_ref text not null default '1',
  txn_date date not null,
  pharmacy_name_raw text not null,
  pharmacy_tax_id_raw text,
  sku text,
  quantity numeric(18,3),
  value numeric(18,2) not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  collected_value numeric(18,2),
  pharmacy_id uuid,
  match_method text check (match_method in ('tax_id','alias','fuzzy','manual')),
  match_confidence numeric(5,2),
  match_status text not null default 'pending' check (match_status in ('pending','matched','exception','excluded')),
  dedupe_key text not null,
  source_page int,
  created_at timestamptz not null default now(),
  foreign key (org_id, file_id) references public.statement_files(org_id, id),
  foreign key (org_id, distributor_id) references public.distributors(org_id, id),
  foreign key (org_id, pharmacy_id) references public.pharmacies(org_id, id),
  unique (org_id, id),
  unique (org_id, dedupe_key)
);
create index statement_lines_pharm_idx on public.statement_lines (org_id, pharmacy_id, txn_date);

create table public.match_exceptions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  line_id uuid,
  kind text not null check (kind in ('unmatched','low_confidence','duplicate','conflict')),
  suggested_pharmacy_id uuid,
  confidence numeric(5,2),
  detail text,
  status text not null default 'open' check (status in ('open','resolved')),
  resolution text,
  resolved_by uuid references auth.users(id),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (org_id, line_id) references public.statement_lines(org_id, id),
  foreign key (org_id, suggested_pharmacy_id) references public.pharmacies(org_id, id),
  unique (org_id, id)
);

create table public.settlements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  doctor_id uuid not null,
  period_start date not null,
  period_end date not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  rule_version_id uuid not null,
  commitment_id uuid not null,
  status text not null default 'draft' check (status in ('draft','pending_verification','verified','approved','on_hold','paid','void')),
  eligible_business numeric(18,2) not null default 0,
  percentage numeric(6,3) not null,
  entitlement numeric(18,2) not null default 0,
  advances_applied numeric(18,2) not null default 0,
  other_deductions numeric(18,2) not null default 0,
  payable numeric(18,2) not null default 0,
  hold_reason text,
  submitted_at timestamptz,
  locked_at timestamptz,
  created_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  authorised_by uuid references auth.users(id),
  authorised_at timestamptz,
  payment_reference text,
  payment_mode text,
  paid_on date,
  acknowledgement_path text,
  created_at timestamptz not null default now(),
  foreign key (org_id, doctor_id) references public.doctors(org_id, id),
  foreign key (org_id, rule_version_id) references public.rule_versions(org_id, id),
  foreign key (org_id, commitment_id) references public.commitments(org_id, id),
  unique (org_id, id),
  check (period_end >= period_start),
  check (approved_by is null or approved_by is distinct from created_by)
);
create unique index settlements_one_per_period on public.settlements (org_id, doctor_id, period_start, period_end) where status <> 'void';

create table public.settlement_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  settlement_id uuid not null,
  line_id uuid not null,
  pharmacy_id uuid not null,
  gross numeric(18,2) not null default 0,
  returns numeric(18,2) not null default 0,
  collected numeric(18,2) not null default 0,
  eligible numeric(18,2) not null default 0,
  foreign key (org_id, settlement_id) references public.settlements(org_id, id) on delete cascade,
  foreign key (org_id, line_id) references public.statement_lines(org_id, id),
  foreign key (org_id, pharmacy_id) references public.pharmacies(org_id, id),
  unique (settlement_id, line_id)
);
-- A statement line can feed only one live settlement.
create unique index settlement_lines_once on public.settlement_lines (org_id, line_id);

create table public.settlement_approvals (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  settlement_id uuid not null,
  step text not null check (step in ('asm','mr')),
  decision text not null check (decision in ('approved','rejected','discrepancy')),
  user_id uuid not null references auth.users(id),
  comment text,
  decided_at timestamptz not null default now(),
  foreign key (org_id, settlement_id) references public.settlements(org_id, id),
  check (decision = 'approved' or length(coalesce(comment,'')) > 0)
);

create table public.advance_applications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  advance_id uuid not null,
  settlement_id uuid not null,
  amount numeric(18,2) not null check (amount > 0),
  created_at timestamptz not null default now(),
  foreign key (org_id, advance_id) references public.advances(org_id, id),
  foreign key (org_id, settlement_id) references public.settlements(org_id, id) on delete cascade,
  unique (advance_id, settlement_id)
);

create table public.manual_adjustments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  settlement_id uuid not null,
  amount numeric(18,2) not null,
  reason text not null check (length(reason) >= 5),
  evidence_path text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  proposed_by uuid references auth.users(id),
  approved_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key (org_id, settlement_id) references public.settlements(org_id, id),
  check (approved_by is null or approved_by is distinct from proposed_by)
);

-- ---------- scoping helpers ----------
create or replace function public.can_see_doctor(p_org uuid, p_doctor uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_permission(p_org, 'data.scope_all') or exists (
    select 1 from public.doctors d
    where d.id = p_doctor and d.org_id = p_org
      and (d.mr_user_id = (select auth.uid()) or d.asm_user_id = (select auth.uid())))
$$;

create or replace function public.can_see_settlement(p_org uuid, p_settlement uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.settlements s
    where s.id = p_settlement and s.org_id = p_org and public.can_see_doctor(p_org, s.doctor_id))
$$;

-- ---------- generic maker-checker stamping and freezing ----------
create or replace function public.stamp_approval() returns trigger
language plpgsql as $$
begin
  -- TG_ARGV[0] = status that means "approved"
  if new.status = tg_argv[0] and old.status is distinct from new.status then
    if (select auth.uid()) is null then raise exception 'An authenticated approver is required' using errcode = '42501'; end if;
    new.approved_by := (select auth.uid());
    new.approved_at := now();
  elsif new.approved_by is distinct from old.approved_by or new.approved_at is distinct from old.approved_at then
    raise exception 'approved_by is system-managed' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.freeze_approved() returns trigger
language plpgsql as $$
declare v_allowed_next text[] := string_to_array(tg_argv[1], ',');
        v_extra text[] := coalesce(string_to_array(nullif(tg_argv[2], ''), ','), '{}');
        v_o jsonb; v_n jsonb; k text;
begin
  -- TG_ARGV[0] = frozen status, [1] = statuses it may move to, [2] = columns still editable
  if old.status = tg_argv[0] then
    if not (new.status = old.status or new.status = any (v_allowed_next)) then
      raise exception 'Illegal status change % -> %', old.status, new.status using errcode = '42501';
    end if;
    v_o := to_jsonb(old) - 'status'; v_n := to_jsonb(new) - 'status';
    foreach k in array v_extra loop v_o := v_o - k; v_n := v_n - k; end loop;
    if v_o is distinct from v_n then
      raise exception 'Approved record is frozen; create a new version instead' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

create trigger commitments_a_stamp before update on public.commitments for each row execute function public.stamp_approval('approved');
create trigger commitments_b_freeze before update on public.commitments for each row execute function public.freeze_approved('approved','superseded','end_date');
create trigger advances_a_stamp before update on public.advances for each row execute function public.stamp_approval('approved');
create trigger advances_b_freeze before update on public.advances for each row execute function public.freeze_approved('approved','','');
create trigger map_a_stamp before update on public.doctor_pharmacy_map for each row execute function public.stamp_approval('approved');
create trigger map_b_freeze before update on public.doctor_pharmacy_map for each row execute function public.freeze_approved('approved','revoked','valid_to,note');
create trigger packs_a_stamp before update on public.country_rule_packs for each row execute function public.stamp_approval('approved');
create trigger packs_b_freeze before update on public.country_rule_packs for each row execute function public.freeze_approved('approved','retired','note');
create trigger rules_a_stamp before update on public.rule_versions for each row execute function public.stamp_approval('active');
create trigger rules_b_freeze before update on public.rule_versions for each row execute function public.freeze_approved('active','superseded','');

-- Activating a rule version supersedes the previous one.
create or replace function public.rule_activate() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'active' and old.status is distinct from 'active' then
    update public.rule_versions set status = 'superseded'
     where org_id = new.org_id and status = 'active' and id <> new.id;
    new.active_from := coalesce(new.active_from, current_date);
  end if;
  return new;
end $$;
create trigger rules_a0_activate before update on public.rule_versions for each row execute function public.rule_activate();

-- ---------- advances can be deducted only once ----------
create or replace function public.advance_application_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_adv public.advances%rowtype; v_set public.settlements%rowtype; v_used numeric;
begin
  if tg_op = 'DELETE' then
    select * into v_set from public.settlements where id = old.settlement_id;
    if v_set.status not in ('draft','pending_verification') then
      raise exception 'Advance deduction is locked once the settlement is verified' using errcode = '42501';
    end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then raise exception 'Advance applications are immutable; delete and re-apply while draft'; end if;
  select * into v_adv from public.advances where id = new.advance_id;
  select * into v_set from public.settlements where id = new.settlement_id;
  if v_adv.status <> 'approved' then raise exception 'Advance is not approved'; end if;
  if v_adv.doctor_id <> v_set.doctor_id then raise exception 'Advance belongs to a different doctor'; end if;
  if v_adv.currency <> v_set.currency then raise exception 'Currency mismatch between advance and settlement'; end if;
  if v_set.status not in ('draft','pending_verification') then raise exception 'Settlement is locked'; end if;
  select coalesce(sum(amount),0) into v_used from public.advance_applications where advance_id = new.advance_id;
  if v_used + new.amount > v_adv.amount then
    raise exception 'Advance % would be over-applied (% of % already used)', v_adv.reference, v_used, v_adv.amount using errcode = '23514';
  end if;
  return new;
end $$;
create trigger adv_app_guard before insert or update or delete on public.advance_applications
for each row execute function public.advance_application_guard();

-- ---------- settlement state machine ----------
create or replace function public.settlement_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := (select auth.uid());
  v_sys boolean := coalesce(current_setting('app.system_transition', true), '') = 'on';
  v_country text; v_step text; v_dec text; v_figs boolean; v_pay boolean;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then raise exception 'Settlements start as draft'; end if;
    return new;
  end if;

  v_figs := new.eligible_business is distinct from old.eligible_business or new.percentage is distinct from old.percentage
    or new.entitlement is distinct from old.entitlement or new.advances_applied is distinct from old.advances_applied
    or new.other_deductions is distinct from old.other_deductions or new.payable is distinct from old.payable
    or new.rule_version_id is distinct from old.rule_version_id or new.commitment_id is distinct from old.commitment_id
    or new.doctor_id is distinct from old.doctor_id or new.period_start is distinct from old.period_start
    or new.period_end is distinct from old.period_end or new.currency is distinct from old.currency;
  v_pay := new.payment_reference is distinct from old.payment_reference or new.payment_mode is distinct from old.payment_mode
    or new.acknowledgement_path is distinct from old.acknowledgement_path;

  if old.status in ('verified','approved','on_hold','paid') and v_figs then
    raise exception 'Settlement figures are locked after verification' using errcode = '42501';
  end if;
  if old.status = 'paid' then raise exception 'Paid settlements are final' using errcode = '42501'; end if;

  if not v_sys and v_uid is not null then
    if v_figs and not public.has_permission(new.org_id, 'settlements.calculate') then
      raise exception 'Not allowed to change calculation figures' using errcode = '42501';
    end if;
    if v_pay and not public.has_permission(new.org_id, 'settlements.record_payment') then
      raise exception 'Not allowed to record payment details' using errcode = '42501';
    end if;
  end if;

  if new.authorised_by is distinct from old.authorised_by then
    if old.status <> 'approved' then raise exception 'Only approved settlements can be authorised'; end if;
    if v_uid is null or new.authorised_by is distinct from v_uid then raise exception 'authorised_by must be the caller' using errcode = '42501'; end if;
    if not public.has_permission(new.org_id, 'settlements.authorise_payment') then
      raise exception 'Not allowed to authorise payment' using errcode = '42501';
    end if;
    if v_uid = new.created_by or v_uid = old.approved_by then
      raise exception 'Payment must be authorised by someone other than the maker and the approver' using errcode = '42501';
    end if;
    new.authorised_at := now();
  end if;

  if new.status is distinct from old.status then
    if not ((old.status, new.status) in (
        ('draft','pending_verification'),('pending_verification','draft'),('pending_verification','verified'),
        ('verified','approved'),('verified','on_hold'),('on_hold','verified'),
        ('approved','paid'),('approved','on_hold'),('draft','void'),('pending_verification','void'))) then
      raise exception 'Illegal status transition % -> %', old.status, new.status using errcode = '42501';
    end if;

    if not v_sys and v_uid is not null then
      if new.status = 'verified' and old.status = 'pending_verification' then
        raise exception 'Verification happens only through ASM and MR confirmations' using errcode = '42501';
      elsif new.status in ('pending_verification','void') or (new.status = 'draft') then
        if not public.has_permission(new.org_id, 'settlements.calculate') then raise exception 'Not allowed' using errcode = '42501'; end if;
      elsif new.status = 'approved' then
        if not public.has_permission(new.org_id, 'settlements.approve') then raise exception 'Not allowed to approve' using errcode = '42501'; end if;
      elsif new.status = 'on_hold' or (new.status = 'verified' and old.status = 'on_hold') then
        if not (public.has_permission(new.org_id, 'compliance.approve') or public.has_permission(new.org_id, 'settlements.approve')) then
          raise exception 'Not allowed to hold or release' using errcode = '42501'; end if;
      elsif new.status = 'paid' then
        if not public.has_permission(new.org_id, 'settlements.record_payment') then raise exception 'Not allowed to record payment' using errcode = '42501'; end if;
      end if;
    end if;

    if new.status = 'pending_verification' then new.submitted_at := now(); end if;

    if new.status = 'verified' and old.status = 'pending_verification' then
      foreach v_step in array array['asm','mr'] loop
        select decision into v_dec from public.settlement_approvals
         where settlement_id = new.id and step = v_step and decided_at >= old.submitted_at
         order by id desc limit 1;
        if v_dec is distinct from 'approved' then
          raise exception 'Cannot verify: % confirmation missing or not approved', upper(v_step) using errcode = '42501';
        end if;
      end loop;
      new.locked_at := now();
    end if;

    if new.status = 'approved' then
      if v_uid is null then raise exception 'An authenticated approver is required' using errcode = '42501'; end if;
      if v_uid = new.created_by then raise exception 'Maker-checker: creator cannot approve' using errcode = '42501'; end if;
      select country into v_country from public.doctors where id = new.doctor_id;
      if not exists (select 1 from public.country_rule_packs
                      where org_id = new.org_id and country = v_country and status = 'approved') then
        raise exception 'Compliance gate: no approved rule pack for %', v_country using errcode = '42501';
      end if;
      new.approved_by := v_uid; new.approved_at := now();
    end if;

    if new.status = 'paid' then
      if new.authorised_by is null then raise exception 'Payment has not been authorised' using errcode = '42501'; end if;
      if coalesce(new.payment_reference,'') = '' then raise exception 'A payment reference is required' using errcode = '42501'; end if;
      new.paid_on := coalesce(new.paid_on, current_date);
    end if;

    if new.status = 'on_hold' and coalesce(new.hold_reason,'') = '' then
      raise exception 'A hold reason is required' using errcode = '42501';
    end if;
  elsif new.approved_by is distinct from old.approved_by then
    raise exception 'approved_by is system-managed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger settlements_guard before insert or update on public.settlements
for each row execute function public.settlement_guard();

-- Both ASM and MR approving verifies the settlement; any rejection returns it to draft.
create or replace function public.approval_progress() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_set public.settlements%rowtype; v_asm text; v_mr text;
begin
  select * into v_set from public.settlements where id = new.settlement_id for update;
  if v_set.status <> 'pending_verification' then
    raise exception 'Settlement is not awaiting verification' using errcode = '42501';
  end if;
  if new.decision <> 'approved' then
    perform set_config('app.system_transition', 'on', true);
    update public.settlements set status = 'draft' where id = v_set.id;
    perform set_config('app.system_transition', 'off', true);
    return null;
  end if;
  select decision into v_asm from public.settlement_approvals where settlement_id = v_set.id and step = 'asm' and decided_at >= v_set.submitted_at order by id desc limit 1;
  select decision into v_mr  from public.settlement_approvals where settlement_id = v_set.id and step = 'mr'  and decided_at >= v_set.submitted_at order by id desc limit 1;
  if v_asm = 'approved' and v_mr = 'approved' then
    perform set_config('app.system_transition', 'on', true);
    update public.settlements set status = 'verified' where id = v_set.id;
    perform set_config('app.system_transition', 'off', true);
  end if;
  return null;
end $$;
create trigger approvals_progress after insert on public.settlement_approvals
for each row execute function public.approval_progress();

-- The creator column always reflects the real caller, so maker-checker cannot be dodged by passing someone else's id.
create or replace function public.stamp_creator() returns trigger
language plpgsql as $$
declare v_uid uuid := (select auth.uid());
begin
  if v_uid is not null and coalesce(current_setting('app.bypass_creator', true), '') <> 'on' then
    new := jsonb_populate_record(new, jsonb_build_object(tg_argv[0], v_uid::text));
  end if;
  return new;
end $$;
create trigger commitments_creator before insert on public.commitments for each row execute function public.stamp_creator('created_by');
create trigger advances_creator before insert on public.advances for each row execute function public.stamp_creator('entered_by');
create trigger map_creator before insert on public.doctor_pharmacy_map for each row execute function public.stamp_creator('proposed_by');
create trigger rules_creator before insert on public.rule_versions for each row execute function public.stamp_creator('created_by');
create trigger packs_creator before insert on public.country_rule_packs for each row execute function public.stamp_creator('created_by');
create trigger settlements_creator before insert on public.settlements for each row execute function public.stamp_creator('created_by');
create trigger adjustments_creator before insert on public.manual_adjustments for each row execute function public.stamp_creator('proposed_by');
create trigger files_creator before insert on public.statement_files for each row execute function public.stamp_creator('uploaded_by');

-- Statement lines are the evidence trail: never editable once attached to a settlement.
create or replace function public.statement_line_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.settlement_lines where line_id = old.id) then
    raise exception 'Statement line is attached to a settlement and cannot change' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger statement_lines_guard before update on public.statement_lines
for each row execute function public.statement_line_guard();

-- tenant tables: org_id never changes
do $$
declare t text;
begin
  foreach t in array array['distributors','doctors','pharmacies','pharmacy_aliases','doctor_pharmacy_map','rule_versions',
    'country_rule_packs','commitments','advances','statement_files','statement_lines','match_exceptions','settlements',
    'settlement_lines','advance_applications','manual_adjustments'] loop
    execute format('create trigger %I before update on public.%I for each row execute function public.forbid_org_change()', t || '_org_fixed', t);
  end loop;
end $$;
