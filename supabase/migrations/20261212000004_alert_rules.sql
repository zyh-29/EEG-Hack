-- Items the user wants alerts for (an item moved or disappeared on a camera).

create table if not exists public.alert_rules (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null,
  name       text not null check (length(name) between 1 and 120),
  created_at timestamptz not null default now()
);
create unique index if not exists idx_alert_rules_user_name on public.alert_rules (user_id, lower(name));

alter table public.alert_rules enable row level security;
drop policy if exists alert_rules_owner_all on public.alert_rules;
create policy alert_rules_owner_all on public.alert_rules for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
