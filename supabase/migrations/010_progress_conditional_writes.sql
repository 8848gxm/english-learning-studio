-- Upgrade all devices and back up pending work before applying: old clients
-- will no longer be able to write progress directly.
create or replace function public.write_unit_progress_if_unchanged(
  p_unit_id text, p_percent integer, p_page integer, p_last_studied timestamptz,
  p_expected_exists boolean, p_expected_percent integer, p_expected_page integer,
  p_expected_last_studied timestamptz
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  affected integer;
begin
  if caller is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if p_unit_id is null or p_percent is null or p_page is null or p_last_studied is null or p_expected_exists is null then
    raise exception 'Missing progress value' using errcode = '22004';
  end if;
  if p_expected_exists then
    if p_expected_percent is null or p_expected_page is null or p_expected_last_studied is null then
      raise exception 'Missing expected progress version' using errcode = '22004';
    end if;
    if p_last_studied <= p_expected_last_studied then
      raise exception 'New progress timestamp must be later than expected version' using errcode = '22023';
    end if;
    update public.unit_progress set percent=p_percent,page=p_page,last_studied=p_last_studied
      where user_id=caller and unit_id=p_unit_id and percent=p_expected_percent
        and page=p_expected_page and last_studied=p_expected_last_studied;
  else
    insert into public.unit_progress (user_id,unit_id,percent,page,last_studied)
      values (caller,p_unit_id,p_percent,p_page,p_last_studied)
      on conflict (user_id,unit_id) do nothing;
  end if;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;
revoke all on function public.write_unit_progress_if_unchanged(text,integer,integer,timestamptz,boolean,integer,integer,timestamptz) from public;
grant execute on function public.write_unit_progress_if_unchanged(text,integer,integer,timestamptz,boolean,integer,integer,timestamptz) to authenticated;
revoke insert, update on table public.unit_progress from authenticated, public;
revoke insert (user_id,unit_id,percent,page,last_studied), update (user_id,unit_id,percent,page,last_studied) on table public.unit_progress from authenticated, public;
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname='anon') then
    revoke insert, update on table public.unit_progress from anon;
    revoke insert (user_id,unit_id,percent,page,last_studied), update (user_id,unit_id,percent,page,last_studied) on table public.unit_progress from anon;
  end if;
end;
$$;
