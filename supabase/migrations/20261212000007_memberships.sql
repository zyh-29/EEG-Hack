-- Membership tiers sold through Whop, question quotas and the per-user watchlist.
-- Written only by the backend (service role); users may read their own rows.

create table if not exists public.whop_memberships (
  membership_id        text primary key,           -- Whop mem_... (or dev:<user> in development)
  user_id              uuid not null,
  tier                 text not null check (tier in ('free', 'home', 'pro')),
  status               text not null,              -- Whop status: active, trialing, canceled, expired, ...
  plan_id              text,
  whop_user_id         text,
  current_period_end   timestamptz,
  cancel_at_period_end boolean not null default false,
  manage_url           text,
  updated_at           timestamptz not null default now()
);
create index if not exists idx_whop_memberships_user on public.whop_memberships (user_id);

create table if not exists public.question_usage (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_question_usage_user_time on public.question_usage (user_id, created_at desc);

create table if not exists public.watchlist (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  name       text not null check (length(name) between 1 and 60),
  created_at timestamptz not null default now()
);
create unique index if not exists idx_watchlist_user_name on public.watchlist (user_id, lower(name));

create table if not exists public.webhook_events (
  id          text primary key,                    -- webhook-id header, for de-duplication
  type        text,
  received_at timestamptz not null default now()
);

alter table public.whop_memberships enable row level security;
alter table public.question_usage enable row level security;
alter table public.watchlist enable row level security;
alter table public.webhook_events enable row level security;

drop policy if exists whop_memberships_owner_read on public.whop_memberships;
create policy whop_memberships_owner_read on public.whop_memberships for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists question_usage_owner_read on public.question_usage;
create policy question_usage_owner_read on public.question_usage for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists watchlist_owner_read on public.watchlist;
create policy watchlist_owner_read on public.watchlist for select to authenticated
  using ((select auth.uid()) = user_id);

-- This file was first numbered 0005 and allowed 'plus' instead of 'home'; it is
-- safe to run again on a database that already has the tables.
alter table public.whop_memberships drop constraint if exists whop_memberships_tier_check;
alter table public.whop_memberships add constraint whop_memberships_tier_check
  check (tier in ('free', 'home', 'pro'));

-- Newer Supabase projects don't grant table privileges automatically.
grant select, insert, update, delete on table
  public.whop_memberships, public.question_usage, public.watchlist, public.webhook_events
to service_role;
