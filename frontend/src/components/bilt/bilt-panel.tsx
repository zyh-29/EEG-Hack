"use client";

import { useCallback, useEffect, useState } from "react";
import { BadgeCheck, CreditCard, ExternalLink, LogOut, RefreshCw } from "lucide-react";
import { api } from "@/services/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { OptionSwitch } from "@/components/simulator/shared/options-menu";
import { cn } from "@/lib/cn";
import type { BiltMemberPart, BiltStatus } from "@/types";

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** Bilt account state for any page: hook so the plan page and Home share one shape. */
export function useBilt() {
  const [status, setStatus] = useState<BiltStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await api.biltStatus());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach Bilt");
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(refresh, 0);
    return () => clearTimeout(t);
  }, [refresh]);
  return { status, setStatus, error, refresh };
}

function cardLine(s: BiltStatus): { tone: "success" | "warning" | "neutral"; text: string } {
  if (s.free_until && s.free_source === "bilt_card") {
    return { tone: "success", text: `Bilt Card confirmed. Home and Business are free until ${formatDay(s.free_until)}.` };
  }
  if (s.card.has_card === false) return { tone: "neutral", text: "No Bilt Card found." };
  if (s.card.has_card === null && s.card.checked_at) return { tone: "warning", text: "Bilt couldn't confirm a card just now. Try the check again." };
  if (s.free_until) return { tone: "success", text: `Free until ${formatDay(s.free_until)} (grace period after your last card check).` };
  return { tone: "neutral", text: "Sign in with Bilt. If you have a Bilt Card, Home and Business are free." };
}

/** The JSON objects in an MCP tool's text (some tools answer with several). */
function parseParts(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (text[i] === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          out.push(JSON.parse(text.slice(start, i + 1)) as Record<string, unknown>);
        } catch {
          // not JSON after all
        }
      }
    }
  }
  return out;
}

function find(obj: unknown, keys: string[]): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (keys.includes(k)) return v;
    const deeper = find(v, keys);
    if (deeper !== undefined) return deeper;
  }
  return undefined;
}

/** Plain words for what Bilt returned, instead of raw JSON. */
function readable(label: string, part: BiltMemberPart): string {
  if (part.error) return part.error;
  const text = part.text ?? "";
  const objs = parseParts(text);
  if (!objs.length) return text || "Nothing returned";
  if (label === "Offers") {
    const offers = find(objs, ["offers"]);
    if (Array.isArray(offers)) {
      const titles = offers.map((o) => (o && typeof o === "object" ? String((o as Record<string, unknown>).title ?? "") : "")).filter(Boolean);
      return titles.length ? `${titles.length} offer${titles.length === 1 ? "" : "s"}: ${titles.slice(0, 2).join("; ")}` : "No offers right now";
    }
  }
  if (label === "Your home") {
    const leases = find(objs, ["leases"]);
    if (Array.isArray(leases) && leases.length === 0) return "No lease on file with Bilt";
  }
  if (label === "Points") {
    const points = find(objs, ["pointsBalance", "points_balance", "balance", "points"]);
    if (typeof points === "number") return `${points.toLocaleString()} points`;
  }
  const failed = objs.find((o) => o.success === false && typeof o.error === "string");
  if (failed) return String(failed.error);
  return text;
}

// What a Bilt Cardholder's panel looks like, for the demo switch only. Always
// labelled as sample values on screen; never stored or sent anywhere.
const DEMO_MEMBER: Record<string, string> = {
  Points: "48,250 points · Gold status · 1,920 earned this month",
  "Your home": "Unit 12B · Rent $2,450 due Jan 1 · Autopay on",
  Offers: "3 offers: 2x points on Rent Day; Free month of Recall Home",
};
const DEMO_CARD = "Bilt Mastercard ending 4821 · in good standing";

function MemberPart({ label, part, demo }: { label: string; part?: BiltMemberPart; demo?: boolean }) {
  if (!part && !demo) return null;
  return (
    <div className="min-w-0 rounded-xl bg-fill px-3 py-2">
      <p className="text-[11px] font-medium tracking-wide text-subtle uppercase">{label}</p>
      <p className="mt-0.5 line-clamp-3 text-xs break-words text-fg">{demo ? DEMO_MEMBER[label] : readable(label, part!)}</p>
    </div>
  );
}

/**
 * "Free with a Bilt Card": sign in with Bilt, run the card check, show points,
 * home and offers from the Member MCP, and the demo switch (never in production).
 */
