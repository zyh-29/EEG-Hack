"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Camera, ChevronDown, Images, RefreshCw } from "lucide-react";
import { api } from "@/services/api";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/state";
import { MemoryCard } from "@/components/memory/memory-card";
import { MemoryDetail } from "@/components/memory/memory-detail";
import { cn } from "@/lib/cn";
import { titleCase } from "@/lib/format";
import { dayLabel } from "@/lib/journey";
import { groupMemories } from "@/lib/memory-groups";
import type { Frame, MemorySource, RecallObject } from "@/types";

const PAGE_SIZE = 24;

export function MemoriesView() {
  const [frames, setFrames] = useState<Frame[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Frame | null>(null);
  // undefined = all; "manual" = manual captures; otherwise a camera's device_id
  const [device, setDevice] = useState<string | undefined>(undefined);
  const [sources, setSources] = useState<MemorySource[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [objects, setObjects] = useState<RecallObject[]>([]);
  const [objectId, setObjectId] = useState<string | undefined>(undefined); // only pictures with this item
  const [opened, setOpened] = useState<Set<string>>(new Set()); // moments showing all their pictures
  const request = useRef(0); // ignores answers to a filter that has changed since

  const load = useCallback(async () => {
    const run = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const page = await api.listMemories(PAGE_SIZE, 0, device, objectId);
      if (run !== request.current) return;
      setFrames(page.items);
      setTotal(page.total);
    } catch (e) {
      if (run === request.current) setError(e instanceof Error ? e.message : "Could not load memories");
    } finally {
      if (run === request.current) setLoading(false);
    }
    // Filters: the items seen, and cameras that saved memories, named from the live camera list
    // when older frames don't carry a name. Failures here only hide the chips.
    try {
      const [src, cams, seen] = await Promise.all([
        api.memorySources(),
        api.listCameras().catch(() => null),
        api.listObjects().catch(() => null),
      ]);
      if (seen) setObjects([...seen.items].sort((a, b) => a.name.localeCompare(b.name)));
      setSources(src);
      if (cams) setNames(Object.fromEntries(cams.cameras.filter((c) => c.name).map((c) => [c.device_id, c.name!])));
    } catch {
      setSources([]);
    }
  }, [device, objectId]);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  const loadMore = async () => {
    const run = request.current;
    setLoadingMore(true);
    try {
      const page = await api.listMemories(PAGE_SIZE, frames.length, device, objectId);
      if (run !== request.current) return;
      setFrames((prev) => [...prev, ...page.items]);
      setTotal(page.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load more");
    } finally {
      setLoadingMore(false);
    }
  };

  const onDeleted = (id: string) => {
    setFrames((prev) => prev.filter((f) => f.id !== id));
    setTotal((t) => Math.max(0, t - 1));
  };

  const days = groupMemories(frames);
  const filtered = device !== undefined || objectId !== undefined;
  const unnamed = sources.filter((s) => s.device_id && !s.name && !names[s.device_id]);
  const sourceLabel = (s: MemorySource) => {
    if (!s.device_id) return "Saved by you";
    const name = s.name ?? names[s.device_id];
    if (name) return name;
    return unnamed.length > 1 ? `Unnamed camera ${unnamed.indexOf(s) + 1}` : "Unnamed camera";
  };

  return (
    <>
      <PageHeader
        title="Memories"
        description={loading ? undefined : `${total} picture${total === 1 ? "" : "s"}, newest first`}
        actions={
          <Button size="sm" aria-label="Refresh" title="Refresh" className="px-2.5!" icon={<RefreshCw className="size-4" />} onClick={load} disabled={loading} />
        }
      />

      {objects.length > 1 && (
        <label className="relative mb-3 inline-flex max-w-full items-center">
          <span className="sr-only">Show pictures with</span>
          <select
            value={objectId ?? ""}
            onChange={(e) => setObjectId(e.target.value || undefined)}
            className={cn(
              "min-h-9 max-w-full appearance-none truncate rounded-full py-1.5 pr-9 pl-4 text-xs font-medium",
              objectId ? "bg-fg text-bg" : "bg-fill text-fg",
            )}
          >
            <option value="">All items</option>
            {objects.map((o) => (
              <option key={o.id} value={o.id}>
                {titleCase(o.name)}
              </option>
            ))}
          </select>
          <ChevronDown className={cn("pointer-events-none absolute right-3 size-4", objectId ? "text-bg" : "text-subtle")} />
        </label>
      )}

      {sources.length > 1 && (
        <div className="no-scrollbar -mx-4 mb-6 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0" role="group" aria-label="Filter by camera">
          <FilterChip active={device === undefined} onClick={() => setDevice(undefined)}>
            All
          </FilterChip>
          {sources.map((s) => {
            const key = s.device_id ?? "manual";
            return (
              <FilterChip key={key} active={device === key} onClick={() => setDevice(key)}>
                {sourceLabel(s)} <span className="opacity-60">{s.frames}</span>
              </FilterChip>
            );
          })}
        </div>
      )}

      {error && <ErrorState message={error} onRetry={load} className="mb-6" />}

      {loading ? (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="aspect-[4/5] rounded-2xl" />
          ))}
        </div>
      ) : frames.length === 0 && !error && filtered ? (
        <Card>
          <EmptyState
            icon={<Images />}
            title="No pictures match"
            action={
              <Button
                size="sm"
                onClick={() => {
                  setDevice(undefined);
                  setObjectId(undefined);
                }}
              >
                Show all memories
              </Button>
            }
          />
        </Card>
      ) : frames.length === 0 && !error ? (
        <Card>
          <EmptyState
            icon={<Images className="size-4" />}
            title="No memories yet"
            description="Recall saves a picture when something appears, moves or disappears."
            action={
              <Link href="/cameras">
                <Button size="sm" variant="primary" icon={<Camera className="size-3.5" />}>
                  Add a camera
                </Button>
              </Link>
            }
          />
        </Card>
      ) : (
        <>
          <div className="space-y-8">
            {days.map(({ day, moments }) => (
              <section key={day}>
                <SectionTitle title={dayLabel(day)} />
                <div className="grid grid-cols-2 items-start gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4">
                  {moments.flatMap((moment) => {
                    // The oldest picture stays the same when newer ones join the moment.
                    const key = moment[moment.length - 1].id;
                    const open = opened.has(key);
                    return (open ? moment : moment.slice(0, 1)).map((f, i) => (
                      <div key={f.id}>
                        <MemoryCard frame={f} onOpen={setSelected} />
                        {i === 0 && moment.length > 1 && (
                          <button
                            type="button"
                            aria-expanded={open}
                            onClick={() =>
                              setOpened((prev) => {
                                const next = new Set(prev);
                                if (!next.delete(key)) next.add(key);
                                return next;
                              })
                            }
                            className="mt-1 min-h-8 px-3.5 text-xs text-accent"
                          >
                            {open ? "Show fewer" : `${moment.length - 1} more from then`}
                          </button>
                        )}
                      </div>
                    ));
                  })}
                </div>
              </section>
            ))}
          </div>
          {frames.length < total && (
            <div className="mt-8 flex justify-center">
              <Button size="sm" loading={loadingMore} onClick={loadMore}>
                Load more
              </Button>
            </div>
          )}
        </>
      )}

      <MemoryDetail
        frame={selected}
        onClose={() => setSelected(null)}
        onDeleted={onDeleted}
        onUpdated={(f) => {
          setSelected(f);
          setFrames((prev) => prev.map((p) => (p.id === f.id ? f : p)));
        }}
      />
    </>
  );
}

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "pressable flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-4 text-xs font-medium",
        active
          ? "bg-fg text-bg"
          : "bg-fill text-muted hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}
