-- Run after 001 and 002. Deletion remains scoped to the signed-in user's own screenshot.
drop policy if exists "Users delete own study attachments" on public.study_attachments;
drop policy if exists "Users delete own study screenshots" on storage.objects;
create policy "Users delete own study attachments" on public.study_attachments for delete to authenticated using (auth.uid() = user_id);
create policy "Users delete own study screenshots" on storage.objects for delete to authenticated using (bucket_id='study-screenshots' and (storage.foldername(name))[1]=auth.uid()::text);
