-- Personal screen preferences (starting with the look of the app). One row per person, private to them. Additive.
create table if not exists public.user_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  ui_theme text not null default 'classic' check (ui_theme ~ '^[a-z0-9-]{1,30}$'),
  updated_at timestamptz not null default now()
);
alter table public.user_preferences enable row level security;
revoke all on public.user_preferences from anon, public;
grant select, insert, update on public.user_preferences to authenticated;
grant all on public.user_preferences to service_role;
drop policy if exists user_preferences_own on public.user_preferences;
create policy user_preferences_own on public.user_preferences for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
