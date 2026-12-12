import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Public values only (safe in the browser). Leave both unset for local
// development: then there is no sign-in and the backend uses its dev user.
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

export const authEnabled = Boolean(url && key);

/** What an email link brought along. Read before the client below clears the address. */
const landing = new URLSearchParams(typeof window === "undefined" ? "" : window.location.hash.slice(1));
export const openedFromResetLink = landing.get("type") === "recovery" && landing.has("access_token");
export const linkErrorCode = landing.get("error_code");

export const supabase: SupabaseClient | null = authEnabled
  ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;

/** Whether Sign in with Apple is switched on in the Supabase project. */
export async function appleEnabled(): Promise<boolean> {
  if (!authEnabled) return false;
  try {
    const res = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } });
    const settings = (await res.json()) as { external?: { apple?: boolean } };
    return settings.external?.apple === true;
  } catch {
    return false; // email still works
  }
}
