-- Newer Supabase projects no longer grant table privileges to the API roles
-- automatically. The FastAPI backend talks to the database with the service
-- role key (and filters by user_id itself), so grant exactly that role access.
-- Browsers never query these tables directly (anon/authenticated get nothing).

grant usage on schema public to service_role;

grant select, insert, update, delete on table
  public.objects,
  public.frames,
  public.observations,
  public.search_history,
  public.item_samples,
  public.alert_rules
to service_role;
