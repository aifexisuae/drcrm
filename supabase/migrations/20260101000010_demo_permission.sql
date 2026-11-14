-- Guided demo: its own permission so an Org Admin chooses which roles may open it (Roles & permissions).
insert into public.permissions (key, module, label, description, sort) values
 ('demo.view','AI','Watch the guided demo','Narrated sample walkthrough of the whole settlement process',173)
on conflict (key) do nothing;

-- Existing organisations: Org Admin gets it. Any other role is granted by the admin on the Roles page.
insert into public.role_permissions (role_id, org_id, permission_key)
select r.id, r.org_id, 'demo.view' from public.roles r where r.name = 'Org Admin'
on conflict do nothing;
