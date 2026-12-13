-- Statement read cache: the rows an AI read of a PDF produced, kept by the file's fingerprint.
-- The same file (same fingerprint, distributor and period) is then not sent to the AI again, so it always gives the same rows,
-- even after the statement was deleted and uploaded again. Written only by the application (service role).

create table if not exists public.statement_read_cache (
  org_id          uuid not null references public.organizations(id) on delete cascade,
  sha256          text not null,
  distributor_id  uuid not null,
  period_start    date not null,
  period_end      date not null,
  kind            text not null,
  value_basis     text,
  csv             text not null,
  note            text not null,
  rows            integer not null default 0,
  created_at      timestamptz not null default now(),
  primary key (org_id, sha256, distributor_id, period_start, period_end)
);
alter table public.statement_read_cache enable row level security;
revoke all on public.statement_read_cache from anon, authenticated;
