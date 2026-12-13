"use client";

import { useMemo, useState, type ReactNode } from "react";
import { ArrowUpDown, Cctv, MapPin, Search, Truck, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import type { ItemView, Snapshot, WarehouseEngine } from "./engine";
import { formatClock, type LogEntry } from "./sim";

const STATUS = {
  ok: { label: "In stock", tone: "success" },
  low: { label: "Low", tone: "warning" },
  out: { label: "Out", tone: "danger" },
} as const;

export function formatAgo(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.floor(m / 60)} h ${m % 60} min ago`;
}

function lastSeenText(item: ItemView): string {
  if (!item.lastSeen) return "Never seen by a camera";
  const where = item.lastSeen.transit ? " (being carried)" : "";
  return `Camera ${item.lastSeen.cam} at ${formatClock(item.lastSeen.t)}${where}`;
}

function matches(item: ItemView, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = `${item.name} ${item.code} ${item.bin ?? ""}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/* ---------- Locate ---------- */

const SUGGESTIONS = ["Bolts M8", "Monitor 27", "Paper towels", "Gloves", "Coffee"];

export function LocatePanel({ snap, engine }: { snap: Snapshot; engine: WarehouseEngine }) {
  const [query, setQuery] = useState("");
  const selected = snap.selectedSku != null ? snap.items[snap.selectedSku] : null;
  const results = query.trim() ? snap.items.filter((i) => matches(i, query)).slice(0, 8) : [];

  const pick = (sku: number) => {
    engine.selectSku(sku);
    setQuery("");
  };

  return (
    <div className="space-y-4 p-4">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-subtle" />
        <Input
          aria-label="Find an item"
          placeholder="Find an item, SKU or bin…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && results[0]) pick(results[0].sku);
          }}
          className="pl-10"
        />
      </div>

      {query.trim() && (
        <ul className="divide-y divide-border overflow-hidden rounded-xl bg-fill/50">
          {results.length === 0 && <li className="px-3.5 py-3 text-xs text-subtle">Nothing matches “{query}”.</li>}
          {results.map((i) => (
            <li key={i.sku}>
              <button
                type="button"
                onClick={() => pick(i.sku)}
                className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm hover:bg-fill"
              >
                <span className="min-w-0 flex-1 truncate">{i.name}</span>
                <span className="font-mono text-xs text-subtle">{i.bin ?? "—"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {!query.trim() && !selected && (
        <div className="space-y-3">
          <p className="text-sm text-subtle">Type what you&apos;re looking for, or tap a shelf on the map.</p>
          <div className="flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setQuery(s)}
                className="pressable min-h-9 rounded-full bg-fill px-3.5 text-xs text-fg"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}

      {selected && !query.trim() && <ItemDetail item={selected} snap={snap} onClear={() => engine.selectSku(null)} />}
    </div>
  );
}

function ItemDetail({ item, snap, onClear }: { item: ItemView; snap: Snapshot; onClear: () => void }) {
  const ago = item.lastSeen ? snap.t - item.lastSeen.t : null;
  const stale = !item.watched;
  return (
    <div className="animate-fade-in space-y-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-base leading-snug font-semibold text-fg">{item.name}</p>
          <p className="mt-0.5 font-mono text-xs text-subtle">{item.code}</p>
        </div>
        <button type="button" onClick={onClear} aria-label="Clear" className="-mt-1.5 -mr-1.5 flex size-10 shrink-0 items-center justify-center rounded-full text-subtle hover:bg-fill">
          <X className="size-4" />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Stat label="Bin" value={item.bin ?? "Unassigned"} mono accent />
        <Stat label="On hand" value={`${item.qty} ${item.unit}`} />
        <Stat label="Reorder at" value={`${item.reorder}`} />
        <Stat label="Status" value={<Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Badge>} />
      </div>

      <div className={cn("rounded-xl p-3.5 text-sm", stale ? "bg-warning/10" : "bg-success/10")}>
        <p className="flex items-center gap-2 font-medium text-fg">
          <Cctv className={cn("size-4", stale ? "text-warning" : "text-success")} />
          {item.watched ? "Watched live" : "Not in any camera's view"}
        </p>
        <p className="mt-1 text-xs text-muted">
          Last seen: {lastSeenText(item)}
          {ago != null && <span className="text-subtle"> · {formatAgo(ago)}</span>}
        </p>
        {stale && (
          <p className="mt-1.5 text-xs text-subtle">
            Its count is only as fresh as the last time a camera caught it. In Draw mode, point a camera down this aisle.
          </p>
        )}
      </div>

      {snap.route ? (
        <p className="flex items-start gap-2 text-sm text-muted">
          <MapPin className="mt-0.5 size-4 shrink-0 text-accent" />
          <span>
            {Math.round(snap.route.meters)} m from dock {snap.route.dock}, about {Math.max(5, Math.round(snap.route.meters / 1.4 / 5) * 5)} s on foot.
          </span>
        </p>
      ) : (
        item.bin && <p className="text-sm text-danger">No walkable route to this bin. Check the racks in Draw mode.</p>
      )}
    </div>
  );
}

function Stat({ label, value, mono, accent }: { label: string; value: ReactNode; mono?: boolean; accent?: boolean }) {
  return (
    <div className="rounded-xl bg-fill/60 px-3 py-2.5">
      <p className="text-[11px] font-medium tracking-wide text-subtle uppercase">{label}</p>
      <div className={cn("mt-0.5 text-sm font-semibold", mono && "font-mono", accent ? "text-accent" : "text-fg")}>{value}</div>
    </div>
  );
}

/* ---------- Restock ---------- */

export function needsRestock(items: ItemView[]): ItemView[] {
  return items
    .filter((i) => i.status !== "ok")
    .sort((a, b) => a.qty / a.reorder - b.qty / b.reorder || a.name.localeCompare(b.name));
}

export function RestockPanel({ snap, engine }: { snap: Snapshot; engine: WarehouseEngine }) {
  const list = needsRestock(snap.items);
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const [qty, setQty] = useState<Record<number, number>>({});
  const chosen = list.filter((i) => i.suggested > 0 && !skipped.has(i.sku));
  const inbound = snap.trucks.filter((t) => t.status !== "leaving");

  const order = () => {
    engine.restock(chosen.map((i) => ({ sku: i.sku, qty: qty[i.sku] ?? i.suggested })));
    setQty({});
    setSkipped(new Set());
  };

  return (
    <div className="space-y-4 p-4">
      {list.length === 0 ? (
        <p className="py-6 text-center text-sm text-subtle">Everything is above its reorder point.</p>
      ) : (
        <>
          <ul className="divide-y divide-border">
            {list.map((i) => {
              const canOrder = i.suggested > 0;
              const on = canOrder && !skipped.has(i.sku);
              return (
                <li key={i.sku} className="flex items-center gap-2 py-1.5 sm:gap-3">
                  <input
                    type="checkbox"
                    aria-label={`Order ${i.name}`}
                    className="my-2.5 size-5 shrink-0 accent-[var(--accent)]"
                    checked={on}
                    disabled={!canOrder}
                    onChange={(e) => {
                      const next = new Set(skipped);
                      if (e.target.checked) next.delete(i.sku);
                      else next.add(i.sku);
                      setSkipped(next);
                    }}
                  />
                  <button type="button" onClick={() => engine.selectSku(i.sku)} className="min-w-0 flex-1 text-left">
                    <span className="block truncate text-sm text-fg">{i.name}</span>
                    <span className="block text-xs text-subtle">
                      <span className="font-mono">{i.bin ?? "—"}</span> · {i.qty} {i.unit}, reorder at {i.reorder}
                      {i.onOrder > 0 && <span className="text-accent"> · {i.onOrder} on order</span>}
                    </span>
                  </button>
                  <Badge tone={STATUS[i.status].tone}>{STATUS[i.status].label}</Badge>
                  {canOrder ? (
                    <input
                      type="number"
                      min={0}
                      aria-label={`Quantity of ${i.name}`}
                      value={qty[i.sku] ?? i.suggested}
                      disabled={!on}
                      onChange={(e) => setQty({ ...qty, [i.sku]: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                      className="h-9 w-16 rounded-lg bg-fill px-2 text-right text-xs tabular-nums text-fg disabled:opacity-40"
                    />
                  ) : (
                    <span className="w-16 text-right text-xs text-subtle">ordered</span>
                  )}
                </li>
              );
            })}
          </ul>
          <Button variant="primary" className="w-full" icon={<Truck className="size-4" />} disabled={!chosen.length} onClick={order}>
            Create restock order{chosen.length ? ` (${chosen.length})` : ""}
          </Button>
          <p className="text-xs text-subtle">Suggested quantities fill each bin back up, in whole supplier packs. Trucks arrive about 2½ sim minutes later.</p>
        </>
      )}

      {inbound.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-semibold tracking-wide text-subtle uppercase">Inbound trucks</p>
          <ul className="space-y-2">
            {inbound.map((t) => (
              <li key={t.id} className="flex items-center gap-3 rounded-xl bg-fill/60 px-3 py-2.5 text-xs">
                <Truck className="size-4 shrink-0 text-success" />
                <span className="font-medium text-fg">{t.id}</span>
                <span className="min-w-0 flex-1 truncate text-subtle">
                  {t.lines} product{t.lines === 1 ? "" : "s"}
                  {t.restock ? " · your order" : " · regular supplier"}
                </span>
                <span className="text-right text-muted tabular-nums">
                  {t.status === "enroute"
                    ? `due ${formatClock(t.eta)}`
                    : t.status === "waiting"
                      ? "waiting for a dock"
                      : `unloading at ${t.dock} · ${t.units - t.left}/${t.units}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ---------- Inventory table ---------- */

type SortKey = "name" | "bin" | "qty" | "seen";

export function InventoryPanel({ snap, onPick }: { snap: Snapshot; onPick: (sku: number) => void }) {
  const [filter, setFilter] = useState("");
  const [status, setStatus] = useState<"all" | "low" | "unwatched">("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "bin", dir: 1 });

  const rows = useMemo(() => {
    const r = snap.items.filter(
      (i) =>
        (!filter.trim() || matches(i, filter)) &&
        (status === "all" || (status === "low" ? i.status !== "ok" : !i.watched)),
    );
    const val = (i: ItemView): string | number => {
      switch (sort.key) {
        case "name":
          return i.name.toLowerCase();
        case "bin":
          return i.bin ?? "~";
        case "qty":
          return i.qty / i.max;
        case "seen":
          return i.lastSeen ? i.lastSeen.t : -1;
      }
    };
    return r.sort((a, b) => {
      const x = val(a);
      const y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [snap.items, filter, status, sort]);

  const head = (key: SortKey, label: string, className?: string) => (
    <th className={cn("px-1.5 font-medium sm:px-2", className)}>
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, dir: s.key === key ? ((-s.dir) as 1 | -1) : 1 }))}
        className={cn("inline-flex min-h-9 items-center gap-1", sort.key === key ? "text-fg" : "text-subtle")}
      >
        {label}
        <ArrowUpDown className="size-3" />
      </button>
    </th>
  );

  return (
    <div className="space-y-3 p-4">
      <Input aria-label="Filter items" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} className="h-10" />
      <Segmented
        className="[&_button]:min-h-9 [&_button]:px-2.5"
        label="Show"
        value={status}
        onChange={setStatus}
        options={[
          { value: "all", label: `All ${snap.items.length}` },
          { value: "low", label: "Low or out" },
          { value: "unwatched", label: "No camera" },
        ]}
      />
      <div className="max-h-[min(28rem,60svh)] overflow-auto rounded-xl">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-surface">
            <tr className="border-b border-border">
              {head("name", "Item", "w-full")}
              {head("bin", "Bin")}
              {head("qty", "Qty", "text-right")}
              {head("seen", "Seen", "max-[22rem]:hidden")}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((i) => (
              <tr key={i.sku} onClick={() => onPick(i.sku)} className="cursor-pointer hover:bg-fill/60">
                <td className="w-full max-w-0 truncate px-2 py-2.5 text-fg" title={i.name}>
                  {i.name}
                </td>
                <td className="px-2 py-2 font-mono whitespace-nowrap text-muted">{i.bin ?? "—"}</td>
                <td
                  className={cn(
                    "px-2 py-2 text-right whitespace-nowrap tabular-nums",
                    i.status === "out" ? "text-danger" : i.status === "low" ? "text-warning" : "text-fg",
                  )}
                >
                  {i.qty}
                </td>
                <td className={cn("px-2 py-2 whitespace-nowrap max-[22rem]:hidden", i.watched ? "text-success" : "text-subtle")}>
                  {i.watched ? "live" : i.lastSeen ? formatAgo(snap.t - i.lastSeen.t) : "never"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="py-6 text-center text-xs text-subtle">No items match.</p>}
      </div>
    </div>
  );
}

/* ---------- Activity ---------- */

const DOT: Record<LogEntry["tone"], string> = {
  neutral: "bg-subtle",
  accent: "bg-accent",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
};

export function ActivityPanel({ snap }: { snap: Snapshot }) {
  return (
    <ul className="max-h-[min(34rem,60svh)] divide-y divide-border overflow-auto px-4 py-2">
      {snap.log.map((e) => (
        <li key={e.id} className="flex gap-3 py-2.5 text-xs">
          <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", DOT[e.tone])} />
          <span className="font-mono text-subtle tabular-nums">{formatClock(e.t)}</span>
          <span className="min-w-0 flex-1 text-fg">{e.text}</span>
        </li>
      ))}
    </ul>
  );
}
