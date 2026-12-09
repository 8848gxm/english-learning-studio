-- Run after 001–004, before using the updated app on any device.
-- Preserve existing rows while allowing different accounts to restore the same screenshot ID.
begin;
alter table public.study_attachments drop constraint if exists study_attachments_pkey;
alter table public.study_attachments add constraint study_attachments_pkey primary key (user_id, id);
commit;
