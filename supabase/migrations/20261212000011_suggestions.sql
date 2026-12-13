-- Suggestions (Pro): trending products that fit what a shop sells.
-- suggestion_runs keeps each run's whole result as JSON; suggestion_ranks keeps
-- every bestseller rank seen so the next run can measure rank velocity.
-- Written only by the backend (service role).

create table if not exists public.suggestion_runs (
  id         text primary key,
  user_id    uuid not null,
  status     text not null,
  data       jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_suggestion_runs_user on public.suggestion_runs (user_id, created_at desc);

create table if not exists public.suggestion_ranks (
  id          text primary key,
  user_id     uuid not null,
  product_key text not null,
  source      text not null,
  rank        integer not null,
  seen_at     timestamptz not null default now()
);
create index if not exists idx_suggestion_ranks_user_key on public.suggestion_ranks (user_id, product_key, seen_at);

alter table public.suggestion_runs enable row level security;
alter table public.suggestion_ranks enable row level security;
drop policy if exists suggestion_runs_owner_read on public.suggestion_runs;
create policy suggestion_runs_owner_read on public.suggestion_runs for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists suggestion_ranks_owner_read on public.suggestion_ranks;
create policy suggestion_ranks_owner_read on public.suggestion_ranks for select to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on table public.suggestion_runs to service_role;
grant select, insert, update, delete on table public.suggestion_ranks to service_role;
