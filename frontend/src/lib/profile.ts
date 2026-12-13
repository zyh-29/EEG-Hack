import type { User } from "@supabase/supabase-js";

/** What people tell us about themselves; kept with their Supabase account. */
export interface Profile {
  firstName: string;
  lastName: string;
  phone: string;
  use: AppMode;
  businessType: BusinessType;
  /** The business's name (kept as `store_name` in Supabase for older accounts). */
  storeName: string;
}

export type AppMode = "home" | "business";
export type BusinessType = "store" | "warehouse";

/** What each account type is for, wherever people pick one. */
export const ACCOUNT_BLURB: Record<AppMode, string> = {
  home: "Find your own things around the house.",
  business: "Inventory, restocking and simulators for a store or warehouse.",
};

export type ProfileField = Exclude<keyof Profile, "use" | "businessType">;

export const EMPTY_PROFILE: Profile = { firstName: "", lastName: "", phone: "", use: "home", businessType: "store", storeName: "" };

/** Accounts from before Business existed saved `use: "store"`. */
export function modeOf(m: Record<string, unknown>): { use: AppMode; businessType: BusinessType } {
  const business = m.use === "business" || m.use === "store";
  return { use: business ? "business" : "home", businessType: m.business_type === "warehouse" ? "warehouse" : "store" };
}

export function profileOf(user: User): Profile {
  const m = user.user_metadata as Record<string, string | undefined>;
  return {
    // Accounts from before first and last name were asked separately, or from Apple.
    firstName: m.first_name ?? m.full_name ?? "",
    lastName: m.last_name ?? "",
    phone: m.phone ?? "",
    ...modeOf(m),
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
    business_type: p.use === "business" ? p.businessType : "",
    store_name: p.use === "business" ? p.storeName.trim() : "",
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
  if (p.use === "business" && !p.storeName.trim()) {
    return { field: "storeName", message: `Enter your ${p.businessType}’s name.` };
  }
  return null;
}
