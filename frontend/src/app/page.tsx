"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Cctv, ChevronRight, Package } from "lucide-react";
import { api } from "@/services/api";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/state";
import { StatusDot } from "@/components/ui/status-dot";
import { SearchBar } from "@/components/search/search-bar";
import { MemoryCard } from "@/components/memory/memory-card";
import { MemoryDetail } from "@/components/memory/memory-detail";
import { RecentObjects } from "@/components/dashboard/recent-objects";
import { useAppMode } from "@/hooks/use-app-mode";
import { usePlan } from "@/hooks/use-plan";
import { BiltPanel, useBilt } from "@/components/bilt/bilt-panel";
import type { CameraInfo, Frame, RecallObject, Shelf } from "@/types";

interface HomeData {
  cameras: CameraInfo[];
  frames: Frame[];
  objects: RecallObject[];
  shelves: Shelf[];
}

const SHOWN_OBJECTS = 8;

export default function HomePage() {
  const router = useRouter();
  const [data, setData] = useState<HomeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Frame | null>(null);
  const [all, setAll] = useState(false);
  const { mode, businessType, businessName } = useAppMode();
  const business = mode === "business";
  const kind = businessType === "warehouse" ? "warehouse" : "store";
  const heading = mode === "home" ? "Find your things" : (businessName ?? `Your ${kind}`);
  const blurb =
    mode === "home"
      ? undefined
      : kind === "warehouse"
        ? "Stock levels across the warehouse, and where every product sits."
        : "What’s on the shelves, what needs restocking, and where it all is.";

  const load = useCallback(async () => {
    try {
      const [memories, objects, cameras, stock] = await Promise.all([
        api.listMemories(6),
        api.listObjects(),
        api.listCameras().catch(() => null),
        business ? api.inventory().catch(() => null) : null,
      ]);
      setData({
        cameras: cameras?.cameras ?? [],
        frames: memories.items,
        objects: objects.items,
        shelves: stock?.shelves ?? [],
      });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach Recall");
    }
  }, [business]);

  useEffect(() => {
    const t = setTimeout(load, 0);
    const poll = setInterval(load, 10_000); // keep camera status and new memories fresh
    return () => {
      clearTimeout(t);
      clearInterval(poll);
    };
  }, [load]);

  const loading = !data && !error;
  const objects = data?.objects ?? [];

  return (
    <>
      <PageHeader title={heading} description={blurb} />

      <SearchBar size="lg" onSearch={(q) => router.push(`/search?q=${encodeURIComponent(q)}`)} />

      {error && <ErrorState message={error} onRetry={load} className="mt-6" />}
      {data && <Status cameras={data.cameras} shelves={business ? data.shelves : []} />}

      <BiltSection home={mode === "home"} />

      <section className="mt-10">
        <SectionTitle
          title="Recently seen"
          action={
            objects.length > SHOWN_OBJECTS && (
              <button type="button" onClick={() => setAll((v) => !v)} className="-my-2.5 py-2.5 text-sm text-accent">
                {all ? "Show less" : "Show all"}
              </button>
            )
          }
        />
        {loading ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="aspect-square rounded-2xl" />
            ))}
          </div>
        ) : objects.length ? (
          <RecentObjects objects={all ? objects : objects.slice(0, SHOWN_OBJECTS)} />
        ) : (
          !error && (
            <Card>
              <EmptyState
                icon={<Cctv />}
                title="Nothing seen yet"
                description="Start a camera and the things it sees appear here."
                action={
                  <Link href="/cameras">
                    <Button variant="primary">Add a camera</Button>
                  </Link>
                }
              />
            </Card>
          )
        )}
      </section>

      {!!data?.frames.length && (
        <section className="mt-10">
          <SectionTitle
            title="Latest memories"
            action={
              <Link href="/memories" className="-my-2.5 py-2.5 text-sm text-accent">
                See all
              </Link>
            }
          />
          {/* Swipes sideways on phones. */}
          <div className="no-scrollbar -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-3 sm:gap-4 sm:overflow-visible sm:px-0">
            {data.frames.map((f) => (
              <div key={f.id} className="w-[68vw] max-w-72 shrink-0 snap-start sm:w-auto sm:max-w-none">
                <MemoryCard frame={f} onOpen={setSelected} />
              </div>
            ))}
          </div>
        </section>
      )}

      <MemoryDetail
        frame={selected}
        onClose={() => setSelected(null)}
        onDeleted={() => {
          setSelected(null);
          void load();
        }}
        onUpdated={(f) => {
          setSelected(f);
          void load();
        }}
      />
    </>
  );
}

/** Is anything watching, and does a shelf need attention? */
function Status({ cameras, shelves }: { cameras: CameraInfo[]; shelves: Shelf[] }) {
  const online = cameras.filter((c) => c.online).length;
  const restock = shelves.filter((s) => s.status === "low" || s.status === "empty");
  const row = "pressable flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-sm shadow-card";
  return (
    <div className="mt-4 flex flex-col gap-3 sm:flex-row">
      <Link href="/cameras" className={row}>
        <Cctv className="size-5 shrink-0 text-subtle" strokeWidth={1.75} />
        <span className="flex-1">
          {online ? `${online} camera${online === 1 ? "" : "s"} watching` : "No camera is watching"}
        </span>
        {online ? <StatusDot tone="success" pulse /> : <span className="text-accent">Start one</span>}
        <ChevronRight className="size-4 shrink-0 text-subtle" />
      </Link>
      {restock.length > 0 && (
        <Link href="/inventory" className={row}>
          <Package className="size-5 shrink-0 text-warning" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">Restock {restock.map((s) => s.product).join(", ")}</span>
          <ChevronRight className="size-4 shrink-0 text-subtle" />
        </Link>
      )}
    </div>
  );
}

/** Points, home and offers from Bilt, the card check, and (House) the way to Restock. */
function BiltSection({ home }: { home: boolean }) {
  const bilt = useBilt();
  const { refresh } = usePlan();
  return (
    <section className="mt-10">
      <SectionTitle
        title="Bilt"
        action={
          home && (
            <Link href="/restock" className="-my-2.5 py-2.5 text-sm text-accent">
              Restock with Bilt
            </Link>
          )
        }
      />
      <BiltPanel bilt={bilt} onPlanChanged={refresh} />
    </section>
  );
}
