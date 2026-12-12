"use client";

import { useCallback, useEffect, useState } from "react";
import { Package, Plus } from "lucide-react";
import { api } from "@/services/api";
import { formatRelative } from "@/lib/format";
import { AddShelf } from "@/components/inventory/add-shelf";
import { ShelfCard, STATUS } from "@/components/inventory/shelf-card";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/state";
import type { Inventory, StockEvent } from "@/types";

const POLL_MS = 2000;

export default function InventoryPage() {
  const [data, setData] = useState<Inventory | null>(null);
  const [events, setEvents] = useState<StockEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0); // set after mount (no clock reads during prerender)
  const [adding, setAdding] = useState(false);
  const [online, setOnline] = useState<Set<string>>(new Set()); // cameras sending pictures

  const load = useCallback(async () => {
    try {
      const [inventory, history, cameras] = await Promise.all([
        api.inventory(),
        api.stockEvents(),
        api.listCameras().catch(() => null),
      ]);
      if (cameras) setOnline(new Set(cameras.cameras.filter((c) => c.online).map((c) => c.device_id)));
      setData(inventory);
      setEvents(history.events);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the inventory");
    }
    setNow(Date.now());
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch, then polling
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const shelves = data?.shelves ?? [];
  const restock = shelves
    .filter((s) => s.status === "low" || s.status === "empty")
    .sort((a, b) => (a.level ?? 0) - (b.level ?? 0));
  const addButton = (
    <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setAdding(true)}>
      Add shelf
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Inventory"
        description="Your cameras watch the shelves and say what to restock."
        actions={shelves.length > 0 && addButton}
      />

      {error && <ErrorState message={error} onRetry={load} className="mb-6" />}
      {data && data.recognition !== "ready" && (
        <Card className="mb-6 p-4 text-sm text-muted">
          {data.recognition === "disabled"
            ? "Stock levels need VISION_MODE=yolo_world (and ITEM_RECOGNITION=true) in backend/.env."
            : data.recognition === "error"
              ? "The recognition model failed to load; see the backend terminal."
              : "The recognition model is loading (first start downloads ~85 MB)…"}
        </Card>
      )}
      {!data && !error && <LoadingState label="Loading inventory" />}

      {data && shelves.length === 0 && (
        <Card>
          <EmptyState
            icon={<Package className="size-4" />}
            title="No shelves yet"
            description="Point a fixed camera at a shelf, mark where each product goes, and take one photo of it full and one empty."
            action={addButton}
          />
        </Card>
      )}

      {shelves.length > 0 && (
        <div className="space-y-6">
          {restock.length > 0 && (
            <Card>
              <CardHeader title={`Restock now (${restock.length})`} />
              <ul className="divide-y divide-border">
                {restock.map((s) => (
                  <li key={s.id} className="flex items-center gap-3 px-5 py-3 text-sm">
                    <span className="min-w-0 flex-1 truncate">{s.product}</span>
                    <span className="hidden truncate text-xs text-subtle sm:block">{s.camera_name ?? s.device_id}</span>
                    <span className="w-10 text-right text-xs text-muted tabular-nums">{s.level}%</span>
                    {s.status && <Badge tone={STATUS[s.status].tone}>{STATUS[s.status].label}</Badge>}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <div className="grid items-start gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {shelves.map((s) => (
              <ShelfCard key={s.id} shelf={s} now={now} online={online.has(s.device_id)} onChanged={load} />
            ))}
          </div>
          <p className="text-xs text-subtle">
            Levels are how full the front of the shelf looks, not an exact count. Products hidden behind others can&apos;t be seen.
          </p>

          {events.length > 0 && (
            <Card>
              <CardHeader title="Stock changes" />
              <ul className="divide-y divide-border">
                {events.map((e) => (
                  <li key={e.id} className="flex items-center gap-3 px-5 py-2.5 text-xs">
                    <span className="min-w-0 flex-1 truncate text-fg">
                      {e.product} {e.status === "ok" ? "was restocked" : e.status === "low" ? "ran low" : "ran out"}
                    </span>
                    <span className="text-muted tabular-nums">{e.level}%</span>
                    <span className="w-28 text-right text-subtle">{now > 0 && formatRelative(e.at, now)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      {adding && <AddShelf shelves={shelves} onClose={() => setAdding(false)} onAdded={() => void load()} />}
    </>
  );
}
