"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Cctv, ExternalLink, Gamepad2, Globe, Package, RefreshCw, ShoppingCart, Store, TrendingUp } from "lucide-react";
import { ApiError, api } from "@/services/api";
import { usePlan } from "@/hooks/use-plan";
import { Locked } from "@/components/billing/locked";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, SectionTitle } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { simulatorShelves } from "@/lib/simulator-shelves";
import { cn } from "@/lib/cn";
import type {
  BuyLink,
  Restock,
  ShopProfile,
  Suggestion,
  SuggestionProfile,
  SuggestionRun,
  SuggestionListKind,
  SuggestionMode,
  SuggestionShelfSource,
  SuggestionSource,
  SuggestionSourceStatus,
  SuggestionWindow,
} from "@/types";

const POLL_MS = 1500;
const SOURCE_KEY = "recall.suggestions.source";
const WINDOW_KEY = "recall.suggestions.window";
const LIST_LABEL: Record<SuggestionListKind, string> = {
  best_sellers: "Best Sellers",
  movers: "Movers & Shakers",
  new_releases: "Hot New Releases",
  trending: "Trending",
};
const RUNNING = new Set(["profiling", "browsing", "scoring", "linking"]);

const PHASE: Record<string, string> = {
  profiling: "Reading your shelves…",
  browsing: "Cloud browsers are checking store bestseller lists…",
  scoring: "Matching products across stores and ranking them…",
  linking: "Finding where to buy each suggestion and checking the price…",
};

const SOURCE_TONE: Record<SuggestionSourceStatus, "neutral" | "accent" | "success" | "warning" | "danger"> = {
  queued: "neutral",
  searching: "accent",
  browsing: "accent",
  extracting: "accent",
  done: "success",
  skipped: "warning",
  failed: "danger",
};

type Mode = Exclude<SuggestionMode, "all">;

const MODE_PHASE: Record<Mode, Record<string, string>> = {
  restock: { ...PHASE, linking: "Finding where to buy more of what's selling out…" },
  trending: PHASE,
};

/** One kind of run (restock or trending): its latest result, polling while it works. */
function useRun(mode: Mode, onError: (message: string) => void) {
  const [run, setRun] = useState<SuggestionRun | null>(null);
  const runId = run?.id;
  const running = run ? RUNNING.has(run.status) : false;
  useEffect(() => {
    if (!runId || !running) return;
    const t = setInterval(() => {
      api
        .suggestionRun(runId)
        .then(setRun)
        .catch((e) => onError(e instanceof Error ? e.message : "Lost track of the run"));
    }, POLL_MS);
    return () => clearInterval(t);
  }, [runId, running, onError]);
  return { run, setRun, running, mode };
}

