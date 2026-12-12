-- Server-side only. A camera must never be able to submit a pose directly.
create table if not exists public.camera_calibrations (
    user_id uuid not null,
    environment_id text not null,
    device_id text not null,
    metadata jsonb not null check (jsonb_typeof(metadata) = 'object'),
    primary key (user_id, environment_id, device_id)
);
alter table public.camera_calibrations enable row level security;
revoke all on public.camera_calibrations from anon, authenticated;
grant select, insert, update on public.camera_calibrations to service_role;
