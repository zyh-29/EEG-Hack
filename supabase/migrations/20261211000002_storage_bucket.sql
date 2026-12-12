-- Private bucket for frame images. The backend uploads with the secret key and
-- hands the browser short-lived signed URLs (SIGNED_URL_TTL_SECONDS).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recall-frames', 'recall-frames', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Owner-only access for signed-in users: objects live under "<user_id>/...".
drop policy if exists "recall_frames_owner_read" on storage.objects;
create policy "recall_frames_owner_read" on storage.objects
  for select to authenticated
  using (bucket_id = 'recall-frames' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "recall_frames_owner_write" on storage.objects;
create policy "recall_frames_owner_write" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'recall-frames' and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "recall_frames_owner_delete" on storage.objects;
create policy "recall_frames_owner_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'recall-frames' and (storage.foldername(name))[1] = (select auth.uid())::text);
