"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import {
  BadgeCheck,
  Bell,
  Box,
  Camera,
  Check,
  ChevronDown,
  CreditCard,
  Download,
  ExternalLink,
  EyeOff,
  Infinity as InfinityIcon,
  Layers,
  Route,
  Search,
  ShieldAlert,
  Sparkles,
  Tag,
} from "lucide-react";
import { api } from "@/services/api";
import { useAppMode } from "@/hooks/use-app-mode";
import { usePlan } from "@/hooks/use-plan";
import { cn } from "@/lib/cn";
import { formatFull } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { BiltPanel, useBilt } from "@/components/bilt/bilt-panel";
import { Input } from "@/components/ui/input";
import { ErrorState, LoadingState } from "@/components/ui/state";
import type { BillingStatus, PaidTier, Plan } from "@/types";

/** Headline and one-line pitch per plan. The plan list itself comes from the server. */
const PITCH: Record<string, { headline: string; pitch: string; note: string; badge?: string }> = {
  free: {
    headline: "Find things, for free",
    pitch: "Cameras, questions and your history. No card, no end date.",
    note: "Search by meaning, alerts, My items, the 3D room and export come with Home.",
  },
  home: {
    headline: "Never lose things at home",
    pitch: "Unlimited cameras, objects and questions.",
    note: "Billed monthly by Whop. Cancel anytime.",
    badge: "Best for a house",
  },
  pro: {
    headline: "Keep watch over your shop",
    pitch: "Everything in Home, plus theft detection and guide-me.",
    note: "Features marked coming soon are included and unlock as they ship.",
    badge: "Best for a business",
  },
};

/** An icon for each highlight line, picked by what the line is about. */
function iconFor(text: string): ReactNode {
  const t = text.toLowerCase();
  const cls = "size-[1.125rem]";
  if (t.startsWith("everything in")) return <Check className={cls} />;
  if (t.includes("theft")) return <ShieldAlert className={cls} />;
  if (t.includes("guide")) return <Route className={cls} />;
  if (t.includes("camera")) return <Camera className={cls} />;
  if (t.includes("objects") || t.includes("unlimited")) return <InfinityIcon className={cls} />;
  if (t.includes("search")) return <Search className={cls} />;
  if (t.includes("my items")) return <Tag className={cls} />;
  if (t.includes("alert")) return <Bell className={cls} />;
  if (t.includes("3d")) return <Box className={cls} />;
  if (t.includes("export")) return <Download className={cls} />;
  if (t.includes("rooms") || t.includes("stores")) return <Layers className={cls} />;
  if (t.includes("blur")) return <EyeOff className={cls} />;
  return <Check className={cls} />;
}

/** "$49.99" -> small "$", then "49.99". */
function Price({ value, period = "/ month" }: { value: string | null; period?: string }) {
  const m = value?.match(/^(\D*)(.+)$/);
  return (
    <p className="flex items-baseline gap-1 text-fg">
      {m ? (
        <>
          <span className="self-start pt-1 text-sm">{m[1]}</span>
          <span className="text-[2.5rem] leading-none font-semibold tracking-tight tabular-nums">{m[2]}</span>
        </>
      ) : (
        <span className="text-[2.5rem] leading-none font-semibold">{value ?? "—"}</span>
      )}
      <span className="text-base text-subtle">{period}</span>
    </p>
  );
}

