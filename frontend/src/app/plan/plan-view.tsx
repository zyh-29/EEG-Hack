"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Check, Download, ExternalLink, Eye, Plus, X } from "lucide-react";
import { api } from "@/services/api";
import { usePlan } from "@/hooks/use-plan";
import { cn } from "@/lib/cn";
import { formatFull } from "@/lib/format";
import { PlanBadge } from "@/components/billing/plan-badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/state";
import type { BillingPeriod, BillingStatus, Plan, Watchlist } from "@/types";

function Meter({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex justify-between text-xs">
        <span className="text-muted">{label}</span>
        <span className="font-mono text-fg">{limit === null ? `${used} · unlimited` : `${used} / ${limit}`}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className={cn("h-full rounded-full", pct >= 100 ? "bg-danger" : "bg-accent")}
          style={{ width: limit === null ? "100%" : `${pct}%`, opacity: limit === null ? 0.25 : 1 }}
        />
      </div>
    </div>
  );
}

function CurrentPlan({ status }: { status: BillingStatus }) {
  const { plan, membership, questions } = status;
  return (
    <Card>
      <CardHeader
        title="Your plan"
        description={
          membership?.source === "whop"
            ? membership.cancel_at_period_end && membership.current_period_end
              ? `Ends ${formatFull(membership.current_period_end)}`
              : membership.current_period_end
                ? `Renews ${formatFull(membership.current_period_end)}`
                : `Whop membership ${membership.status}`
            : membership?.source === "dev"
              ? "Switched in development mode (no payment)"
              : "Free forever"
        }
        action={<PlanBadge tier={plan.id} name={plan.name} className="text-xs" />}
      />
      <div className="grid gap-5 px-5 py-5 sm:grid-cols-3">
        <Meter label="Questions today" used={questions.today} limit={questions.day_limit} />
        <Meter label="Questions this week" used={questions.this_week} limit={questions.week_limit} />
        <Meter label="Objects picked to watch" used={status.watchlist.length} limit={status.watchlist_limit} />
      </div>
      {(membership?.manage_url || plan.features.includes("export")) && (
        <div className="flex flex-wrap gap-2 border-t border-border px-5 py-3">
          {membership?.manage_url && (
            <a href={membership.manage_url} target="_blank" rel="noreferrer">
              <Button size="sm" icon={<ExternalLink className="size-3.5" />}>
                Manage or cancel on Whop
              </Button>
            </a>
          )}
          {plan.features.includes("export") && (
            <a href={api.exportUrl()} download>
              <Button size="sm" icon={<Download className="size-3.5" />}>
                Export history
              </Button>
            </a>
          )}
        </div>
      )}
      {!status.enforced && (
        <p className="border-t border-border px-5 py-3 text-xs text-warning">
          Plan limits are turned off on this backend (BILLING_ENFORCED=false).
        </p>
      )}
    </Card>
  );
}

