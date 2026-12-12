import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Public values only (safe in the browser). Leave both unset for local
// development: then there is no sign-in and the backend uses its dev user.
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

export const authEnabled = Boolean(url && key);

export const supabase: SupabaseClient | null = authEnabled
  ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;
