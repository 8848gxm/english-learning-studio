-- Conditional writes require strictly advancing note timestamps.
-- Function remains security definer with explicit caller scoping and fixed search_path.
create or replace function public.write_study_note_if_unchanged(
  p_unit_id text, p_body text, p_updated_at timestamptz,
  p_expected_exists boolean, p_expected_body text, p_expected_updated_at timestamptz
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  affected integer;
begin
  if caller is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if p_unit_id is null or p_body is null or p_updated_at is null or p_expected_exists is null then
    raise exception 'Missing note value' using errcode = '22004';
  end if;
  if p_expected_exists then
    if p_expected_body is null or p_expected_updated_at is null then
      raise exception 'Missing expected note version' using errcode = '22004';
    end if;
    if p_updated_at <= p_expected_updated_at then
      raise exception 'New note timestamp must be later than its expected version' using errcode = '22023';
    end if;
    update public.study_notes set body = p_body, updated_at = p_updated_at
     where user_id = caller and unit_id = p_unit_id
       and body = p_expected_body and updated_at = p_expected_updated_at;
  else
    insert into public.study_notes (id,user_id,unit_id,body,updated_at)
      values (caller::text || ':' || p_unit_id,caller,p_unit_id,p_body,p_updated_at)
      on conflict (user_id,unit_id) do nothing;
  end if;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;
revoke all on function public.write_study_note_if_unchanged(text,text,timestamptz,boolean,text,timestamptz) from public;
grant execute on function public.write_study_note_if_unchanged(text,text,timestamptz,boolean,text,timestamptz) to authenticated;
