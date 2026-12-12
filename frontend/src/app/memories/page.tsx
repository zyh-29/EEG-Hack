"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Camera, Images, RefreshCw } from "lucide-react";
import { api } from "@/services/api";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/state";
import { MemoryCard } from "@/components/memory/memory-card";
import { MemoryDetail } from "@/components/memory/memory-detail";
import { cn } from "@/lib/cn";
import type { Frame, MemorySource } from "@/types";

const PAGE_SIZE = 24;

export default function MemoriesPage() {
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

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await api.listMemories(PAGE_SIZE, 0, device);
      setFrames(page.items);
      setTotal(page.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load memories");
    } finally {
      setLoading(false);
    }
    // Filter chips: cameras that saved memories, named from the live camera list
    // when older frames don't carry a name. Failures here only hide the chips.
    try {
      const [src, cams] = await Promise.all([api.memorySources(), api.listCameras().catch(() => null)]);
      setSources(src);
      if (cams) setNames(Object.fromEntries(cams.cameras.filter((c) => c.name).map((c) => [c.device_id, c.name!])));
    } catch {
      setSources([]);
    }
  }, [device]);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const page = await api.listMemories(PAGE_SIZE, frames.length, device);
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

  return (
    <>
      <PageHeader
        title="Memories"
        description={loading ? undefined : `${total} picture${total === 1 ? "" : "s"}, newest first`}
        actions={
          <Button size="sm" aria-label="Refresh" title="Refresh" className="px-2.5!" icon={<RefreshCw className="size-4" />} onClick={load} disabled={loading} />
        }
      />

      {sources.length > 1 && (
        <div className="no-scrollbar -mx-4 mb-6 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0" role="group" aria-label="Filter by camera">
          <FilterChip active={device === undefined} onClick={() => setDevice(undefined)}>
            All
          </FilterChip>
          {sources.map((s) => {
            const key = s.device_id ?? "manual";
            const label = s.device_id ? (s.name ?? names[s.device_id] ?? s.device_id) : "Saved by you";
            return (
              <FilterChip key={key} active={device === key} onClick={() => setDevice(key)}>
                {label} <span className="opacity-60">{s.frames}</span>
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
          <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-4">
            {frames.map((f) => (
              <MemoryCard key={f.id} frame={f} onOpen={setSelected} />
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
