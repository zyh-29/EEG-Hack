"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { api } from "@/services/api";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import { SearchBar } from "@/components/search/search-bar";
import { SearchResult } from "@/components/search/search-result";
import type { SearchResponse } from "@/types";

const EXAMPLES = ["Where did I leave my wallet?", "When did you last see my keys?", "Where is my laptop charger?"];

export function SearchView() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const initial = params.get("q") ?? "";

  const [result, setResult] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [barKey, setBarKey] = useState(0);
  const lastRun = useRef<string | null>(null);

  const run = useCallback(async (query: string) => {
    lastRun.current = query;
    setLoading(true);
    setError(null);
    try {
      const res = await api.search(query);
      if (lastRun.current === query) setResult(res);
    } catch (e) {
      if (lastRun.current === query) setError(e instanceof Error ? e.message : "Search failed");
    } finally {
      if (lastRun.current === query) setLoading(false);
    }
  }, []);

  // Run the query from the URL (?q=...) e.g. when arriving from the dashboard.
  useEffect(() => {
    if (!initial || lastRun.current === initial) return;
    const t = setTimeout(() => run(initial), 0);
    return () => clearTimeout(t);
  }, [initial, run]);

  const submit = (query: string) => {
    router.replace(`${pathname}?q=${encodeURIComponent(query)}`, { scroll: false });
    run(query);
  };

  return (
    <div className="space-y-8">
      <SearchBar key={`${initial}-${barKey}`} size="lg" initialQuery={initial} onSearch={submit} loading={loading} autoFocus />

      {error && <ErrorState message={error} onRetry={() => lastRun.current && run(lastRun.current)} />}

      {loading && !result ? (
        <LoadingState label="Searching memories" />
      ) : result ? (
        <div className={loading ? "opacity-50 transition-opacity" : "transition-opacity"}>
          <SearchResult result={result} />
        </div>
      ) : (
        !error && (
          <Card>
            <EmptyState
              icon={<Search className="size-4" />}
              title="Ask about anything you've captured"
              description="Search matches your question against stored object labels and returns the most recent sighting with its image."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {EXAMPLES.map((q) => (
                    <button
                      key={q}
                      onClick={() => {
                        router.replace(`${pathname}?q=${encodeURIComponent(q)}`, { scroll: false });
                        setBarKey((k) => k + 1);
                      }}
                      className="rounded-full border border-border px-3 py-1.5 text-xs text-muted transition-colors hover:border-border-strong hover:text-fg"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              }
            />
          </Card>
        )
      )}
    </div>
  );
}
