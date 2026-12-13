create table if not exists public.camera_drafts (
    user_id uuid not null, environment_id text not null, revision bigint not null,
    metadata jsonb not null, primary key(user_id,environment_id)
);
alter table public.camera_drafts enable row level security;
revoke all on public.camera_drafts from public, anon, authenticated;
grant select,insert,update,delete on public.camera_drafts to service_role;

create or replace function public.checkpoint_camera_draft(
    owner_id uuid, room text, expected bigint, payload jsonb, profiles jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
    insert into public.camera_drafts values(owner_id,room,0,'{}')
        on conflict do nothing;
    update public.camera_drafts set metadata=payload,revision=expected+1
        where user_id=owner_id and environment_id=room and revision=expected;
    if not found then return false; end if;
    if profiles is not null then
        if (select count(*) from jsonb_each(profiles)) <> 3 or
           (select count(distinct value->>'version') from jsonb_each(profiles)) <> 1 then
            raise exception 'Invalid calibration group';
        end if;
        insert into public.camera_calibrations(user_id,environment_id,device_id,metadata)
            select owner_id,room,key,value from jsonb_each(profiles)
            on conflict(user_id,environment_id,device_id) do update set metadata=excluded.metadata;
    end if;
    return true;
end $$;
revoke all on function public.checkpoint_camera_draft(uuid,text,bigint,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.checkpoint_camera_draft(uuid,text,bigint,jsonb,jsonb) to service_role;
