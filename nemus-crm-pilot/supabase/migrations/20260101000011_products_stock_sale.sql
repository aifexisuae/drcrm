-- Pilot: product master with dated prices, stock-and-sale statements (sale + free quantity), doctor scheme.

-- ---------- permissions ----------
insert into public.permissions (key, module, label, description, sort) values
 ('products.view','Products','View products','See the product list and prices',175),
 ('products.manage','Products','Manage products','Add products, import price lists, add price versions',176)
on conflict (key) do nothing;

-- Existing organisations: Org Admin and Sales Operations manage; Finance and Compliance view. Others can be granted on the Roles page.
insert into public.role_permissions (role_id, org_id, permission_key)
select r.id, r.org_id, p.key
from public.roles r
join (values ('Org Admin','products.view'),('Org Admin','products.manage'),
             ('Sales Operations','products.view'),('Sales Operations','products.manage'),
             ('Finance Manager','products.view'),('Compliance Officer','products.view')) as p(role_name, key)
  on p.role_name = r.name
on conflict do nothing;

-- ---------- doctor scheme ----------
alter table public.doctors add column if not exists scheme text check (scheme is null or length(scheme) <= 40);

-- ---------- products and price versions ----------
create table public.products (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  code text not null,
  name text not null,
  pack text,
  aliases text[] not null default '{}',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, id), unique (org_id, code)
);

create table public.product_prices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  product_id uuid not null,
  valid_from date not null,
  nrv numeric(18,2) not null check (nrv >= 0),
  ptr numeric(18,2) not null check (ptr >= 0),
  created_at timestamptz not null default now(),
  foreign key (org_id, product_id) references public.products(org_id, id) on delete cascade,
  unique (org_id, id), unique (org_id, product_id, valid_from)
);
create index product_prices_lookup on public.product_prices (org_id, product_id, valid_from desc);

-- ---------- statement type and per-line product data ----------
alter table public.statement_files
  add column if not exists kind text not null default 'invoice' check (kind in ('invoice','stock_sale')),
  add column if not exists value_basis text not null default 'ptr' check (value_basis in ('ptr','nrv'));

alter table public.statement_lines
  add column if not exists product_id uuid,
  add column if not exists free_quantity numeric(18,3),
  add column if not exists ptr_value numeric(18,2),
  add column if not exists nrv_value numeric(18,2);
alter table public.statement_lines
  add constraint statement_lines_product_fk foreign key (org_id, product_id) references public.products(org_id, id);
create index statement_lines_product_idx on public.statement_lines (org_id, product_id) where product_id is not null;

-- ---------- row level security ----------
alter table public.products enable row level security;
alter table public.product_prices enable row level security;
grant select, insert, update on public.products to authenticated;
grant select, insert on public.product_prices to authenticated;
create policy products_select on public.products for select to authenticated using (public.has_permission(org_id, 'products.view'));
create policy products_insert on public.products for insert to authenticated with check (public.has_permission(org_id, 'products.manage'));
create policy products_update on public.products for update to authenticated
  using (public.has_permission(org_id, 'products.manage')) with check (public.has_permission(org_id, 'products.manage'));
create policy product_prices_select on public.product_prices for select to authenticated using (public.has_permission(org_id, 'products.view'));
create policy product_prices_insert on public.product_prices for insert to authenticated with check (public.has_permission(org_id, 'products.manage'));
-- prices are never edited: a new version is added instead, so every past settlement can be re-explained

create trigger products_org_fixed before update on public.products for each row execute function public.forbid_org_change();
create trigger products_zz_audit after insert or update or delete on public.products for each row execute function public.audit_row_change();
create trigger product_prices_zz_audit after insert or update or delete on public.product_prices for each row execute function public.audit_row_change();

-- ---------- new organisations get the same role grants ----------
-- seed_org_roles is wrapped rather than rewritten: the original runs first (Org Admin already receives every permission),
-- then the product permissions are added to the other default roles.
alter function public.seed_org_roles(uuid) rename to seed_org_roles_base;
create or replace function public.seed_org_roles(p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.seed_org_roles_base(p_org);
  perform set_config('app.bypass_escalation', 'on', true);
  insert into public.role_permissions (role_id, org_id, permission_key)
  select r.id, p_org, p.key
  from public.roles r
  join (values ('Sales Operations','products.view'),('Sales Operations','products.manage'),
               ('Finance Manager','products.view'),('Compliance Officer','products.view')) as p(role_name, key)
    on p.role_name = r.name
  where r.org_id = p_org
  on conflict do nothing;
end $$;
revoke execute on function public.seed_org_roles_base(uuid) from public, anon, authenticated;
revoke execute on function public.seed_org_roles(uuid) from public, anon, authenticated;
