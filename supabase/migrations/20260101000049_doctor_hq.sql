-- Adds HQ / City to doctors. Additive: one new nullable column, nothing existing changes.
-- Territory and HQ / City are now required when a doctor is added, edited or bulk imported (enforced in the app).
-- The column stays nullable in the database so existing doctors are not touched; they show "HQ missing" until someone fills it in.
alter table public.doctors add column if not exists hq text check (hq is null or length(hq) <= 120);