function timeLeft(ms: number): string {
  const hours = Math.max(0, Math.ceil(ms / 3_600_000));
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.ceil(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** Centered title over the cards; what it says depends on where the account stands. */
function Heading({ status }: { status: BillingStatus }) {
  const { plan, membership, state } = status;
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

  let title: string;
  let detail: string;
  if (state === "trial") {
    title = "Pick your plan";
    const left = now === null ? null : new Date(status.trial_ends_at).getTime() - now;
    detail =
      left === null
        ? `You're on the free trial until ${formatFull(status.trial_ends_at)}. No card needed until you pick a plan.`
        : `${timeLeft(left)} left in your free trial. No card needed until you pick a plan.`;
  } else if (state === "free") {
    title = "Upgrade your plan";
    detail = "Your free trial has ended, so you're on Free. Everything you saved is still here.";
  } else if (state === "locked") {
    title = "Pick a plan to keep using Recall";
    detail = "Your free trial has ended. Everything you saved is still here.";
  } else {
    title = plan?.id === "pro" ? "Your plan" : "Upgrade your plan";
    const when =
      membership?.source === "whop"
        ? membership.cancel_at_period_end && membership.current_period_end
          ? `ends ${formatFull(membership.current_period_end)}`
          : membership.current_period_end
            ? `renews ${formatFull(membership.current_period_end)}`
            : `Whop membership ${membership.status}`
        : membership?.source === "dev"
          ? "switched in demo mode (no payment)"
          : membership?.source === "bilt"
            ? `free with your Bilt Card${membership.current_period_end ? ` until ${formatFull(membership.current_period_end)}` : ""}`
            : "active";
    detail = plan ? `You're on ${plan.name}, ${when}.` : `Your plan is ${when}.`;
  }

  return (
    <header className="mx-auto max-w-2xl text-center">
      <h1 className="text-[2rem] leading-tight font-semibold tracking-tight text-balance text-fg sm:text-[2.5rem]">
        {title}
      </h1>
      <p className={cn("mt-3 text-sm", state === "locked" ? "text-danger" : "text-subtle")}>{detail}</p>
      {(membership?.manage_url || plan?.features.includes("export")) && (
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {membership?.manage_url && (
            <a href={membership.manage_url} target="_blank" rel="noreferrer">
              <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />}>
                Manage or cancel on Whop
              </Button>
            </a>
          )}
          {plan?.features.includes("export") && (
            <a href={api.exportUrl()} download>
              <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />}>
                Export history
              </Button>
            </a>
          )}
        </div>
      )}
      {!status.enforced && (
        <p className="mt-3 text-xs text-subtle">Plans are off on this server, so everything is unlocked.</p>
      )}
    </header>
  );
}

