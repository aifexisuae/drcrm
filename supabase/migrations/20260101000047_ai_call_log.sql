-- AI call log: tie each AI call to the statement file it was for, and keep a short note of the request and an excerpt of the response.
-- Additive only: every new column is optional, old rows and current behaviour are unchanged.
alter table public.ai_usage add column if not exists file_id uuid;
alter table public.ai_usage add column if not exists request_note text;
alter table public.ai_usage add column if not exists response_excerpt text;
create index if not exists ai_usage_file on public.ai_usage (org_id, file_id, created_at) where file_id is not null;

-- The response excerpt and request note are kept for 30 days, then blanked (the usage row itself stays for cost reporting).
create or replace function public.purge_ai_call_text() returns bigint
language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  update public.ai_usage set request_note = null, response_excerpt = null
   where created_at < now() - interval '30 days' and (request_note is not null or response_excerpt is not null);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.purge_ai_call_text() from public, anon, authenticated;
