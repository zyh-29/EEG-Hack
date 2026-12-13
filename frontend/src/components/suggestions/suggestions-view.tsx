"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Package, TrendingUp } from "lucide-react";
import { ApiError, api } from "@/services/api";
import { usePlan } from "@/hooks/use-plan";
import { Locked } from "@/components/billing/locked";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { formatRelative } from "@/lib/format";
import { simulatorShelves } from "@/lib/simulator-shelves";
import { RestockList, TrendingList } from "./results";
import { RunProgress } from "./run-progress";
import { ShopCard } from "./shop-card";
import type { SuggestionMode, SuggestionProfile, SuggestionRun, SuggestionShelfSource, SuggestionWindow } from "@/types";

type Mode = Exclude<SuggestionMode, "all">;

const POLL_MS = 1500;
const SOURCE_KEY = "recall.suggestions.source";
const WINDOW_KEY = "recall.suggestions.window";

const isRunning = (run: SuggestionRun | null) => !!run && run.status !== "done" && run.status !== "failed";
const messageOf = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** The newest run of one kind, polled while it works, and the last one that
 * finished, so its results stay up while a new one runs. */
function useRun(onError: (message: string | null) => void) {
  const [run, setCurrent] = useState<SuggestionRun | null>(null);
  const [finished, setFinished] = useState<SuggestionRun | null>(null);
  const setRun = useCallback((next: SuggestionRun | null) => {
    setCurrent(next);
    if (next?.status === "done") setFinished(next);
  }, []);
  const runId = run?.id;
  const running = isRunning(run);
  useEffect(() => {
    if (!runId || !running) return;
    let lost = false;
    const t = setInterval(() => {
      api.suggestionRun(runId).then(
        (next) => {
          setRun(next);
          if (lost) onError(null); // only clears its own message
          lost = false;
        },
        (e) => {
          lost = true;
          onError(messageOf(e, "Lost track of the run"));
        },
      );
    }, POLL_MS);
    return () => clearInterval(t);
  }, [runId, running, onError, setRun]);
  return { run, setRun, finished, running };
}

