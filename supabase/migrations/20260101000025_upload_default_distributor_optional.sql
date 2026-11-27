-- A saved upload default may leave the distributor blank: the agent then reads it from the file.
alter table public.user_upload_defaults alter column distributor_id drop not null;