export function SuggestionsView() {
  const { status } = usePlan();
  const tier = status?.plan?.id;
  const [preview, setPreview] = useState<SuggestionProfile | null>(null);
  const [locked, setLocked] = useState<ApiError | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<Mode | null>(null);
  const [source, setSource] = useState<SuggestionShelfSource | null>(null);
  const [window_, setWindow] = useState<SuggestionWindow>("week");
  const loaded = useRef(false);
  const restock = useRun("restock", setError);
  const trending = useRun("trending", setError);
  const { setRun: setRestock } = restock;
  const { setRun: setTrending } = trending;

  useEffect(() => {
    // Where the shelves come from: ?source=, then the last choice, then the simulator (demo default).
    const fromUrl = new URLSearchParams(window.location.search).get("source");
    const saved = localStorage.getItem(SOURCE_KEY);
    const pick = fromUrl === "cameras" || fromUrl === "simulator" ? fromUrl : saved === "cameras" ? "cameras" : "simulator";
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads browser-only state once
    setSource(pick);
    if (localStorage.getItem(WINDOW_KEY) === "month") setWindow("month");
  }, []);

  const body = useCallback(() => (source === "simulator" ? simulatorShelves() : undefined), [source]);

  const chooseWindow = (next: SuggestionWindow) => {
    localStorage.setItem(WINDOW_KEY, next);
    setWindow(next);
  };

  const choose = (next: SuggestionShelfSource) => {
    localStorage.setItem(SOURCE_KEY, next);
    setPreview(null);
    setSource(next);
  };

  const load = useCallback(async () => {
    if (!source) return;
    try {
      const [p, lastRestock, lastTrending] = await Promise.all([
        api.suggestionProfile(body()),
        api.latestSuggestions("restock"),
        api.latestSuggestions("trending"),
      ]);
      setPreview(p);
      setRestock(lastRestock);
      setTrending(lastTrending);
      setLocked(null);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.isUpgrade) setLocked(e);
      else setError(e instanceof Error ? e.message : "Could not load suggestions");
    }
    loaded.current = true;
  }, [body, source, setRestock, setTrending]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load, tier]);

  async function start(mode: Mode) {
    setStarting(mode);
    setError(null);
    try {
      const shelves = body() ?? { source: "cameras" as const, products: [] };
      const run = await api.startSuggestions({ ...shelves, mode, ...(mode === "trending" ? { window: window_ } : {}) });
      (mode === "restock" ? setRestock : setTrending)(run);
    } catch (e) {
      if (e instanceof ApiError && e.isUpgrade) setLocked(e);
      else setError(e instanceof Error ? e.message : "Could not start");
    } finally {
      setStarting(null);
    }
  }

  if (locked) return <Locked title="Suggestions are locked" message={locked.message} tier={locked.requiredTier} />;
  if (!preview && !error) return <LoadingState />;

  const live = [restock, trending].find((r) => r.running)?.run;
  const profile = live?.profile ?? preview?.profile ?? trending.run?.profile ?? restock.run?.profile ?? null;
  const canRun = !!preview?.string_configured && !!profile?.stocked.length;
  const restockReady = (profile?.restock.length ?? 0) > 0;

  return (
    <div className="space-y-8">
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          label="Shelves from"
          value={source ?? "simulator"}
          onChange={choose}
          className="w-fit"
          options={[
            { value: "simulator", label: "Store simulator", icon: <Gamepad2 className="size-3.5" /> },
            { value: "cameras", label: "My cameras", icon: <Cctv className="size-3.5" /> },
          ]}
        />
        <p className="text-xs text-subtle">
          {source === "cameras"
            ? "Uses the products Recall's cameras have seen and your Inventory shelves."
            : "Uses every product on the store simulator's shelves, with its department, price and live stock."}
        </p>
      </div>

      {profile && <ProfileCard profile={profile} llm={live?.llm ?? preview?.llm ?? "mock"} />}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            icon={<Package className="size-4" />}
            loading={starting === "restock" || restock.running}
            disabled={!canRun || !restockReady}
            onClick={() => void start("restock")}
          >
            {restock.running ? "Finding restock…" : "Find Restock"}
          </Button>
          <Button
            variant="primary"
            icon={<TrendingUp className="size-4" />}
            loading={starting === "trending" || trending.running}
            disabled={!canRun}
            onClick={() => void start("trending")}
          >
            {trending.running ? "Finding trending…" : "Find Trending"}
          </Button>
          <Segmented
            label="Trend window"
            value={window_}
            onChange={chooseWindow}
            className="w-fit"
            options={[
              { value: "week", label: "Past week" },
              { value: "month", label: "Past month" },
            ]}
          />
        </div>
        {preview && !preview.string_configured && (
          <p className="text-sm text-subtle">Set STRING_API_KEY on the server to let Recall read store sites.</p>
        )}
        {preview?.string_configured && !profile?.stocked.length && (
          <p className="text-sm text-subtle">
            {source === "simulator"
              ? "The store simulator has no products on its shelves."
              : "Point a camera at your shelves first so Recall knows what you sell."}
          </p>
        )}
        {canRun && (
          <p className="text-xs text-subtle">
            <span className="text-fg">Find Restock</span>{" "}
            {restockReady
              ? `looks up where to buy more of ${profile!.restock.map((r) => r.name).join(", ")}.`
              : "turns on once a product has at least half of its shelf sold."}{" "}
            <span className="text-fg">Find Trending</span> reads one random, recent store list per category (Best Sellers
            update hourly, Movers &amp; Shakers covers the last 24 hours, plus Hot New Releases) and picks products that fit a {profile!.store_type}.
            Products Recall saw climbing in the past {window_} rank higher.
          </p>
        )}
      </div>

      <RestockSection run={restock.run} running={restock.running} />
      <TrendingSection run={trending.run} running={trending.running} />
    </div>
  );
}

