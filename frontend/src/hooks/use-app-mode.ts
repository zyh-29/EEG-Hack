"use client";

import { useCallback, useSyncExternalStore } from "react";
import { useAuth } from "@/hooks/use-auth";
import { modeOf, type AppMode, type BusinessType } from "@/lib/profile";
import { supabase } from "@/lib/supabase";

export type { AppMode, BusinessType };

export interface AppModeValue {
  mode: AppMode;
  /** False until the saved choice is known (while prerendering, `mode` is only a guess). */
  ready: boolean;
  /** Null at home. */
  businessType: BusinessType | null;
  /** The business's name, when signed in and one was given. */
  businessName: string | null;
  setMode: (mode: AppMode, businessType?: BusinessType) => Promise<void>;
}

const KEY = "recall.mode";
const listeners = new Set<() => void>();

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  const onStorage = (e: StorageEvent) => e.key === KEY && onChange();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

const never = () => () => undefined;

const read = () => {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
};

function parse(raw: string): { use: AppMode; businessType: BusinessType } {
  try {
    return modeOf(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
  } catch {
    return modeOf({});
  }
}

/**
 * Home or Business (a store or a warehouse). Signed in, it's kept with the
 * Supabase account; without login (the local demo) it's kept on this browser.
 */
export function useAppMode(): AppModeValue {
  const { enabled, email, profile } = useAuth();
  const raw = useSyncExternalStore(subscribe, read, () => "");
  const ready = useSyncExternalStore(never, () => true, () => false);
  const signedIn = enabled && email !== null && !!supabase;
  const saved = signedIn ? profile : parse(raw);

  const setMode = useCallback(
    async (mode: AppMode, businessType?: BusinessType) => {
      const type = mode === "business" ? (businessType ?? saved.businessType) : saved.businessType;
      try {
        localStorage.setItem(KEY, JSON.stringify({ use: mode, business_type: type }));
      } catch {
        // private browsing: the choice lasts until the page closes
      }
      listeners.forEach((l) => l());
      if (signedIn) {
        const { error } = await supabase!.auth.updateUser({ data: { use: mode, business_type: mode === "business" ? type : "" } });
        if (error) throw error;
      }
    },
    [signedIn, saved.businessType],
  );

  const business = saved.use === "business";
  return {
    mode: saved.use,
    ready,
    businessType: business ? saved.businessType : null,
    businessName: business && signedIn && profile.storeName ? profile.storeName : null,
    setMode,
  };
}
