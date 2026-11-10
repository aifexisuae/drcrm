-- =====================================================================
-- Nemus CRM - core platform schema: tenants, users, roles, permissions
-- Every tenant table carries org_id. RLS is enabled in migration 05.
-- =====================================================================

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 2 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  country text not null default 'AE' check (country ~ '^[A-Z]{2}$'),
  reporting_currency text not null default 'AED' check (reporting_currency ~ '^[A-Z]{3}$'),
  status text not null default 'active' check (status in ('active','suspended')),
  plan text not null default 'pilot',
  require_mfa boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid
);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text,
  created_at timestamptz not null default now()
);

-- Global account admins (SaaS operator). No API access; read only via is_platform_admin().
create table public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Global catalogue of actions a role can be granted. Tenants cannot edit it.
create table public.permissions (
  key text primary key,
  module text not null,
  label text not null,
  description text not null default '',
  sort int not null default 0
);

create table public.roles (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(name) between 2 and 60),
  description text not null default '',
  is_system boolean not null default false,
  created_at timestamptz not null default now(),
  unique (org_id, name),
  unique (org_id, id)
);

create table public.role_permissions (
  role_id uuid not null,
  org_id uuid not null,
  permission_key text not null references public.permissions(key) on delete cascade,
  primary key (role_id, permission_key),
  foreign key (org_id, role_id) references public.roles(org_id, id) on delete cascade
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role_id uuid not null,
  status text not null default 'invited' check (status in ('invited','active','disabled')),
  territory text,
  manager_id uuid references auth.users(id),
  created_at timestamptz not null default now(),
  created_by uuid,
  unique (org_id, user_id),
  unique (org_id, id),
  foreign key (org_id, role_id) references public.roles(org_id, id)
);
create index memberships_user_idx on public.memberships(user_id) where status = 'active';

-- Tenant admin explicitly lets a platform admin view their data for support. Time-boxed, read-only, audited.
create table public.support_access_grants (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  platform_admin_id uuid not null references public.platform_admins(user_id) on delete cascade,
  granted_by uuid not null references auth.users(id),
  reason text not null check (length(reason) >= 5),
  expires_at timestamptz not null check (expires_at > created_at),
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  check (expires_at <= created_at + interval '7 days')
);

-- ---------- permission catalogue ----------
insert into public.permissions (key, module, label, description, sort) values
 ('dashboard.view','Dashboard','View dashboard','See KPIs and summaries',10),
 ('org.view','Organisation','View organisation','See organisation profile',20),
 ('org.manage','Organisation','Manage organisation','Edit organisation name, currency and MFA policy',21),
 ('users.view','Users','View users','See team members',30),
 ('users.manage','Users','Manage users','Invite, change role, disable users',31),
 ('roles.view','Roles','View roles','See roles and their permissions',40),
 ('roles.manage','Roles','Manage roles','Create roles and choose their permissions',41),
 ('audit.view','Audit','View audit log','Read the immutable activity log',50),
 ('support.grant','Support','Grant support access','Allow the platform team time-boxed read-only access',51),
 ('data.scope_all','Data scope','See all territories','Without this, users see only doctors assigned to them as MR or ASM',55),
 ('doctors.view','Doctors','View doctors','',60),
 ('doctors.manage','Doctors','Manage doctors','Create and edit doctor records',61),
 ('pharmacies.view','Pharmacies','View pharmacies','',70),
 ('pharmacies.manage','Pharmacies','Manage pharmacies','Create pharmacies and propose doctor mappings',71),
 ('mappings.approve','Pharmacies','Approve pharmacy-doctor mappings','Second-person approval of mappings',72),
 ('distributors.view','Distributors','View distributors','',80),
 ('distributors.manage','Distributors','Manage distributors','',81),
 ('commitments.view','Commitments','View commitments','',90),
 ('commitments.manage','Commitments','Manage commitments','Propose a percentage and period',91),
 ('commitments.approve','Commitments','Approve commitments','Second-person approval',92),
 ('advances.view','Advances','View advances','',100),
 ('advances.manage','Advances','Record advances','',101),
 ('advances.approve','Advances','Approve advances','',102),
 ('rules.view','Business rules','View business rules','',110),
 ('rules.manage','Business rules','Propose business rules','Business base, tax and credit note treatment',111),
 ('rules.approve','Business rules','Approve business rules','',112),
 ('compliance.view','Compliance','View country rule packs','',120),
 ('compliance.manage','Compliance','Manage country rule packs','',121),
 ('compliance.approve','Compliance','Approve country rule packs','Releases payments for a country',122),
 ('statements.view','Statements','View distributor statements','',130),
 ('statements.upload','Statements','Upload distributor statements','',131),
 ('exceptions.view','Exceptions','View exception queue','',140),
 ('exceptions.resolve','Exceptions','Resolve exceptions','Map unmatched pharmacies and resolve conflicts',141),
 ('settlements.view','Settlements','View settlements','',150),
 ('settlements.calculate','Settlements','Calculate settlements','Create and recalculate drafts',151),
 ('settlements.verify_asm','Settlements','Verify as ASM','',152),
 ('settlements.verify_mr','Settlements','Verify as MR','',153),
 ('settlements.approve','Settlements','Approve settlements','Final approval',154),
 ('settlements.authorise_payment','Settlements','Authorise payment','',155),
 ('settlements.record_payment','Settlements','Record payment','Enter payment reference and acknowledgement',156),
 ('reports.export','Reports','Export reports','',160),
 ('ai.view','AI','View AI settings','',170),
 ('ai.manage','AI','Manage AI models and keys','',171),
 ('ai.use','AI','Use AI features','',172);
