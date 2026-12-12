-- Free trial per account: full (Pro) access for TRIAL_DAYS after the first
-- visit, no card. After that the app is locked until a paid Whop plan is active.
-- Written only by the backend (service role).

create table if not exists public.account_trials (
  user_id    uuid primary key,
  started_at timestamptz not null default now()
);

alter table public.account_trials enable row level security;
drop policy if exists account_trials_owner_read on public.account_trials;
create policy account_trials_owner_read on public.account_trials for select to authenticated
  using ((select auth.uid()) = user_id);

grant select, insert, update, delete on table public.account_trials to service_role;