function RunProgress({ run, mode }: { run: SuggestionRun; mode: Mode }) {
  const running = RUNNING.has(run.status);
  const phaseSources = run.sources.filter((s) => (run.status === "linking" || mode === "restock" ? s.kind === "link" : s.kind !== "link"));
  return (
    <>
      {running && <p className="text-sm text-subtle">{MODE_PHASE[mode][run.status]}</p>}
      {run.status === "failed" && run.error && <ErrorState message={run.error} />}
      {(running || run.status === "failed") && phaseSources.length > 0 && (
        <BrowserGrid
          title={run.status === "linking" ? "Finding where to buy" : running ? "Browsers at work" : "Stores checked"}
          sources={phaseSources}
          live={running}
        />
      )}
    </>
  );
}

function RestockSection({ run, running }: { run: SuggestionRun | null; running: boolean }) {
  if (!run) return null;
  return (
    <section className="space-y-3">
      <SectionTitle title="Restock what's selling" />
      {(running || run.status === "failed") && <RunProgress run={run} mode="restock" />}
      {run.status === "done" &&
        (run.restock.length === 0 ? (
          <Card>
            <EmptyState icon={<Package className="size-4" />} title="Nothing to restock" description="Every shelf still has plenty left." />
          </Card>
        ) : (
          <ul className="space-y-3">
            {run.restock.map((item) => (
              <RestockCard key={item.name} item={item} />
            ))}
          </ul>
        ))}
    </section>
  );
}

function TrendingSection({ run, running }: { run: SuggestionRun | null; running: boolean }) {
  if (!run) return null;
  return (
    <section className="space-y-3">
      <SectionTitle title="Trending to stock next" />
      {(running || run.status === "failed") && <RunProgress run={run} mode="trending" />}
      {run.status === "done" && (
        <>
          {run.suggestions.length === 0 ? (
            <Card>
              <EmptyState
                icon={<Store className="size-4" />}
                title="Nothing stood out this time"
                description="The stores' bestsellers didn't fit your shelves. Try again later, as trends move every day."
              />
            </Card>
          ) : (
            <ol className="space-y-3">
              {run.suggestions.map((s, i) => (
                <SuggestionCard key={s.key} suggestion={s} rank={i + 1} window={run.window ?? "week"} />
              ))}
            </ol>
          )}
          <StoresChecked sources={run.sources} />
        </>
      )}
    </section>
  );
}

