-- Inventory: shelf areas on camera views, and when they ran low or were restocked.

create table if not exists public.shelves (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  device_id   text not null check (length(device_id) between 1 and 64),
  camera_name text,
  product     text not null check (length(product) between 1 and 80),
  zone        jsonb not null check (jsonb_typeof(zone) = 'object'),
  low_at      smallint not null check (low_at between 1 and 100),
  full_path   text,
  empty_path  text,
  status      text check (status in ('ok', 'low', 'empty')),
  level       smallint check (level between 0 and 100),
  checked_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists idx_shelves_user on public.shelves (user_id, created_at);

create table if not exists public.stock_events (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null,
  shelf_id    uuid not null references public.shelves (id) on delete cascade,
  product     text not null,
  camera_name text,
  status      text not null check (status in ('ok', 'low', 'empty')),
  level       smallint not null check (level between 0 and 100),
  at          timestamptz not null default now()
);
create index if not exists idx_stock_events_user_at on public.stock_events (user_id, at desc);

alter table public.shelves enable row level security;
drop policy if exists shelves_owner_all on public.shelves;
create policy shelves_owner_all on public.shelves for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

alter table public.stock_events enable row level security;
drop policy if exists stock_events_owner_all on public.stock_events;
create policy stock_events_owner_all on public.stock_events for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Newer Supabase projects don't grant table privileges automatically.
grant select, insert, update, delete on table public.shelves, public.stock_events to service_role;
