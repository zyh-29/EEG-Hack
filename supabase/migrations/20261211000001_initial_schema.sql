-- Recall: initial schema. Mirrors the local SQLite schema in
-- backend/app/repositories/sqlite.py so both STORAGE_MODEs behave the same.
--
-- Access model
--   * The FastAPI backend uses the Supabase SECRET (service role) key, which
--     bypasses RLS. It always filters by user_id itself.
--   * RLS is still enabled with owner-only policies, so a browser holding the
--     publishable key can never read another user's rows (or any rows, until
--     real auth exists).
--   * user_id is not a foreign key to auth.users yet: development uses a fixed
--     DEV_USER_ID that has no auth account. Add the FK when login ships:
--       alter table public.objects add constraint objects_user_fk
--         foreign key (user_id) references auth.users (id) on delete cascade;
--     (same for frames, observations, search_history)

create extension if not exists "pgcrypto";

-- updated_at maintenance ------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- objects: one row per distinct thing Recall tracks ("keys", "wallet") ----------
create table if not exists public.objects (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  name        text not null check (length(btrim(name)) between 1 and 120),
  category    text,
  color       text,
  description text,
  metadata    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- lets child tables enforce "same owner" with composite foreign keys
  unique (id, user_id)
);
create index if not exists idx_objects_user_name on public.objects (user_id, lower(name));
create index if not exists idx_objects_user_updated on public.objects (user_id, updated_at desc);

drop trigger if exists trg_objects_updated_at on public.objects;
create trigger trg_objects_updated_at
  before update on public.objects
  for each row execute function public.set_updated_at();

-- frames: one stored image (baseline/change snapshot or manual capture) --------
create table if not exists public.frames (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null,
  storage_path      text not null,
  captured_at       timestamptz not null,
  location_name     text,
  width             integer not null check (width > 0),
  height            integer not null check (height > 0),
  processing_status text not null default 'pending'
                    check (processing_status in ('pending', 'processing', 'completed', 'vision_failed')),
  metadata          jsonb not null default '{}'::jsonb,
  created_at        timestamptz not null default now(),
  unique (id, user_id),
  -- storage paths are namespaced by owner: <user_id>/YYYY/MM/DD/<frame_id>.<ext>
  check (storage_path like user_id::text || '/%')
);
create index if not exists idx_frames_user_captured on public.frames (user_id, captured_at desc);

-- observations: "object X was seen here, in this frame, at this time" ----------
create table if not exists public.observations (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null,
  object_id            uuid not null,
  frame_id             uuid not null,
  location_description text,
  nearby_objects       jsonb not null default '[]'::jsonb check (jsonb_typeof(nearby_objects) = 'array'),
  -- normalized box {x, y, width, height} in 0..1, or null for manual labels
  bounding_box         jsonb check (bounding_box is null or jsonb_typeof(bounding_box) = 'object'),
  confidence           real not null check (confidence >= 0 and confidence <= 1),
  source               text not null default 'manual' check (source in ('manual', 'mock_demo', 'vision')),
  observed_at          timestamptz not null,
  created_at           timestamptz not null default now(),
  -- composite FKs: an observation can only link an object and a frame of the same user
  foreign key (object_id, user_id) references public.objects (id, user_id) on delete cascade,
  foreign key (frame_id, user_id)  references public.frames (id, user_id)  on delete cascade
);
create index if not exists idx_obs_user_object_time on public.observations (user_id, object_id, observed_at desc);
create index if not exists idx_obs_frame on public.observations (frame_id);
create index if not exists idx_obs_user_time on public.observations (user_id, observed_at desc);

-- search_history ---------------------------------------------------------------
create table if not exists public.search_history (
  id                      uuid primary key default gen_random_uuid(),
  user_id                 uuid not null,
  query                   text not null check (length(query) between 1 and 500),
  response                text,
  related_observation_ids jsonb not null default '[]'::jsonb
                          check (jsonb_typeof(related_observation_ids) = 'array'),
  created_at              timestamptz not null default now()
);
create index if not exists idx_search_user_time on public.search_history (user_id, created_at desc);

-- Row level security: owner-only -------------------------------------------------
alter table public.objects        enable row level security;
alter table public.frames         enable row level security;
alter table public.observations   enable row level security;
alter table public.search_history enable row level security;

do $$
declare t text;
begin
  foreach t in array array['objects', 'frames', 'observations', 'search_history'] loop
    execute format('drop policy if exists %I on public.%I', t || '_owner_all', t);
    execute format(
      'create policy %I on public.%I for all to authenticated
         using ((select auth.uid()) = user_id)
         with check ((select auth.uid()) = user_id)',
      t || '_owner_all', t
    );
  end loop;
end
$$;

-- Prepared for semantic search later (not used yet): pgvector embeddings.
-- create extension if not exists vector;
-- alter table public.objects add column if not exists embedding vector(512);
