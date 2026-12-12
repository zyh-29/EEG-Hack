"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Box,
  Camera,
  Cctv,
  CreditCard,
  Images,
  LayoutDashboard,
  Lock,
  LogOut,
  Package,
  Search,
  ShieldAlert,
  Tag,
} from "lucide-react";
import { useHealth } from "@/hooks/use-health";
import { useAuth } from "@/hooks/use-auth";
import { usePlan } from "@/hooks/use-plan";
import { PlanBadge } from "@/components/billing/plan-badge";
import { cn } from "@/lib/cn";
import { StatusDot, type DotTone } from "@/components/ui/status-dot";
import { Logo } from "./logo";

// `feature`: the plan feature a page needs (shows a lock when the plan lacks it).
const NAV: { href: string; label: string; icon: typeof Camera; feature?: string }[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/camera", label: "Camera", icon: Camera },
  { href: "/cameras", label: "Cameras", icon: Cctv },
  { href: "/inventory", label: "Inventory", icon: Package },
  { href: "/space", label: "3D space", icon: Box },
  { href: "/memories", label: "Memories", icon: Images },
  { href: "/items", label: "My items", icon: Tag, feature: "my_items" },
  { href: "/search", label: "Search", icon: Search },
  { href: "/room-3d", label: "3D room", icon: Box, feature: "room_3d" },
  { href: "/theft", label: "Theft check", icon: ShieldAlert, feature: "theft_check" },
  { href: "/plan", label: "Plan", icon: CreditCard },
];

function useLocked() {
  const { status } = usePlan();
  return (feature?: string) =>
    !!feature && !!status && status.enforced && !status.plan.features.includes(feature);
}

function PlanSummary() {
  const { status } = usePlan();
  if (!status) return null;
  const q = status.questions;
  const left =
    q.day_limit === null ? null : Math.max(0, Math.min(q.day_limit - q.today, (q.week_limit ?? Infinity) - q.this_week));
  return (
    <Link
      href="/plan"
      className="mb-2 flex items-center justify-between rounded-lg border border-border bg-bg/60 px-3 py-2 text-xs text-muted hover:border-border-strong"
    >
      <span className="flex items-center gap-2">
        <PlanBadge tier={status.plan.id} name={status.plan.name} />
        plan
      </span>
      <span className="font-mono text-[10.5px]">{left === null ? "∞ questions" : `${left} question${left === 1 ? "" : "s"} left`}</span>
    </Link>
  );
}

function isActive(pathname: string, href: string) {
  return href === "/"
    ? pathname === "/"
    : pathname === href || pathname.startsWith(`${href}/`);
}

function BackendStatus() {
  const { health, error, loading } = useHealth();
  let tone: DotTone = "neutral";
  let label = "Checking backend";
  if (!loading) {
    if (error || !health) {
      tone = "danger";
      label = "Backend offline";
    } else if (health.status === "healthy") {
      tone = "success";
      label = "Backend connected";
    } else {
      tone = "warning";
      label = "Backend degraded";
    }
  }
  return (
    <div className="space-y-2.5 rounded-lg border border-border bg-bg/60 p-3">
      <div className="flex items-center gap-2 text-xs text-muted">
        <StatusDot tone={tone} pulse={tone === "success"} />
        {label}
      </div>
      {health && (
        <dl className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono text-[10.5px] text-subtle">
          <dt>storage</dt>
          <dd className="text-right text-muted">{health.storage_mode}</dd>
          <dt>vision</dt>
          <dd className="text-right text-muted">
            {health.vision_mode}
            {health.vision_status !== "ready" && ` (${health.vision_status})`}
          </dd>
          <dt>search</dt>
          <dd className="text-right text-muted">
            {health.semantic_search === "ready"
              ? "meaning"
              : health.semantic_search === "not_loaded"
                ? "loading"
                : "keywords"}
          </dd>
          <dt>items</dt>
          <dd className="text-right text-muted">
            {health.item_recognition === "ready"
              ? "recognizing"
              : health.item_recognition === "not_loaded"
                ? "loading"
                : "off"}
          </dd>
          <dt>env</dt>
          <dd className="text-right text-muted">{health.environment}</dd>
        </dl>
      )}
    </div>
  );
}

function AccountRow({ compact = false }: { compact?: boolean }) {
  const { enabled, email, signOut } = useAuth();
  if (!enabled) return null;
  return (
    <div
      className={cn(
        "flex items-center gap-2 text-xs text-muted",
        compact ? "" : "mb-2 px-2",
      )}
    >
      {!compact && (
        <span className="min-w-0 flex-1 truncate" title={email ?? undefined}>
          {email}
        </span>
      )}
      <button
        type="button"
        onClick={() => void signOut()}
        className="flex items-center gap-1 hover:text-fg"
      >
        <LogOut className="size-3.5" /> Sign out
      </button>
    </div>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const isLocked = useLocked();
  return (
    <>
      {/* Desktop */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-border bg-surface px-3 py-4 md:flex">
        <Link href="/" className="mb-6 px-2 py-1">
          <Logo />
        </Link>
        <nav className="flex flex-col gap-0.5" aria-label="Main">
          {NAV.map(({ href, label, icon: Icon, feature }) => {
            const active = isActive(pathname, href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors",
                  active
                    ? "bg-white/[0.07] text-fg"
                    : "text-muted hover:bg-white/[0.04] hover:text-fg",
                )}
              >
                <Icon className="size-4" strokeWidth={1.75} />
                {label}
                {isLocked(feature) && <Lock className="ml-auto size-3 text-subtle" aria-label="Upgrade to unlock" />}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto">
          <AccountRow />
          <PlanSummary />
          <BackendStatus />
        </div>
      </aside>

      {/* Mobile */}
      <header className="sticky top-0 z-20 border-b border-border bg-surface/95 backdrop-blur md:hidden">
        <div className="flex h-12 items-center px-4">
          <Link href="/">
            <Logo />
          </Link>
          <div className="ml-auto">
            <AccountRow compact />
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-2" aria-label="Main">
          {NAV.map(({ href, label, icon: Icon, feature }) => {
            const active = isActive(pathname, href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs whitespace-nowrap transition-colors",
                  active ? "bg-white/[0.08] text-fg" : "text-muted",
                )}
              >
                <Icon className="size-3.5" />
                {label}
                {isLocked(feature) && <Lock className="size-2.5 text-subtle" />}
              </Link>
            );
          })}
        </nav>
      </header>
    </>
  );
}