function PlanCard({
  plan,
  status,
  period,
  highlight,
  onChanged,
}: {
  plan: Plan;
  status: BillingStatus;
  period: BillingPeriod;
  highlight: boolean;
  onChanged: (s: BillingStatus) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = status.plan.id === plan.id;
  const higher = plan.level > status.plan.level;
  const price = period === "yearly" && plan.price_yearly ? plan.price_yearly : plan.price_monthly;
  const unit = plan.id === "free" ? "" : period === "yearly" && plan.price_yearly ? "/yr" : "/mo";
  const buyable = plan.id !== "free" && status.whop_configured && plan.purchasable.includes(period);

  const buy = async () => {
    if (plan.id === "free") return;
    setBusy("buy");
    setError(null);
    try {
      const { url } = await api.checkout(plan.id, period);
      window.location.href = url; // Whop hosted checkout; comes back to /plan?checkout=done
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start checkout");
      setBusy(null);
    }
  };

  const devSwitch = async () => {
    setBusy("dev");
    setError(null);
    try {
      onChanged(await api.setDevTier(plan.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not switch plan");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      className={cn(
        "flex flex-col",
        current && "border-accent/50",
        highlight && !current && "ring-2 ring-accent/60",
      )}
    >
      <div className="space-y-1 border-b border-border px-5 py-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-fg">
            Level {plan.level} · {plan.name}
          </h2>
          {current && <PlanBadge tier={plan.id} name="Current" />}
        </div>
        <p className="text-xs text-subtle">{plan.tagline}</p>
        <p className="pt-2 text-2xl font-semibold tracking-tight text-fg">
          {price ?? "—"}
          <span className="text-sm font-normal text-subtle">{unit}</span>
        </p>
      </div>
      <ul className="flex-1 space-y-2 px-5 py-4 text-sm">
        {plan.highlights.map((h) => (
          <li key={h} className="flex gap-2 text-muted">
            <Check className="mt-0.5 size-3.5 shrink-0 text-success" />
            <span>{h}</span>
          </li>
        ))}
      </ul>
      <div className="space-y-2 px-5 pb-5">
        {error && <p className="text-xs text-danger">{error}</p>}
        {current ? (
          <Button className="w-full" disabled>
            Current plan
          </Button>
        ) : higher ? (
          buyable ? (
            <Button variant="primary" className="w-full" loading={busy === "buy"} onClick={buy}>
              Upgrade with Whop
            </Button>
          ) : (
            <Button className="w-full" disabled>
              {status.whop_configured ? `No ${period} plan set up` : "Whop not set up yet"}
            </Button>
          )
        ) : status.membership?.manage_url ? (
          <a href={status.membership.manage_url} target="_blank" rel="noreferrer" className="block">
            <Button className="w-full">Downgrade on Whop</Button>
          </a>
        ) : null}
        {status.dev_override && !current && (
          <Button variant="ghost" size="sm" className="w-full" loading={busy === "dev"} onClick={devSwitch}>
            Demo: switch without paying
          </Button>
        )}
      </div>
    </Card>
  );
}

function WatchlistCard({ status, onChanged }: { status: BillingStatus; onChanged: () => void }) {
  const [list, setList] = useState<Watchlist | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tier = status.plan.id;

  useEffect(() => {
    api.watchlist().then(setList).catch((e) => setError(e instanceof Error ? e.message : "Failed to load"));
  }, [tier]);

  const run = async (fn: () => Promise<Watchlist>) => {
    setBusy(true);
    setError(null);
    try {
      setList(await fn());
      setName("");
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  if (!list) return error ? <ErrorState message={error} /> : <LoadingState />;
  const full = list.limit !== null && list.names.length >= list.limit;
  return (
    <Card>
      <CardHeader
        icon={<Eye className="size-4" />}
        title="Objects to watch"
        description={
          list.manual
            ? `Your plan watches only the objects you pick here (up to ${list.limit}).`
            : list.limit
              ? `Your plan detects objects automatically, up to ${list.limit}. Pick objects here to watch exactly those instead.`
              : "Your plan watches every object it detects. Picking is optional."
        }
      />
      <div className="space-y-4 px-5 py-4">
        <div className="flex flex-wrap gap-2">
          {list.names.length === 0 && <p className="text-xs text-subtle">Nothing picked yet.</p>}
          {list.names.map((n, i) => (
            <span
              key={n}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs",
                list.limit !== null && i >= list.limit
                  ? "border-warning/30 text-warning line-through"
                  : "border-border text-fg",
              )}
              title={list.limit !== null && i >= list.limit ? "Over your plan's limit: not watched" : undefined}
            >
              {n}
              <button
                aria-label={`Stop watching ${n}`}
                disabled={busy}
                onClick={() => run(() => api.removeFromWatchlist(n))}
                className="text-subtle hover:text-fg"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void run(() => api.addToWatchlist(name.trim()));
          }}
        >
          <Input
            list="watch-suggestions"
            placeholder={full ? "Limit reached: remove one or upgrade" : "Add an object, e.g. keys"}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
          />
          <datalist id="watch-suggestions">
            {list.suggestions
              .filter((s) => !list.names.includes(s))
              .map((s) => (
                <option key={s} value={s} />
              ))}
          </datalist>
          <Button type="submit" icon={<Plus className="size-3.5" />} loading={busy} disabled={!name.trim()}>
            Watch
          </Button>
        </form>
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>
    </Card>
  );
}

function SyncForm({ onSynced }: { onSynced: (s: BillingStatus) => void }) {
  const [id, setId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          onSynced(await api.syncMembership(id.trim()));
          setId("");
        } catch (err) {
          setError(err instanceof Error ? err.message : "Could not find that membership");
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-xs text-subtle">
        Paid but your plan didn&apos;t change? Paste the membership ID from your Whop receipt (starts with mem_).
      </p>
      <div className="flex gap-2">
        <Input placeholder="mem_..." value={id} onChange={(e) => setId(e.target.value)} pattern="mem_[A-Za-z0-9]+" />
        <Button type="submit" loading={busy} disabled={!id.trim()}>
          Check
        </Button>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </form>
  );
}

export function PlanView() {
  const params = useSearchParams();
  const { status, refresh, setStatus } = usePlan();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [period, setPeriod] = useState<BillingPeriod>("monthly");
  const [waiting, setWaiting] = useState(params.get("checkout") === "done");
  const startTier = useRef<string | null>(null);
  const highlight = params.get("highlight");

  const load = useCallback(async () => {
    try {
      setPlans(await api.plans());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load plans");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  // Back from Whop checkout: the webhook usually lands within seconds.
  useEffect(() => {
    if (!waiting) return;
    const membershipId = params.get("membership_id");
    if (membershipId?.startsWith("mem_")) {
      api.syncMembership(membershipId).then(setStatus).catch(() => undefined);
    }
    let tries = 0;
    const id = setInterval(async () => {
      tries += 1;
      await refresh();
      if (tries >= 15) {
        clearInterval(id);
        setWaiting(false);
      }
    }, 2000);
    return () => clearInterval(id);
  }, [waiting, params, refresh, setStatus]);

  useEffect(() => {
    if (!status) return;
    if (startTier.current === null) startTier.current = status.plan.id;
    else if (waiting && status.plan.id !== startTier.current) {
      const t = setTimeout(() => setWaiting(false), 0);
      return () => clearTimeout(t);
    }
  }, [status, waiting]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!plans || !status) return <LoadingState label="Loading plans" />;
  const hasYearly = plans.some((p) => p.price_yearly);

  return (
    <div className="space-y-8">
      {waiting && (
        <div className="rounded-lg border border-accent/30 bg-accent/[0.06] px-4 py-3 text-sm text-fg">
          Thanks! Waiting for Whop to confirm your payment. Your plan updates here automatically.
        </div>
      )}

      <CurrentPlan status={status} />

      <section className="space-y-4">
        {hasYearly && (
          <div className="inline-flex rounded-lg border border-border p-0.5 text-xs">
            {(["monthly", "yearly"] as const).map((p) => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={cn(
                  "rounded-md px-3 py-1.5 capitalize transition-colors",
                  period === p ? "bg-white/[0.08] text-fg" : "text-muted hover:text-fg",
                )}
              >
                {p}
              </button>
            ))}
          </div>
        )}
        <div className="grid gap-4 lg:grid-cols-3">
          {plans.map((p) => (
            <PlanCard
              key={p.id}
              plan={p}
              status={status}
              period={period}
              highlight={highlight === p.id}
              onChanged={setStatus}
            />
          ))}
        </div>
        <p className="text-xs text-subtle">
          &quot;Coming soon&quot; features are included in the plan and unlock as they ship. People are blurred
          in stored photos on every plan.
        </p>
      </section>

      <WatchlistCard status={status} onChanged={refresh} />

      {status.whop_configured && (
        <Card className="px-5 py-4">
          <SyncForm onSynced={setStatus} />
        </Card>
      )}
    </div>
  );
}
