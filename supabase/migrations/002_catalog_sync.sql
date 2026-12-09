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
