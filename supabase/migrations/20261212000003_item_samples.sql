-- Reference photos of the user's own items ("My items"), used to recognize them.
-- Each row is one example image of an item, with its DINOv2 image embedding.

create table if not exists public.item_samples (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null,
  name         text not null check (length(name) between 1 and 120),
  embedding    jsonb not null check (jsonb_typeof(embedding) = 'array'),
  model        text not null,
  storage_path text not null,
  source       text not null default 'photo' check (source in ('photo', 'correction')),
  created_at   timestamptz not null default now()
);
create index if not exists idx_item_samples_user on public.item_samples (user_id, lower(name));

alter table public.item_samples enable row level security;
drop policy if exists item_samples_owner_all on public.item_samples;
create policy item_samples_owner_all on public.item_samples for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
