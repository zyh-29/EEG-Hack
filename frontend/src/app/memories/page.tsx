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
        description={loading ? "Captured frames, newest first" : `${total} captured frame${total === 1 ? "" : "s"}, newest first`}
        actions={
          <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={load} disabled={loading}>
            Refresh
          </Button>
        }
      />

      {sources.length > 1 && (
        <div className="mb-6 flex flex-wrap gap-2" role="group" aria-label="Filter by camera">
          <FilterChip active={device === undefined} onClick={() => setDevice(undefined)}>
            All
          </FilterChip>
          {sources.map((s) => {
            const key = s.device_id ?? "manual";
            const label = s.device_id ? (s.name ?? names[s.device_id] ?? s.device_id) : "Manual captures";
            return (
              <FilterChip key={key} active={device === key} onClick={() => setDevice(key)}>
                {label} <span className="text-subtle">{s.frames}</span>
              </FilterChip>
            );
          })}
        </div>
      )}

      {error && <ErrorState message={error} onRetry={load} className="mb-6" />}

      {loading ? (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="aspect-[4/5] rounded-xl" />
          ))}
        </div>
      ) : frames.length === 0 && !error ? (
        <Card>
          <EmptyState
            icon={<Images className="size-4" />}
            title="No memories yet"
            description="Frames you capture with the camera appear here with their labels and locations."
            action={
              <Link href="/camera">
                <Button size="sm" variant="primary" icon={<Camera className="size-3.5" />}>
                  Open camera
                </Button>
              </Link>
            }
          />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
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
        "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors",
        active
          ? "border-fg bg-fg text-bg"
          : "border-border text-muted hover:border-border-strong hover:text-fg",
      )}
    >
      {children}
    </button>
  );
}
