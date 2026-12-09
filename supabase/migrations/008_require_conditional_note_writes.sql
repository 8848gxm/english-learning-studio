-- Old clients must stop writing notes directly. Deploy only after backups and
-- upgrading every device. The function derives user_id from auth.uid(), uses a
-- fixed search_path, and applies that identity to every write.
alter function public.write_study_note_if_unchanged(text,text,timestamptz,boolean,text,timestamptz) security definer;
revoke insert, update on table public.study_notes from authenticated, public;
revoke insert (id,user_id,unit_id,body,updated_at), update (id,user_id,unit_id,body,updated_at) on table public.study_notes from authenticated, public;
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    revoke insert, update on table public.study_notes from anon;
    revoke insert (id,user_id,unit_id,body,updated_at), update (id,user_id,unit_id,body,updated_at) on table public.study_notes from anon;
  end if;
end;
$$;
revoke all on function public.write_study_note_if_unchanged(text,text,timestamptz,boolean,text,timestamptz) from public;
grant execute on function public.write_study_note_if_unchanged(text,text,timestamptz,boolean,text,timestamptz) to authenticated;
