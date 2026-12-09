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
