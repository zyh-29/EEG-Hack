"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Sparkles, X } from "lucide-react";
import { api, UPGRADE_EVENT, type UpgradeEventDetail } from "@/services/api";
import type { BillingStatus } from "@/types";

interface PlanValue {
  status: BillingStatus | null;
  refresh: () => Promise<void>;
  setStatus: (s: BillingStatus) => void;
}

const PlanContext = createContext<PlanValue>({
  status: null,
  refresh: async () => undefined,
  setStatus: () => undefined,
});

export const usePlan = () => useContext(PlanContext);

const TIER_NAMES = { free: "Free", trial: "Free trial", home: "Home", pro: "Business" } as const;

/**
 * Current membership (trial, plan, or locked) for the sidebar badge and the
 * lock screen, plus one banner that offers an upgrade when a feature isn't in
 * the plan (402 upgrade_required).
 */
export function PlanProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [prompt, setPrompt] = useState<UpgradeEventDetail | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api.billing());
    } catch {
      // backend offline: the health indicator already says so
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(refresh, 0);
    const onUpgrade = (e: Event) => {
      const detail = (e as CustomEvent<UpgradeEventDetail>).detail;
      // Trial over: the lock screen says it; no banner on top.
      if (detail.code !== "plan_required") setPrompt(detail);
      void refresh();
    };
    window.addEventListener(UPGRADE_EVENT, onUpgrade);
    return () => {
      clearTimeout(first);
      window.removeEventListener(UPGRADE_EVENT, onUpgrade);
    };
  }, [refresh]);

  // Refresh when moving between pages (the trial may have ended meanwhile).
  useEffect(() => {
    const t = setTimeout(refresh, 0);
    return () => clearTimeout(t);
  }, [pathname, refresh]);

  return (
    <PlanContext.Provider value={{ status, refresh, setStatus }}>
      {children}
      {prompt && pathname !== "/plan" && (
        <div
          role="status"
          className="fixed inset-x-4 bottom-[calc(var(--tabbar)+1rem)] z-50 mx-auto flex max-w-lg items-start gap-3 rounded-2xl border border-border bg-elevated px-4 py-3 shadow-2xl sm:inset-x-auto sm:right-6"
        >
          <Sparkles className="mt-0.5 size-4 shrink-0 text-accent" />
          <div className="min-w-0 flex-1 text-sm">
            <p className="text-fg">{prompt.message}</p>
            <Link
              href={`/plan${prompt.requiredTier ? `?highlight=${prompt.requiredTier}` : ""}`}
              onClick={() => setPrompt(null)}
              className="mt-1 inline-block text-xs font-medium text-accent hover:underline"
            >
              {prompt.requiredTier ? `See the ${TIER_NAMES[prompt.requiredTier]} plan` : "See plans"} →
            </Link>
          </div>
          <button onClick={() => setPrompt(null)} aria-label="Dismiss" className="text-subtle hover:text-fg">
            <X className="size-4" />
          </button>
        </div>
      )}
    </PlanContext.Provider>
  );
}

/** Whether the current plan lacks a feature. */
export function useLocked() {
  const { status } = usePlan();
  return (feature?: string) =>
    !!feature && !!status?.enforced && status.state !== "locked" && !status.plan?.features.includes(feature);
}
