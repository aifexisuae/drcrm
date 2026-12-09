-- One read-only list of every doctor-chemist link with both names, for the Mappings page (search by either name, filter by status).
-- Additive: a view only, nothing existing changes. security_invoker makes it follow the same row-level security as the tables underneath
-- (people see only the links, doctors and chemists they could already see). Run migrations 1 to 47 first.
create or replace view public.doctor_chemist_links with (security_invoker = true) as
select m.id,
       m.org_id,
       m.doctor_id,
       d.name            as doctor_name,
       d.code            as doctor_code,
       d.territory       as doctor_territory,
       m.pharmacy_id,
       p.registered_name as chemist_name,
       p.trading_name    as chemist_trading_name,
       p.code            as chemist_code,
       p.tax_id          as chemist_tax_id,
       m.product_id,
       pr.name           as product_name,
       m.status,
       m.valid_from,
       m.valid_to,
       m.proposed_by,
       m.approved_by,
       m.note,
       m.created_at
from public.doctor_pharmacy_map m
join public.doctors d    on d.org_id = m.org_id and d.id = m.doctor_id
join public.pharmacies p on p.org_id = m.org_id and p.id = m.pharmacy_id
left join public.products pr on pr.org_id = m.org_id and pr.id = m.product_id;

revoke all on public.doctor_chemist_links from anon;
grant select on public.doctor_chemist_links to authenticated;
