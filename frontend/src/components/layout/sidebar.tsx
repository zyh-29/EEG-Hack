"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Box,
  Camera,
  Cctv,
  Images,
  LayoutDashboard,
  LogOut,
  Package,
  Search,
  Tag,
} from "lucide-react";
import { useHealth } from "@/hooks/use-health";
import { useAuth } from "@/hooks/use-auth";
import { cn } from "@/lib/cn";
import { StatusDot, type DotTone } from "@/components/ui/status-dot";
import { Logo } from "./logo";

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/camera", label: "Camera", icon: Camera },
  { href: "/cameras", label: "Cameras", icon: Cctv },
  { href: "/inventory", label: "Inventory", icon: Package },
  { href: "/space", label: "3D space", icon: Box },
  { href: "/memories", label: "Memories", icon: Images },
  { href: "/items", label: "My items", icon: Tag },
  { href: "/search", label: "Search", icon: Search },
] as const;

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
  return (
    <>
      {/* Desktop */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-border bg-surface px-3 py-4 md:flex">
        <Link href="/" className="mb-6 px-2 py-1">
          <Logo />
        </Link>
        <nav className="flex flex-col gap-0.5" aria-label="Main">
          {NAV.map(({ href, label, icon: Icon }) => {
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
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto">
          <AccountRow />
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
          {NAV.map(({ href, label, icon: Icon }) => {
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
              </Link>
            );
          })}
        </nav>
      </header>
    </>
  );
}
