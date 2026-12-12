import type { User } from "@supabase/supabase-js";

/** What people tell us about themselves; kept with their Supabase account. */
export interface Profile {
  firstName: string;
  lastName: string;
  phone: string;
  use: "home" | "store";
  storeName: string;
}

export type ProfileField = Exclude<keyof Profile, "use">;

export const EMPTY_PROFILE: Profile = { firstName: "", lastName: "", phone: "", use: "home", storeName: "" };

export function profileOf(user: User): Profile {
  const m = user.user_metadata as Record<string, string | undefined>;
  return {
    // Accounts from before first and last name were asked separately, or from Apple.
    firstName: m.first_name ?? m.full_name ?? "",
    lastName: m.last_name ?? "",
    phone: m.phone ?? "",
    use: m.use === "store" ? "store" : "home",
    storeName: m.store_name ?? "",
  };
}

export function fullName(p: Profile): string {
  return `${p.firstName.trim()} ${p.lastName.trim()}`.trim();
}

export function toMetadata(p: Profile): Record<string, string> {
  return {
    first_name: p.firstName.trim(),
    last_name: p.lastName.trim(),
    full_name: fullName(p),
    phone: p.phone.trim(),
    use: p.use,
    store_name: p.use === "store" ? p.storeName.trim() : "",
  };
}

export function nameProblem(p: Profile): { field: ProfileField; message: string } | null {
  if (!p.firstName.trim()) return { field: "firstName", message: "Enter your first name." };
  if (!p.lastName.trim()) return { field: "lastName", message: "Enter your last name." };
  return null;
}

export function detailsProblem(p: Profile): { field: ProfileField; message: string } | null {
  const digits = p.phone.replace(/\D/g, "").length;
  if (p.phone.trim() && (!/^[+\d\s().-]+$/.test(p.phone) || digits < 7 || digits > 15)) {
    return { field: "phone", message: "Enter a valid phone number, or leave it empty." };
  }
  if (p.use === "store" && !p.storeName.trim()) return { field: "storeName", message: "Enter your store’s name." };
  return null;
}
