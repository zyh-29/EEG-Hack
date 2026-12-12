"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Box, Camera, Cctv, Images, Server } from "lucide-react";
import { api } from "@/services/api";
import { useHealth } from "@/hooks/use-health";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/state";
import { StatusDot } from "@/components/ui/status-dot";
import { SearchBar } from "@/components/search/search-bar";
import { MemoryCard } from "@/components/memory/memory-card";
import { MemoryDetail } from "@/components/memory/memory-detail";
import { RecentObjects } from "@/components/dashboard/recent-objects";
import { StatTile } from "@/components/dashboard/stat-tile";
import type { CameraInfo, Frame, RecallObject, Stats } from "@/types";

interface DashboardData {
  stats: Stats;
  cameras: CameraInfo[];
  frames: Frame[];
  objects: RecallObject[];
}

export default function DashboardPage() {
  const router = useRouter();
  const { health, error: healthError, loading: healthLoading } = useHealth();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Frame | null>(null);

  const load = useCallback(async () => {
    try {
      const [stats, memories, objects, cameras] = await Promise.all([
        api.stats(),
        api.listMemories(6),
        api.listObjects(),
        api.listCameras().catch(() => ({ cameras: [] as CameraInfo[], online_seconds: 15 })),
      ]);
      setData({ stats, cameras: cameras.cameras, frames: memories.items, objects: objects.items.slice(0, 8) });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load dashboard");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    const poll = setInterval(load, 10_000); // keep camera status and new memories fresh
    return () => {
      clearTimeout(t);
      clearInterval(poll);
    };
  }, [load]);
  const camerasOnline = data?.cameras.filter((c) => c.online).length ?? 0;

  const backendTone = healthLoading ? "neutral" : !health ? "danger" : health.status === "healthy" ? "success" : "warning";
  const loading = !data && !error;

  return (
    <>
      <PageHeader title="Dashboard" description="Everything Recall remembers about your surroundings." />

      <div className="mb-8">
        <SearchBar size="lg" onSearch={(q) => router.push(`/search?q=${encodeURIComponent(q)}`)} />
      </div>

      {error && <ErrorState message={error} onRetry={load} className="mb-6" />}

      <div className="mb-8 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile label="Objects" icon={<Box className="size-3.5" />} value={data?.stats.objects ?? "–"} loading={loading} detail="Distinct labeled objects" />
        <StatTile label="Frames" icon={<Images className="size-3.5" />} value={data?.stats.frames ?? "–"} loading={loading} detail="Captured memories" />
        <StatTile
          label="Backend"
          icon={<Server className="size-3.5" />}
          value={
            <span className="flex items-center gap-2 text-base font-medium">
              <StatusDot tone={backendTone} />
              {healthLoading ? "Checking" : !health ? "Offline" : health.status === "healthy" ? "Connected" : "Degraded"}
            </span>
          }
          detail={health ? `db ${health.database} · storage ${health.storage}` : healthError ?? undefined}
        />
        <Link href="/cameras" className="block h-full rounded-xl transition-opacity hover:opacity-90">
          <StatTile
            label="Cameras"
            icon={<Cctv className="size-3.5" />}
            loading={loading}
            value={
              <span className="flex items-center gap-2 text-base font-medium">
                <StatusDot tone={camerasOnline > 0 ? "success" : "neutral"} pulse={camerasOnline > 0} />
                {camerasOnline} online
              </span>
            }
            detail={
              data?.cameras.length
                ? `${data.cameras.length} connected since start · view all`
                : "No cameras watching yet · add one"
            }
          />
        </Link>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.6fr_1fr]">
        <Card>
          <CardHeader
            title="Recent memories"
            icon={<Images className="size-4" />}
            action={
              <Link href="/memories" className="flex items-center gap-1 text-xs text-subtle transition-colors hover:text-fg">
                View all <ArrowUpRight className="size-3" />
              </Link>
            }
          />
          <div className="p-4">
            {loading ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {Array.from({ length: 3 }, (_, i) => (
                  <Skeleton key={i} className="aspect-[4/5] rounded-xl" />
                ))}
              </div>
            ) : data?.frames.length ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {data.frames.map((f) => (
                  <MemoryCard key={f.id} frame={f} onOpen={setSelected} />
                ))}
              </div>
            ) : (
              <EmptyState
                icon={<Camera className="size-4" />}
                title="Nothing captured yet"
                description="Capture your first frame to start building memory."
                action={
                  <Link href="/camera">
                    <Button size="sm" variant="primary">Open camera</Button>
                  </Link>
                }
              />
            )}
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Recently observed" icon={<Box className="size-4" />} />
            {loading ? (
              <div className="space-y-3 p-5">
                {Array.from({ length: 3 }, (_, i) => (
                  <Skeleton key={i} className="h-9" />
                ))}
              </div>
            ) : (
              <RecentObjects objects={data?.objects ?? []} />
            )}
          </Card>

          <Card>
            <CardHeader title="Environment" icon={<Server className="size-4" />} />
            {health ? (
              <dl className="grid grid-cols-2 gap-y-2.5 px-5 py-4 text-xs">
                <dt className="text-subtle">Mode</dt>
                <dd className="text-right">
                  <Badge tone={health.environment === "production" ? "success" : "warning"}>{health.environment}</Badge>
                </dd>
                <dt className="text-subtle">Storage</dt>
                <dd className="text-right font-mono text-muted">{health.storage_mode}</dd>
                <dt className="text-subtle">Vision</dt>
                <dd className="text-right font-mono text-muted">{health.vision_mode}</dd>
                <dt className="text-subtle">LLM</dt>
                <dd className="text-right font-mono text-muted">{health.llm_mode}</dd>
                <dt className="text-subtle">Auth</dt>
                <dd className="text-right font-mono text-muted">{health.dev_auth ? "dev user" : "required"}</dd>
                {health.errors.length > 0 && (
                  <dd className="col-span-2 mt-1 rounded-md bg-danger/[0.06] p-2 text-danger/90">{health.errors.join(" · ")}</dd>
                )}
              </dl>
            ) : (
              <p className="px-5 py-4 text-xs text-subtle">{healthError ?? "Checking backend"}</p>
            )}
          </Card>
        </div>
      </div>

      <MemoryDetail
        frame={selected}
        onClose={() => setSelected(null)}
        onDeleted={() => {
          setSelected(null);
          load();
        }}
        onUpdated={(f) => {
          setSelected(f);
          load();
        }}
      />
    </>
  );
}
