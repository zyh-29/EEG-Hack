create table if not exists public.camera_landmarks (
    user_id uuid not null, environment_id text not null,
    metadata jsonb not null, primary key(user_id,environment_id)
);
alter table public.camera_landmarks enable row level security;
revoke all on public.camera_landmarks from public, anon, authenticated;
grant select,insert,update,delete on public.camera_landmarks to service_role;