function PlanCard({
  plan,
  status,
  featured,
  highlight,
  biltFree,
}: {
  plan: Plan;
  status: BillingStatus;
  featured: boolean;
  highlight: boolean;
  /** Home and Business are free right now thanks to a Bilt Card. */
  biltFree: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = (status.state === "active" || status.state === "free") && status.plan?.id === plan.id;
  const isFree = plan.id === "free";
  const paidLevel = status.state === "active" ? (status.plan?.level ?? 0) : 0;
  const buyable = status.whop_configured && plan.purchasable;
  const pitch = PITCH[plan.id] ?? { headline: plan.name, pitch: plan.tagline, note: "" };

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
    <article
      className={cn(
        "flex flex-col rounded-[1.75rem] border p-6 sm:p-7",
        featured
          ? "border-accent/45 bg-linear-to-b from-accent/8 to-accent/20 dark:from-accent/10 dark:to-accent/25"
          : "border-border-strong/60 bg-surface",
        highlight && "ring-2 ring-accent ring-offset-2 ring-offset-bg",
      )}
    >
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-fg">{plan.name}</h2>
        {current ? (
          <span className="rounded-full bg-fill px-3 py-1.5 text-xs font-medium text-muted">Current</span>
        ) : (
          featured && pitch.badge && (
            <span className="rounded-full bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent">{pitch.badge}</span>
          )
        )}
      </div>

      <p className="mt-5 text-[1.75rem] leading-tight text-balance font-semibold tracking-tight text-fg">{pitch.headline}</p>
      <p className="mt-1.5 text-sm text-muted md:min-h-[2.625rem]">{pitch.pitch}</p>

      <div className="mt-6">
        {current ? (
          <Button className="w-full border border-border-strong bg-transparent" disabled>
            Your current plan
          </Button>
        ) : isFree ? (
          // Free can't be bought: it's where an account lands when the trial or a paid plan ends.
          <Button className="w-full border border-border-strong bg-transparent" disabled>
            {status.state === "trial" ? "Yours when the trial ends" : "Cancel your plan to switch"}
          </Button>
        ) : plan.level < paidLevel && status.membership?.manage_url ? (
          <a href={status.membership.manage_url} target="_blank" rel="noreferrer" className="block">
            <Button className="w-full">Switch on Whop</Button>
          </a>
        ) : buyable ? (
          <Button
            variant={featured ? "primary" : "secondary"}
            className="w-full"
            loading={busy}
            onClick={buy}
            icon={featured ? <Sparkles className="size-4" /> : undefined}
          >
            {status.state === "active" || status.state === "free" ? `Upgrade to ${plan.name}` : `Choose ${plan.name}`}
          </Button>
        ) : (
          <Button className="w-full" disabled>
            {status.whop_configured ? "Not set up on Whop yet" : "Whop not set up yet"}
          </Button>
        )}
        {error && <p className="mt-2 text-xs text-danger">{error}</p>}
        {!isFree &&
          (biltFree ? (
            <p className="mt-2 flex items-center justify-center gap-1.5 text-xs font-medium text-success">
              <BadgeCheck className="size-3.5" /> Free with your Bilt Card
            </p>
          ) : (
            <a href="#bilt" className="mt-2 flex min-h-9 items-center justify-center gap-1.5 text-xs font-medium text-accent">
              <CreditCard className="size-3.5" /> Free with a Bilt Card
            </a>
          ))}
      </div>

      <div className="mt-6">
        <Price value={plan.price_monthly} period={isFree ? "forever" : "/ month"} />
      </div>

      <ul className="mt-6 flex-1 space-y-3.5 text-sm">
        {plan.highlights.map((h) => {
          const soon = h.endsWith("(coming soon)");
          const label = soon ? h.slice(0, -"(coming soon)".length).trim() : h;
          return (
            <li key={h} className="flex gap-3 text-fg">
              <span className={cn("mt-px shrink-0", featured ? "text-accent" : "text-muted")}>{iconFor(h)}</span>
              <span>
                {label}
                {soon && <span className="ml-1.5 text-xs text-subtle">Coming soon</span>}
              </span>
            </li>
          );
        })}
      </ul>

      {pitch.note && <p className="mt-8 text-xs text-subtle">{pitch.note}</p>}
    </article>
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
    { state: "pro", label: "Business (no payment)" },
  ];
  return (
    <div className="rounded-2xl border border-dashed border-border-strong px-5 py-4">
      <p className="text-xs text-subtle">Demo controls (hidden in production). They change the plan without Whop.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {options.map((o) => (
          <Button key={o.state} size="sm" variant="ghost" loading={busy === o.state} onClick={() => run(o.state)}
            disabled={o.state !== "trial" && o.state !== "locked" && status.state === "active" && status.plan?.id === o.state}>
            {o.label}
          </Button>
        ))}
      </div>
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
    </div>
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
      <p className="text-xs text-subtle">Paste the membership ID from your Whop receipt. It starts with mem_.</p>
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
  const { mode } = useAppMode();
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(params.get("checkout") === "done");
  const startState = useRef<string | null>(null);
  const highlight = params.get("highlight");
  const bilt = useBilt();
  const biltBack = params.get("bilt");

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

  // The plan that fits the account type is the featured one.
  const featuredId = mode === "business" ? "pro" : "home";

  return (
    <div className={cn("mx-auto space-y-8 pt-2 md:pt-6", plans.length > 2 ? "max-w-6xl" : "max-w-4xl")}>
      {waiting && (
        <div className="rounded-2xl bg-accent/10 px-4 py-3 text-center text-sm text-fg" role="status">
          Thanks! Waiting for Whop to confirm your payment. Your plan updates here automatically.
        </div>
      )}

      {biltBack && (
        <div
          role="status"
          className={cn("rounded-2xl px-4 py-3 text-center text-sm", biltBack === "connected" ? "bg-success/12 text-success" : "bg-danger/12 text-danger")}
        >
          {biltBack === "connected"
            ? "Signed in with Bilt. Your card check is below."
            : biltBack === "cancelled"
              ? "Bilt sign-in was cancelled."
              : "Bilt sign-in didn't finish. Try again."}
        </div>
      )}

      <Heading status={status} />

      <div className={cn("grid gap-4 md:gap-5", plans.length > 2 ? "md:grid-cols-3" : "md:grid-cols-2")}>
        {plans.map((p) => (
          <PlanCard
            key={p.id}
            plan={p}
            status={status}
            featured={p.id === featuredId}
            highlight={highlight === p.id}
            biltFree={!!bilt.status?.free_until}
          />
        ))}
      </div>

      <div id="bilt" className="mx-auto max-w-2xl scroll-mt-6">
        <BiltPanel bilt={bilt} onPlanChanged={refresh} />
      </div>

      {status.whop_configured && (
        <details className="group mx-auto max-w-md text-center [&_summary::-webkit-details-marker]:hidden">
          <summary className="inline-flex min-h-11 items-center gap-1.5 text-sm text-fg underline decoration-border-strong underline-offset-4">
            Paid but your plan didn&apos;t change?
            <ChevronDown className="size-4 text-subtle transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-3 text-left">
            <SyncForm onSynced={setStatus} />
          </div>
        </details>
      )}

      {status.dev_override && <DemoControls status={status} onChanged={setStatus} />}
    </div>
  );
}
