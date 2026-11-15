-- Doctor "cleared till" date (months up to it are already settled) and an optional product on a doctor-chemist mapping.
alter table public.doctors add column if not exists cleared_till date;
alter table public.doctor_pharmacy_map add column if not exists product_id uuid;
alter table public.doctor_pharmacy_map drop constraint if exists doctor_pharmacy_map_product_fk;
alter table public.doctor_pharmacy_map
  add constraint doctor_pharmacy_map_product_fk foreign key (org_id, product_id) references public.products(org_id, id);