export function SuggestionsView() {
  const { status } = usePlan();
  const tier = status?.plan?.id;
  const [preview, setPreview] = useState<SuggestionProfile | null>(null);
  const [locked, setLocked] = useState<ApiError | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<Mode | null>(null);
  const [source, setSource] = useState<SuggestionShelfSource | null>(null);
  const [trendWindow, setTrendWindow] = useState<SuggestionWindow>("week");
  const [tab, setTab] = useState<Mode | null>(null);
  const loadId = useRef(0);
  const restock = useRun(setError);
  const trending = useRun(setError);
  const { setRun: setRestock } = restock;
  const { setRun: setTrending } = trending;

  useEffect(() => {
    // Where the shelves come from: ?source=, then the last choice, then the simulator (demo default).
    const wanted = new URLSearchParams(window.location.search).get("source") ?? localStorage.getItem(SOURCE_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads browser-only state once
    setSource(wanted === "cameras" ? "cameras" : "simulator");
    if (localStorage.getItem(WINDOW_KEY) === "month") setTrendWindow("month");
  }, []);

  const load = useCallback(async () => {
    if (!source) return;
    const id = ++loadId.current;
    try {
      const [profile, lastRestock, lastTrending] = await Promise.all([
        api.suggestionProfile(source === "simulator" ? simulatorShelves() : undefined),
        api.latestSuggestions("restock"),
        api.latestSuggestions("trending"),
      ]);
      if (id !== loadId.current) return; // switched shelves meanwhile
      setPreview(profile);
      setRestock(lastRestock);
      setTrending(lastTrending);
      setLocked(null);
      setError(null);
    } catch (e) {
      if (id !== loadId.current) return;
      if (e instanceof ApiError && e.isUpgrade) setLocked(e);
      else setError(messageOf(e, "Could not load suggestions"));
    }
  }, [source, setRestock, setTrending]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load, tier]);

  const chooseSource = (next: SuggestionShelfSource) => {
    localStorage.setItem(SOURCE_KEY, next);
    setSource(next);
  };

  const chooseWindow = (next: SuggestionWindow) => {
    localStorage.setItem(WINDOW_KEY, next);
    setTrendWindow(next);
  };

  async function start(mode: Mode) {
    setStarting(mode);
    setError(null);
    try {
      const shelves = source === "simulator" ? simulatorShelves() : { source: "cameras" as const, products: [] };
      const run = await api.startSuggestions({ ...shelves, mode, ...(mode === "trending" && { window: trendWindow }) });
      (mode === "restock" ? setRestock : setTrending)(run);
    } catch (e) {
      if (e instanceof ApiError && e.isUpgrade) setLocked(e);
      else setError(messageOf(e, "Could not start"));
    } finally {
      setStarting(null);
    }
  }

  if (locked) return <Locked title="Suggestions are locked" message={locked.message} tier={locked.requiredTier} />;
  if (!preview || !source) return error ? <ErrorState message={error} onRetry={() => void load()} /> : <LoadingState />;

  const { profile } = preview;
  // Results for the other shelves (simulator or cameras) don't belong here.
  const forThisShop = (run: SuggestionRun | null) => (run && (!run.profile || run.profile.source === profile.source) ? run : null);
  const found = { restock: forThisShop(restock.finished), trending: forThisShop(trending.finished) };
  // What is low right now, with the links from the last search.
  const low = profile.restock.map((item) => {
    const known = found.restock?.restock.find((r) => r.name === item.name);
    return known ? { ...item, buy: known.buy, wholesale: known.wholesale, margin: known.margin, trending: known.trending } : item;
  });
  const picks = found.trending?.suggestions ?? [];
  const shown = tab ?? (low.length > 0 ? "restock" : "trending");
  const { run, running } = shown === "restock" ? restock : trending;
  const failed = run?.status === "failed" ? forThisShop(run) : null;
  // Not while the other shelves are still loading.
  const ready = preview.string_configured && profile.stocked.length > 0 && profile.source === source;
  const unread = [...new Set(found.trending?.sources.filter((s) => s.kind === "trend" && s.status !== "done").map((s) => s.source))];
  const count = (n: number) => (n > 0 ? ` (${n})` : "");

  return (
    <div className="space-y-6">
      {error && <ErrorState message={error} onRetry={() => void load()} />}
      <ShopCard profile={profile} source={source} onSource={chooseSource} />

      <Segmented
        label="Suggestions"
        value={shown}
        onChange={setTab}
        className="sm:w-fit"
        options={[
          {
            value: "restock",
            label: `Restock${count(low.length)}`,
            icon: restock.running ? <Spinner className="size-3.5" /> : <Package className="size-3.5" />,
          },
          {
            value: "trending",
            label: `Trending${count(picks.length)}`,
            icon: trending.running ? <Spinner className="size-3.5" /> : <TrendingUp className="size-3.5" />,
          },
        ]}
      />

      {shown === "restock" ? (
        <Panel
          title="Running low"
          description={profile.source === "cameras" ? "Shelves your cameras see as low or empty." : "Products with at least half of their shelf sold."}
          updated={found.restock?.finished_at}
          action={
            <Button
              variant="primary"
              loading={starting === "restock" || running}
              disabled={!ready || low.length === 0}
              onClick={() => void start("restock")}
            >
              {running ? "Looking…" : found.restock ? "Check prices again" : "Find where to buy"}
            </Button>
          }
        />
      ) : (
        <Panel
          title="Worth stocking next"
          description={`Products climbing store bestseller lists that fit a ${profile.store_type}.`}
          updated={found.trending?.finished_at}
          action={
            <>
              <Segmented
                label="Trend window"
                value={trendWindow}
                onChange={chooseWindow}
                options={[
                  { value: "week", label: "Week" },
                  { value: "month", label: "Month" },
                ]}
              />
              <Button variant="primary" loading={starting === "trending" || running} disabled={!ready} onClick={() => void start("trending")}>
                {running ? "Looking…" : found.trending ? "Refresh" : "Find trending"}
              </Button>
            </>
          }
        />
      )}

      {!preview.string_configured && (
        <p className="px-1 text-sm text-subtle">Set STRING_API_KEY on the server to let Recall read store sites.</p>
      )}
      {run && running && <RunProgress run={run} mode={shown} />}
      {failed?.error && <ErrorState message={failed.error} />}

      {shown === "restock" &&
        (low.length > 0 ? (
          <RestockList items={low} />
        ) : (
          <Empty icon={<Package />} title="Nothing to restock" description="Every shelf still has plenty left." />
        ))}
      {shown === "trending" &&
        (picks.length > 0 ? (
          <TrendingList items={picks} window={found.trending?.window ?? "week"} />
        ) : running || failed ? null : profile.stocked.length === 0 ? (
          <Empty
            icon={<TrendingUp />}
            title="No products yet"
            description={
              source === "simulator"
                ? "The store simulator has nothing on its shelves."
                : "Point a camera at your shelves so Recall knows what you sell."
            }
          />
        ) : found.trending ? (
          <Empty
            icon={<TrendingUp />}
            title="Nothing stood out this time"
            description="Today's bestsellers didn't fit your shelves. Lists change every day, so try again later."
          />
        ) : (
          <Empty icon={<TrendingUp />} title="See what's trending" description="Recall reads store bestseller lists and picks what fits your shop." />
        ))}
      {shown === "trending" && !running && unread.length > 0 && (
        <p className="px-1 text-xs text-subtle">Couldn&apos;t read every list from {unread.join(", ")} last time.</p>
      )}
    </div>
  );
}

function Panel({
  title,
  description,
  updated,
  action,
}: {
  title: string;
  description: string;
  updated?: string | null;
  action: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-1">
      <div className="min-w-0">
        <h2 className="text-[1.25rem] leading-tight font-semibold tracking-tight text-fg">{title}</h2>
        <p className="mt-1 text-xs text-subtle">
          {description}
          {updated && ` Last checked ${formatRelative(updated)}.`}
        </p>
      </div>
      <div className="flex items-center gap-2">{action}</div>
    </div>
  );
}

function Empty(props: { icon: ReactNode; title: string; description: string }) {
  return (
    <Card>
      <EmptyState {...props} />
    </Card>
  );
}
