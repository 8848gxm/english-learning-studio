-- DRAFT: not included in setup SQL. Concurrent behavior and Storage cleanup
-- require real PostgreSQL/Supabase verification before release.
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