export function BiltPanel({
  bilt,
  onPlanChanged,
  className,
}: {
  bilt: ReturnType<typeof useBilt>;
  onPlanChanged?: () => void;
  className?: string;
}) {
  const { status, setStatus, error } = bilt;
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const run = async (key: string, fn: () => Promise<BiltStatus | void>) => {
    setBusy(key);
    setActionError(null);
    try {
      const next = await fn();
      if (next) setStatus(next);
      onPlanChanged?.();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Bilt request failed");
    } finally {
      setBusy(null);
    }
  };

  const connect = () =>
    run("connect", async () => {
      const { url } = await api.biltConnect();
      window.location.href = url; // Bilt sign-in; comes back to /plan?bilt=connected
    });

  if (!status) {
    return error ? (
      <Card className={cn("p-5 text-sm text-danger", className)}>{error}</Card>
    ) : null;
  }
  const demo = status.card.demo && status.free_source === "bilt_demo";
  const line = demo && status.free_until
    ? { tone: "success" as const, text: `Bilt Card confirmed. Home and Business are free until ${formatDay(status.free_until)}.` }
    : cardLine(status);
  const member = status.member;

  return (
    <Card className={cn("space-y-4 p-5", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex size-10 items-center justify-center rounded-xl bg-fg text-bg">
            <CreditCard className="size-5" />
          </span>
          <div>
            <h2 className="text-base font-semibold text-fg">Free with a Bilt Card</h2>
            <p className="text-xs text-subtle">
              {status.connected ? "Signed in with Bilt" : "Not signed in with Bilt"}
              {status.card.checked_at && ` · card checked ${formatDay(status.card.checked_at)}`}
            </p>
          </div>
        </div>
        {status.free_until && (
          <Badge tone="success">
            <BadgeCheck className="size-3.5" />
            {status.free_source === "bilt_demo" ? "Demo cardholder" : "Bilt Cardholder"}
          </Badge>
        )}
      </div>

      <p className={cn("text-sm", line.tone === "success" ? "text-success" : line.tone === "warning" ? "text-warning" : "text-muted")}>
        {line.text}
      </p>

      {demo ? (
        <p className="text-xs text-subtle">
          {DEMO_CARD}
          <span className="ml-2 rounded-full bg-warning/12 px-2 py-0.5 text-[11px] text-warning">Sample values, demo mode</span>
          {status.card.checked_at && status.card.has_card === false && (
            <span className="mt-1 block">Real check: Bilt found no card on this account.</span>
          )}
        </p>
      ) : (
        status.card.evidence && status.card.has_card !== false && (
          <p className="text-xs text-subtle">
            What Bilt said{status.card.tool ? ` (${status.card.tool})` : ""}: {status.card.evidence}
          </p>
        )
      )}

      {status.free_until && status.whop_active && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-accent/10 px-3 py-2 text-xs text-fg">
          <span className="flex-1">You&apos;re covered by your Bilt Card, and you also pay through Whop. You can cancel that plan.</span>
          {status.whop_manage_url && (
            <a href={status.whop_manage_url} target="_blank" rel="noreferrer">
              <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />}>
                Cancel on Whop
              </Button>
            </a>
          )}
        </div>
      )}

      {(demo || (status.card.has_card === true && member && (member.points || member.home || member.offers))) && (
        <div className="grid gap-2 sm:grid-cols-3">
          <MemberPart label="Points" part={member?.points} demo={demo} />
          <MemberPart label="Your home" part={member?.home} demo={demo} />
          <MemberPart label="Offers" part={member?.offers} demo={demo} />
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {!status.connected ? (
          <Button variant="primary" loading={busy === "connect"} onClick={connect}>
            Sign in with Bilt
          </Button>
        ) : (
          <>
            <Button variant="primary" icon={<BadgeCheck className="size-4" />} loading={busy === "check"} onClick={() => run("check", api.biltCheckCard)}>
              Check my Bilt card
            </Button>
            <Button icon={<RefreshCw className="size-4" />} loading={busy === "member"} onClick={() => run("member", api.biltRefreshMember)}>
              Points and offers
            </Button>
            <Button variant="ghost" icon={<LogOut className="size-4" />} loading={busy === "out"} onClick={() => run("out", api.biltDisconnect)}>
              Sign out of Bilt
            </Button>
          </>
        )}
      </div>

      {status.demo_allowed && (
        <div className="rounded-xl border border-dashed border-border-strong px-3 py-1">
          <OptionSwitch
            label="Demo: act as a Bilt Cardholder"
            on={status.card.demo}
            onChange={(on) => run("demo", () => api.biltDemoCardholder(on))}
          />
        </div>
      )}

      {actionError && <p className="text-xs text-danger">{actionError}</p>}
    </Card>
  );
}
