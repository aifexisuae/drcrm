-- Import agent: a rule may leave the distributor open ("detect from the file"), and distributors can carry other names the statements print.
alter table public.agent_rules alter column distributor_id drop not null;
alter table public.distributors add column if not exists aliases text[] not null default '{}';
