-- Run after 001-003. Prevent a delayed device sync from overwriting a newer row.
create or replace function public.keep_newer_study_record()
returns trigger
language plpgsql
as $$
declare
  base_payload jsonb;
  merged_units jsonb;
begin
  if tg_table_name = 'study_books' then
    base_payload := case when old.updated_at > new.updated_at then old.payload else new.payload end;
    select coalesce(jsonb_agg(selected.unit order by selected.unit_id), '[]'::jsonb)
      into merged_units
      from (
        select distinct on (candidate.unit->>'id') candidate.unit, candidate.unit->>'id' as unit_id
          from (
            select old_items.unit, old.updated_at as row_version, 0 as source_rank
              from jsonb_array_elements(case when jsonb_typeof(old.payload->'units') = 'array' then old.payload->'units' else '[]'::jsonb end) as old_items(unit)
            union all
            select new_items.unit, new.updated_at as row_version, 1 as source_rank
              from jsonb_array_elements(case when jsonb_typeof(new.payload->'units') = 'array' then new.payload->'units' else '[]'::jsonb end) as new_items(unit)
          ) as candidate
         where jsonb_typeof(candidate.unit) = 'object' and candidate.unit->>'id' is not null
         order by candidate.unit->>'id', candidate.row_version desc, candidate.source_rank desc
      ) as selected;
    new.payload := jsonb_set(base_payload, '{units}', merged_units, true);
    new.updated_at := greatest(old.updated_at, new.updated_at);
  elsif tg_table_name = 'study_notes' then
    if old.updated_at > new.updated_at then
      return old;
    end if;
  elsif tg_table_name = 'unit_progress' then
    if old.last_studied > new.last_studied then
      return old;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists study_notes_keep_newer on public.study_notes;
create trigger study_notes_keep_newer
before update on public.study_notes
for each row execute function public.keep_newer_study_record();

drop trigger if exists unit_progress_keep_newer on public.unit_progress;
create trigger unit_progress_keep_newer
before update on public.unit_progress
for each row execute function public.keep_newer_study_record();

drop trigger if exists study_books_keep_newer on public.study_books;
create trigger study_books_keep_newer
before update on public.study_books
for each row execute function public.keep_newer_study_record();
