-- Deleting an account removes its camera calibrations too (the earlier grant left
-- out delete).
grant delete on table public.camera_calibrations to service_role;
