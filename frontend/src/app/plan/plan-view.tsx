"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Check, Download, ExternalLink } from "lucide-react";
import { api } from "@/services/api";
import { usePlan } from "@/hooks/use-plan";
import { cn } from "@/lib/cn";
import { formatFull } from "@/lib/format";
import { PlanBadge } from "@/components/billing/plan-badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/state";
import type { BillingStatus, PaidTier, Plan } from "@/types";

function CurrentPlan({ status }: { status: BillingStatus }) {
  const { plan, membership, state } = status;
  const description =
    state === "trial"
      ? `Free Pro trial until ${formatFull(status.trial_ends_at)}. No card needed until you pick a plan.`
      : state === "locked"
        ? "Your free trial has ended. Pick Home or Pro below to keep using Recall."
        : membership?.source === "whop"
          ? membership.cancel_at_period_end && membership.current_period_end
            ? `Ends ${formatFull(membership.current_period_end)}`
            : membership.current_period_end
              ? `Renews ${formatFull(membership.current_period_end)}`
              : `Whop membership ${membership.status}`
          : membership?.source === "dev"
            ? "Switched in demo mode (no payment)"
            : "Active";
  return (
    <Card>
      <CardHeader
        title="Your plan"
        description={description}
        action={
          plan ? (
            <PlanBadge tier={plan.id} name={plan.name} className="text-xs" />
          ) : (
            <span className="text-xs font-medium text-danger">Trial ended</span>
          )
        }
      />
      {(membership?.manage_url || plan?.features.includes("export")) && (
        <div className="flex flex-wrap gap-2 px-5 py-3">
          {membership?.manage_url && (
            <a href={membership.manage_url} target="_blank" rel="noreferrer">
              <Button size="sm" icon={<ExternalLink className="size-3.5" />}>
                Manage or cancel on Whop
              </Button>
            </a>
          )}
          {plan?.features.includes("export") && (
            <a href={api.exportUrl()} download>
              <Button size="sm" icon={<Download className="size-3.5" />}>
                Export history
              </Button>
            </a>
          )}
        </div>
      )}
      {!status.enforced && (
        <p className="border-t border-border px-5 py-3 text-xs text-subtle">Plans are off on this server, so everything is unlocked.</p>
      )}
    </Card>
  );
}

function PlanCard({ plan, status, highlight }: { plan: Plan; status: BillingStatus; highlight: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = status.state === "active" && status.plan?.id === plan.id;
  const paidLevel = status.state === "active" ? (status.plan?.level ?? 0) : 0;
  const buyable = status.whop_configured && plan.purchasable;

  const buy = async () => {
    setBusy(true);
    setError(null);
    try {
      const { url } = await api.checkout(plan.id as PaidTier);
      window.location.href = url; // Whop hosted checkout (card entered there); comes back to /plan?checkout=done
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start checkout");
      setBusy(false);
    }
  };

  return (
    <Card className={cn("flex flex-col", current && "border-accent/50", highlight && !current && "ring-2 ring-accent/60")}>
      <div className="space-y-1 border-b border-border px-5 py-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-fg">{plan.name}</h2>
          {current && <PlanBadge tier={plan.id} name="Current" />}
        </div>
        <p className="text-xs text-subtle">{plan.tagline}</p>
        <p className="pt-2 text-2xl font-semibold tracking-tight text-fg">
          {plan.price_monthly ?? "—"}
          <span className="text-sm font-normal text-subtle">/mo</span>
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
        ) : plan.level < paidLevel && status.membership?.manage_url ? (
          <a href={status.membership.manage_url} target="_blank" rel="noreferrer" className="block">
            <Button className="w-full">Switch on Whop</Button>
          </a>
        ) : buyable ? (
          <Button variant="primary" className="w-full" loading={busy} onClick={buy}>
            {status.state === "active" ? `Upgrade to ${plan.name}` : `Choose ${plan.name}`}
          </Button>
        ) : (
          <Button className="w-full" disabled>
            {status.whop_configured ? "Not set up on Whop yet" : "Whop not set up yet"}
          </Button>
        )}
      </div>
    </Card>
  );
}

function DemoControls({ status, onChanged }: { status: BillingStatus; onChanged: (s: BillingStatus) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (state: "trial" | "locked" | PaidTier) => {
    setBusy(state);
    setError(null);
    try {
      onChanged(await api.setDevTier(state));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not switch");
    } finally {
      setBusy(null);
    }
  };
  const options: { state: "trial" | "locked" | PaidTier; label: string }[] = [
    { state: "trial", label: "Restart trial" },
    { state: "locked", label: "End trial now" },
    { state: "home", label: "Home (no payment)" },
    { state: "pro", label: "Pro (no payment)" },
  ];
  return (
    <Card className="space-y-3 px-5 py-4">
      <p className="text-xs text-subtle">Demo controls (hidden in production). They change the plan without Whop.</p>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <Button key={o.state} size="sm" variant="ghost" loading={busy === o.state} onClick={() => run(o.state)}
            disabled={o.state !== "trial" && o.state !== "locked" && status.state === "active" && status.plan?.id === o.state}>
            {o.label}
          </Button>
        ))}
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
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
  const [waiting, setWaiting] = useState(params.get("checkout") === "done");
  const startState = useRef<string | null>(null);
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
    const key = `${status.state}:${status.plan?.id ?? ""}`;
    if (startState.current === null) startState.current = key;
    else if (waiting && key !== startState.current) {
      const t = setTimeout(() => setWaiting(false), 0);
      return () => clearTimeout(t);
    }
  }, [status, waiting]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!plans || !status) return <LoadingState label="Loading plans" />;

  return (
    <div className="space-y-8">
      {waiting && (
        <div className="rounded-2xl bg-accent/10 px-4 py-3 text-sm text-fg">
          Thanks! Waiting for Whop to confirm your payment. Your plan updates here automatically.
        </div>
      )}

      <CurrentPlan status={status} />

      <section className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          {plans.map((p) => (
            <PlanCard key={p.id} plan={p} status={status} highlight={highlight === p.id} />
          ))}
        </div>
        <p className="text-xs text-subtle">
          Billed monthly by Whop; cancel anytime there. Your card is only needed when you pick a plan. &quot;Coming
          soon&quot; features are included and unlock as they ship.
        </p>
      </section>

      {status.dev_override && <DemoControls status={status} onChanged={setStatus} />}

      {status.whop_configured && (
        <Card className="px-5 py-4">
          <SyncForm onSynced={setStatus} />
        </Card>
      )}
    </div>
  );
}
