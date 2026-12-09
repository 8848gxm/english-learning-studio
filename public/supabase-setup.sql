
-- ===== BEGIN 001_study_sync.sql =====
-- Run in the SQL Editor of the dedicated Supabase project. Policy names are
-- dropped before recreation so rerunning after a partial attempt is safe.
-- Client apps use only the project URL and publishable/anon key. Never put service_role here.
create table if not exists public.study_notes (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  unit_id text not null,
  body text not null default '',
  updated_at timestamptz not null default now(),
  unique (user_id, unit_id)
);
alter table public.study_notes enable row level security;
drop policy if exists "Users read own study notes" on public.study_notes;
drop policy if exists "Users insert own study notes" on public.study_notes;
drop policy if exists "Users update own study notes" on public.study_notes;
create policy "Users read own study notes" on public.study_notes for select to authenticated using (auth.uid() = user_id);
create policy "Users insert own study notes" on public.study_notes for insert to authenticated with check (auth.uid() = user_id);
create policy "Users update own study notes" on public.study_notes for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.unit_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  unit_id text not null,
  percent integer not null default 0 check (percent between 0 and 100),
  page integer not null default 1 check (page > 0),
  last_studied timestamptz not null default now(),
  primary key (user_id, unit_id)
);
alter table public.unit_progress enable row level security;
drop policy if exists "Users read own unit progress" on public.unit_progress;
drop policy if exists "Users insert own unit progress" on public.unit_progress;
drop policy if exists "Users update own unit progress" on public.unit_progress;
create policy "Users read own unit progress" on public.unit_progress for select to authenticated using (auth.uid() = user_id);
create policy "Users insert own unit progress" on public.unit_progress for insert to authenticated with check (auth.uid() = user_id);
create policy "Users update own unit progress" on public.unit_progress for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

create table if not exists public.study_attachments (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  unit_id text not null,
  path text not null unique,
  name text not null,
  mime text not null,
  created_at timestamptz not null default now()
);
alter table public.study_attachments enable row level security;
drop policy if exists "Users read own study attachments" on public.study_attachments;
drop policy if exists "Users insert own study attachments" on public.study_attachments;
drop policy if exists "Users update own study attachments" on public.study_attachments;
create policy "Users read own study attachments" on public.study_attachments for select to authenticated using (auth.uid() = user_id);
create policy "Users insert own study attachments" on public.study_attachments for insert to authenticated with check (auth.uid() = user_id);
create policy "Users update own study attachments" on public.study_attachments for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('study-screenshots','study-screenshots',false,31457280,array['image/png','image/jpeg','image/webp'])
on conflict (id) do update set public=false,file_size_limit=31457280,allowed_mime_types=array['image/png','image/jpeg','image/webp'];
drop policy if exists "Users read own study screenshots" on storage.objects;
drop policy if exists "Users upload own study screenshots" on storage.objects;
drop policy if exists "Users update own study screenshots" on storage.objects;
create policy "Users read own study screenshots" on storage.objects for select to authenticated using (bucket_id='study-screenshots' and (storage.foldername(name))[1]=auth.uid()::text);
create policy "Users upload own study screenshots" on storage.objects for insert to authenticated with check (bucket_id='study-screenshots' and (storage.foldername(name))[1]=auth.uid()::text);
create policy "Users update own study screenshots" on storage.objects for update to authenticated using (bucket_id='study-screenshots' and (storage.foldername(name))[1]=auth.uid()::text) with check (bucket_id='study-screenshots' and (storage.foldername(name))[1]=auth.uid()::text);

-- ===== END 001_study_sync.sql =====

-- ===== BEGIN 002_catalog_sync.sql =====
-- Run after 001_study_sync.sql. Catalog is synced as one versioned JSON payload per book.
create table if not exists public.study_books (
  user_id uuid not null references auth.users(id) on delete cascade,
  book_id text not null,
  payload jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, book_id),
  check (jsonb_typeof(payload) = 'object')
);
alter table public.study_books enable row level security;
drop policy if exists "Users read own study books" on public.study_books;
drop policy if exists "Users insert own study books" on public.study_books;
drop policy if exists "Users update own study books" on public.study_books;
drop policy if exists "Users delete own study books" on public.study_books;
create policy "Users read own study books" on public.study_books for select to authenticated using (auth.uid() = user_id);
create policy "Users insert own study books" on public.study_books for insert to authenticated with check (auth.uid() = user_id);
create policy "Users update own study books" on public.study_books for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users delete own study books" on public.study_books for delete to authenticated using (auth.uid() = user_id);

-- ===== END 002_catalog_sync.sql =====

-- ===== BEGIN 003_attachment_delete.sql =====
-- Run after 001 and 002. Deletion remains scoped to the signed-in user's own screenshot.
drop policy if exists "Users delete own study attachments" on public.study_attachments;
drop policy if exists "Users delete own study screenshots" on storage.objects;
create policy "Users delete own study attachments" on public.study_attachments for delete to authenticated using (auth.uid() = user_id);
create policy "Users delete own study screenshots" on storage.objects for delete to authenticated using (bucket_id='study-screenshots' and (storage.foldername(name))[1]=auth.uid()::text);

-- ===== END 003_attachment_delete.sql =====

-- ===== BEGIN 004_prevent_stale_writes.sql =====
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

-- ===== END 004_prevent_stale_writes.sql =====

