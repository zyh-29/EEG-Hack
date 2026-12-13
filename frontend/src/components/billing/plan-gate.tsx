"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Clock, Lock } from "lucide-react";
import { usePlan } from "@/hooks/use-plan";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/state";

// Pages that stay open after the trial ends: picking a plan and the account itself.
const OPEN_PAGES = ["/plan", "/account", "/privacy", "/signup", "/more"];

function daysLeft(endsAt: string, now: number): string {
  const ms = new Date(endsAt).getTime() - now;
  const hours = Math.max(0, Math.ceil(ms / 3_600_000));
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.ceil(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/**
 * Wraps every page. During the free trial it shows how long is left; once the
 * trial is over without a plan, it replaces the page with a "pick a plan" screen.
 */
export function PlanGate({ children }: { children: ReactNode }) {
  const { status } = usePlan();
  const pathname = usePathname();
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, []);

  const open = OPEN_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (status?.enforced && status.state === "locked" && !open) {
    return (
      <div className="mx-auto max-w-xl pt-8">
        <Card>
          <EmptyState
            icon={<Lock className="size-4" />}
            title="Your free trial has ended"
            description={`Thanks for trying Recall. Pick Home or Business to keep using it. Everything you saved is still here.`}
            action={
              <Link
                href="/plan"
                className="inline-flex h-10 items-center rounded-full bg-accent px-5 text-sm font-medium text-white"
              >
                Pick a plan
              </Link>
            }
          />
        </Card>
      </div>
    );
  }

  return (
    <>
      {status?.enforced && status.state === "trial" && now !== null && pathname !== "/plan" && (
        <Link
          href="/plan"
          className="mb-6 flex items-center gap-2.5 rounded-2xl bg-success/10 px-4 py-2.5 text-sm text-fg"
        >
          <Clock className="size-4 shrink-0 text-success" />
          <span className="flex-1">
            Free trial: {daysLeft(status.trial_ends_at, now)} left. No card needed until you pick a plan.
          </span>
          <span className="shrink-0 font-medium text-accent">Pick a plan</span>
        </Link>
      )}
      {children}
    </>
  );
}
