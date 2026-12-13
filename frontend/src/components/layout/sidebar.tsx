"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CircleUserRound, Lock } from "lucide-react";
import { useHealth } from "@/hooks/use-health";
import { useAuth } from "@/hooks/use-auth";
import { useLocked, usePlan } from "@/hooks/use-plan";
import { PlanBadge } from "@/components/billing/plan-badge";
import { cn } from "@/lib/cn";
import { StatusDot, type DotTone } from "@/components/ui/status-dot";
import { Logo } from "./logo";
import { ThemeSwitch } from "./theme-switch";
import { useAppMode } from "@/hooks/use-app-mode";
import { isActive, navFor, type NavItem } from "./nav";

function PlanSummary() {
  const { status } = usePlan();
  if (!status?.enforced) return null; // plans are off: nothing to show
  return (
    <Link href="/plan" className="flex items-center justify-between rounded-xl bg-fill px-3 py-2.5 text-xs text-muted">
      {status.plan ? <PlanBadge tier={status.plan.id} name={status.plan.name} /> : <span className="text-danger">Trial ended</span>}
      <span>{status.state === "trial" ? "No card yet" : status.state === "free" ? "Upgrade" : status.state === "locked" ? "Pick a plan" : "Active"}</span>
    </Link>
  );
}

/** One line; the details are on the More page. */
function Connection() {
  const { health, error, loading } = useHealth();
  let tone: DotTone = "neutral";
  let label = "Connecting";
  if (!loading) {
    if (error || !health) [tone, label] = ["danger", "Recall is offline"];
    else if (health.status === "healthy") [tone, label] = ["success", "Connected"];
    else [tone, label] = ["warning", "Needs attention"];
  }
  return (
    <Link href="/more" className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs text-subtle hover:text-fg">
      <StatusDot tone={tone} />
      {label}
    </Link>
  );
}

function Account() {
  const pathname = usePathname();
  const { enabled, name, email } = useAuth();
  if (!enabled) return null;
  return (
    <Link
      href="/account"
      aria-current={pathname === "/account" ? "page" : undefined}
      title={email ?? undefined}
      className={cn(
        "flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs transition-colors",
        pathname === "/account" ? "bg-fill text-fg" : "text-muted hover:bg-fill",
      )}
    >
      <CircleUserRound className="size-[1.15rem] shrink-0 text-subtle" strokeWidth={1.9} />
      <span className="truncate">{name ?? email ?? "Account"}</span>
    </Link>
  );
}

function Group({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const isLocked = useLocked();
  return (
    <ul className="space-y-0.5">
      {items.map(({ href, label, icon: Icon, feature }) => {
        const active = isActive(pathname, href);
        return (
          <li key={href}>
            <Link
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors",
                active ? "bg-fill font-medium text-fg" : "text-muted hover:bg-fill",
              )}
            >
              <Icon className={cn("size-[1.15rem]", active ? "text-accent" : "text-subtle")} strokeWidth={1.9} />
              {label}
              {isLocked(feature) && <Lock className="ml-auto size-3.5 text-subtle" aria-label="Upgrade to unlock" />}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Computers and tablets; phones have the tab bar. */
export function Sidebar() {
  const { mode, businessType } = useAppMode();
  const nav = navFor(mode, businessType);
  return (
    <aside className="sticky top-0 hidden h-dvh w-[var(--sidebar)] shrink-0 flex-col overflow-y-auto overscroll-contain border-r border-border bg-bar py-5 pr-3 pl-[calc(env(safe-area-inset-left)+0.75rem)] md:flex">
      <Link href="/" className="mb-6 rounded-lg px-3">
        <Logo />
      </Link>
      <nav className="space-y-6" aria-label="Main">
        <Group items={nav.main} />
        <Group items={nav.library} />
        <Group items={nav.account} />
      </nav>
      <div className="mt-auto space-y-2 pt-6">
        <PlanSummary />
        <Account />
        <Connection />
        <ThemeSwitch />
      </div>
    </aside>
  );
}