-- ===== BEGIN 005_attachment_owner_key.sql =====
-- Run after 001–004, before using the updated app on any device.
-- Preserve existing rows while allowing different accounts to restore the same screenshot ID.
begin;
alter table public.study_attachments drop constraint if exists study_attachments_pkey;
alter table public.study_attachments add constraint study_attachments_pkey primary key (user_id, id);
commit;

-- ===== END 005_attachment_owner_key.sql =====

-- ===== BEGIN 006_screenshot_tombstones.sql =====
-- Screenshot deletion gates. Verify on a test project before upgrading production.
begin;
create table if not exists public.study_attachment_deletions (
  user_id uuid not null references auth.users(id) on delete cascade,
  attachment_id uuid not null,
  deleted_at timestamptz,
  primary key (user_id, attachment_id)
);
alter table public.study_attachment_deletions alter column deleted_at drop not null;
alter table public.study_attachment_deletions alter column deleted_at drop default;
alter table public.study_attachment_deletions enable row level security;
drop policy if exists "Users read own screenshot deletions" on public.study_attachment_deletions;
drop policy if exists "Users insert own screenshot deletions" on public.study_attachment_deletions;
drop policy if exists "Users update own screenshot deletions" on public.study_attachment_deletions;
create policy "Users read own screenshot deletions" on public.study_attachment_deletions
  for select to authenticated using (auth.uid() = user_id);
create policy "Users insert own screenshot deletions" on public.study_attachment_deletions
  for insert to authenticated with check (auth.uid() = user_id);
create policy "Users update own screenshot deletions" on public.study_attachment_deletions
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update on public.study_attachment_deletions to authenticated;

create or replace function public.keep_screenshot_deletion()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.user_id <> old.user_id or new.attachment_id <> old.attachment_id or
     (old.deleted_at is not null and new.deleted_at is distinct from old.deleted_at) then
    raise exception 'Screenshot deletion marker is immutable' using errcode = '23514';
  end if;
  return new;
end; $$;
drop trigger if exists screenshot_deletion_immutable on public.study_attachment_deletions;
create trigger screenshot_deletion_immutable before update on public.study_attachment_deletions
  for each row execute function public.keep_screenshot_deletion();

-- Idempotently mark an ID even when upload stopped before metadata was saved.
-- The owner comes only from the authenticated session, never from the caller.
create or replace function public.mark_screenshot_deleted(p_attachment_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare owner_id uuid := auth.uid();
begin
  if owner_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;
  if p_attachment_id is null then
    raise exception 'Screenshot ID required' using errcode = '22004';
  end if;
  insert into public.study_attachment_deletions(user_id, attachment_id, deleted_at)
    values (owner_id, p_attachment_id, now())
    on conflict (user_id, attachment_id) do update
      set deleted_at = coalesce(public.study_attachment_deletions.deleted_at, excluded.deleted_at);
end; $$;
revoke all on function public.mark_screenshot_deleted(uuid) from public;
grant execute on function public.mark_screenshot_deleted(uuid) to authenticated;

-- Existing attachments acquire a live gate row. A unique row per user/id
-- serializes metadata writes and deletion marker writes on the same key.
insert into public.study_attachment_deletions(user_id, attachment_id)
  select user_id, id from public.study_attachments on conflict do nothing;

create or replace function public.guard_screenshot_metadata()
returns trigger language plpgsql set search_path = '' as $$
declare marker timestamptz;
begin
  if tg_op = 'DELETE' then
    insert into public.study_attachment_deletions(user_id, attachment_id, deleted_at)
      values (old.user_id, old.id, now())
      on conflict (user_id, attachment_id) do update
        set deleted_at = coalesce(public.study_attachment_deletions.deleted_at, excluded.deleted_at);
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.user_id <> old.user_id or new.id <> old.id) then
    raise exception 'Screenshot identity cannot change' using errcode = '23514';
  end if;
  insert into public.study_attachment_deletions(user_id, attachment_id)
    values (new.user_id, new.id)
    on conflict (user_id, attachment_id) do update
      set deleted_at = public.study_attachment_deletions.deleted_at
    returning deleted_at into marker;
  if marker is not null then
    raise exception 'Screenshot was deleted' using errcode = '23514';
  end if;
  return new;
end; $$;
drop trigger if exists screenshot_metadata_gate on public.study_attachments;
create trigger screenshot_metadata_gate before insert or update or delete on public.study_attachments
  for each row execute function public.guard_screenshot_metadata();
commit;

-- ===== END 006_screenshot_tombstones.sql =====

-- ===== BEGIN 007_note_compare_and_swap.sql =====
-- Conditional note writes use the caller identity and existing RLS.
-- Old clients can still write directly; upgrade them before relying on this protection.
create or replace function public.write_study_note_if_unchanged(
  p_unit_id text, p_body text, p_updated_at timestamptz,
  p_expected_exists boolean, p_expected_body text, p_expected_updated_at timestamptz
) returns boolean
language plpgsql security invoker set search_path = '' as $$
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
    if p_updated_at < p_expected_updated_at then
      raise exception 'New note timestamp is older than its expected version' using errcode = '22023';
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

-- ===== END 007_note_compare_and_swap.sql =====

-- ===== BEGIN 008_require_conditional_note_writes.sql =====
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

-- ===== END 008_require_conditional_note_writes.sql =====

-- ===== BEGIN 009_note_monotonic_versions.sql =====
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

-- ===== END 009_note_monotonic_versions.sql =====

-- ===== BEGIN 010_progress_conditional_writes.sql =====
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

-- ===== END 010_progress_conditional_writes.sql =====