function ProfileCard({ profile, llm }: { profile: ShopProfile; llm: string }) {
  return (
    <Card>
      <CardHeader
        title={profile.summary || profile.store_type}
        description={[
          `Based on ${profile.stocked.length} product${profile.stocked.length === 1 ? "" : "s"} ${profile.source === "simulator" ? "on the simulator's shelves" : "seen on your shelves"}`,
          profile.price_band,
        ]
          .filter(Boolean)
          .join(" · ")}
        action={
          <Badge tone={profile.confidence >= 0.6 ? "success" : "warning"}>
            {Math.round(profile.confidence * 100)}% sure{llm === "mock" ? " · rules" : ""}
          </Badge>
        }
      />
      <div className="space-y-3 px-5 pt-2 pb-5">
        {profile.categories.map((c) => (
          <div key={c.name}>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
              <span className="font-medium text-fg capitalize">{c.name}</span>
              <span className="text-xs text-subtle">{Math.round(c.share * 100)}% of shelf</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-fill">
              <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(4, c.share * 100)}%` }} />
            </div>
            <p className="mt-1 truncate text-xs text-subtle">{c.items.join(", ")}</p>
          </div>
        ))}
        {profile.fast_movers.length > 0 && (
          <p className="text-xs text-fg">
            <span className="text-subtle">Selling fast: </span>
            {profile.fast_movers.join(", ")}
          </p>
        )}
        {profile.coarse_labels.length > 0 && (
          <p className="text-xs text-warning">
            Some labels are too general to say much ({profile.coarse_labels.join(", ")}). Add them as My items for
            sharper suggestions.
          </p>
        )}
      </div>
    </Card>
  );
}

function BrowserGrid({ title, sources, live }: { title: string; sources: SuggestionSource[]; live: boolean }) {
  return (
    <section>
      <SectionTitle title={title} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {/* A failed list falls back to another of the same store, so store and category
            repeat. Sources are only ever added at the end: the position tells them apart. */}
        {sources.map((s, i) => (
          <Card key={`${s.kind}-${s.category}-${i}`} className="overflow-hidden">
            <div className="flex items-center justify-between gap-2 px-4 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-fg">{s.source}</p>
                <p className={cn("truncate text-xs text-subtle", s.kind === "trend" && "capitalize")}>
                  {s.category}
                  {s.kind === "trend" && s.list_kind ? ` · ${LIST_LABEL[s.list_kind]}` : ""}
                </p>
              </div>
              <Badge tone={SOURCE_TONE[s.status]}>{s.status}</Badge>
            </div>
            <div className="relative aspect-video bg-fill">
              {s.watch_url && live && (s.status === "browsing" || s.status === "extracting") ? (
                <iframe
                  src={s.watch_url}
                  title={`Live browser on ${s.source}`}
                  className="absolute inset-0 size-full border-0"
                  allow="clipboard-write"
                  sandbox="allow-scripts allow-same-origin"
                />
              ) : (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-4 text-center text-xs text-subtle">
                  <Globe className="size-5" />
                  {s.status === "done"
                    ? s.kind === "link"
                      ? "Product page found"
                      : `${s.offers} product${s.offers === 1 ? "" : "s"} read`
                    : s.error ??
                      (s.status === "queued"
                        ? "Waiting for a free browser"
                        : s.status === "failed" || s.status === "skipped"
                          ? "Not found"
                          : s.status === "searching"
                            ? "Searching…"
                            : "Opening…")}
                </div>
              )}
            </div>
          </Card>
        ))}
      </div>
    </section>
  );
}

function money(value: number | null, currency: string | null): string | null {
  if (value == null) return null;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "USD" }).format(value);
  } catch {
    return `$${value.toFixed(2)}`;
  }
}

function SuggestionCard({ suggestion: s, rank, window }: { suggestion: Suggestion; rank: number; window: SuggestionWindow }) {
  const price = money(s.price, s.currency);
  const climb = s.evidence.find((e) => e.rank_change)?.rank_change ?? null;
  return (
    <li>
      <Card className="px-5 py-4">
        <div className="flex items-start gap-4">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent/12 text-sm font-semibold text-accent">
            {rank}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="line-clamp-2 min-w-0 flex-1 text-base font-semibold text-fg" title={s.name}>
                {s.name}
              </p>
              {price && <p className="text-sm font-medium text-fg">{price}</p>}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {s.brand && <Badge>{s.brand}</Badge>}
              <Badge tone={s.relation === "complement" ? "success" : s.relation === "substitute" ? "warning" : "neutral"}>
                {s.relation === "complement" ? "Pairs with your stock" : s.relation === "substitute" ? "Overlaps your stock" : "New for you"}
              </Badge>
              {climb != null && (
                <Badge tone={climb > 0 ? "accent" : "neutral"}>
                  {climb > 0 ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" />}
                  {Math.abs(climb)} places this {window}
                </Badge>
              )}
              {s.evidence.some((e) => e.list_kind === "movers") && <Badge tone="accent">Hot in the last 24 h</Badge>}
              {s.stores > 1 && <Badge tone="accent">{s.stores} stores</Badge>}
              {s.margin != null && <Badge tone="success">~{Math.round(s.margin * 100)}% margin</Badge>}
            </div>
            <p className="mt-2 text-sm text-fg">
              <span className="text-subtle">Trending: </span>
              {s.trend_reason}
            </p>
            <BuyLinks suggestion={s} />
            {s.fit_reason && (
              <p className="mt-0.5 text-sm text-fg">
                <span className="text-subtle">Fits: </span>
                {s.fit_reason}
              </p>
            )}
            <details className="mt-2 text-xs text-subtle">
              <summary className="cursor-pointer select-none text-accent">Sources and scores</summary>
              <div className="mt-2 grid grid-cols-4 gap-2">
                {(["trend", "fit", "margin", "demand"] as const).map((k) => (
                  <div key={k}>
                    <p className="capitalize">{k}</p>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-fill">
                      <div className="h-full rounded-full bg-accent" style={{ width: `${(s.scores[k] ?? 0) * 100}%` }} />
                    </div>
                  </div>
                ))}
              </div>
              <ul className="mt-3 space-y-1">
                {s.evidence.map((e, i) => (
                  <li key={`${e.source}-${i}`} className="flex flex-wrap items-center gap-x-2">
                    <span className="font-medium text-fg">
                      {e.source}
                      {e.list_kind ? ` · ${LIST_LABEL[e.list_kind]}` : ""}
                    </span>
                    {e.rank != null && <span>#{e.rank}{e.rank_category ? ` in ${e.rank_category}` : ""}</span>}
                    {e.price != null && <span>{money(e.price, s.currency)}</span>}
                    <span>checked {new Date(e.fetched_at).toLocaleString()}</span>
                    {e.url && (
                      <a href={e.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-accent">
                        open <ExternalLink className="size-3" />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </div>
      </Card>
    </li>
  );
}

function RestockCard({ item }: { item: Restock }) {
  const left = item.max ? Math.max(0, Math.min(1, (item.stock ?? 0) / item.max)) : null;
  const shopPrice = money(item.shop_price, item.buy?.currency ?? null);
  return (
    <li>
      <Card className="px-5 py-4">
        <div className="flex items-start gap-4">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-warning/12 text-warning">
            <RefreshCw className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="min-w-0 flex-1 text-base font-semibold text-fg">{item.name}</p>
              {shopPrice && <p className="text-sm text-subtle">You sell at {shopPrice}</p>}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {item.category && <Badge>{item.category}</Badge>}
              <Badge tone="warning">{Math.round(item.sold_share * 100)}% sold</Badge>
              {item.trending && (
                <Badge tone="accent">
                  <TrendingUp className="size-3" /> Trending {item.trending}
                </Badge>
              )}
              {item.margin != null && <Badge tone="success">~{Math.round(item.margin * 100)}% margin at wholesale</Badge>}
            </div>
            {left != null && (
              <div className="mt-2 max-w-sm">
                <div className="h-1.5 overflow-hidden rounded-full bg-fill">
                  <div className="h-full rounded-full bg-warning" style={{ width: `${Math.max(3, left * 100)}%` }} />
                </div>
                <p className="mt-1 text-xs text-subtle">{item.reason}</p>
              </div>
            )}
            {(item.buy || item.wholesale) && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {item.buy && <BuyButton link={item.buy} primary label="Buy" />}
                {item.wholesale && <BuyButton link={item.wholesale} label="Wholesale" />}
              </div>
            )}
          </div>
        </div>
      </Card>
    </li>
  );
}

function BuyLinks({ suggestion: s }: { suggestion: Suggestion }) {
  if (!s.buy && !s.wholesale) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {s.buy && <BuyButton link={s.buy} primary label="Buy" />}
      {s.wholesale && <BuyButton link={s.wholesale} label="Wholesale" />}
    </div>
  );
}

function BuyButton({ link, label, primary = false }: { link: BuyLink; label: string; primary?: boolean }) {
  const price = money(link.price, link.currency);
  const checked = link.checked_at ? new Date(link.checked_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
  const detail =
    link.kind === "search"
      ? `Search ${link.source}`
      : [link.source, price, link.in_stock === false ? "out of stock" : link.in_stock ? "in stock" : null].filter(Boolean).join(" · ");
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noopener noreferrer"
      title={link.verified && checked ? `Checked by String at ${checked}` : link.kind === "search" ? "No exact page found; opens the store's search" : "Opens the store's page"}
      className={cn(
        "pressable inline-flex min-h-9 items-center gap-1.5 rounded-full px-4 text-xs font-medium",
        primary ? "bg-accent text-white" : "bg-fill text-fg",
      )}
    >
      {primary ? <ShoppingCart className="size-3.5" /> : <Package className="size-3.5" />}
      {label}
      <span className={cn("font-normal", primary ? "text-white/80" : "text-subtle")}>{detail}</span>
      {link.verified && <span className={cn("font-normal", primary ? "text-white/80" : "text-success")}>✓</span>}
      <ExternalLink className="size-3" />
    </a>
  );
}

function StoresChecked({ sources }: { sources: SuggestionSource[] }) {
  const failed = sources.filter((s) => s.kind !== "link" && s.status !== "done");
  if (failed.length === 0) return null;
  return (
    <p className="mt-3 px-1 text-xs text-subtle">
      Couldn&apos;t read {failed.map((s) => s.source).filter((v, i, a) => a.indexOf(v) === i).join(", ")} this time.
    </p>
  );
}
