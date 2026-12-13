"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { BellOff, Camera as CameraIcon, ExternalLink, Navigation, PackageX, RotateCcw, ShieldAlert, Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/cn";
import { clockLabel, type AisleStat, type AlertLevel, type ConcealmentEvent, type Sighting } from "./engine";
import { aisleCode, aisleName, aislePlace, deptName, type Camera, type Kiosk, type Shelf, type StoreLayout } from "./layout";

export interface Alert {
  ev: ConcealmentEvent;
  /** e.g. "E1" */
  aisleCode: string;
  /** e.g. "Electronics · Aisle E1" */
  place: string;
  level: AlertLevel;
  /** acknowledged: someone saw the warning. confirmed, dismissed: what staff decided. paid: settled by itself. */
  status: "active" | "acknowledged" | "confirmed" | "dismissed" | "paid";
  snapshot?: string;
  /** Copy of the event's trail, refreshed as the sim adds to it. */
  trail: Sighting[];
}

/** The open alert to show first: someone about to leave comes before a newer warning. */
export function topAlert(alerts: Alert[]): Alert | undefined {
  const active = alerts.filter((a) => a.status === "active");
  return active.findLast((a) => a.level === "severe") ?? active[active.length - 1];
}

const hasLeft = (a: Alert) => a.trail.some((n) => n.kind === "left");

export interface Stats {
  time: number;
  inStore: number;
  seen: number;
  served: number;
  aisles: AisleStat[];
  low: { id: string; name: string; aisle: number; stock: number; max: number }[];
  stock: Record<string, number>;
}

/* ------------------------------------------------------------------ */

export function AlarmBanner({
  alerts,
  muted,
  onAck,
  onConfirm,
  onDismiss,
  onToggleMute,
  onDetails,
  replayable = [],
  onReplay,
  inline = false,
}: {
  alerts: Alert[];
  muted: boolean;
  /** Seen the warning; a severe alert can still follow. */
  onAck: (id: number) => void;
  onConfirm: (id: number) => void;
  onDismiss: (id: number) => void;
  onToggleMute: () => void;
  /** Alerts whose replay can be watched, and how to watch one. */
  replayable?: number[];
  onReplay?: (a: Alert) => void;
  /** Show what the cameras saw, in the alert log. */
  onDetails: () => void;
  /** A row in the layout instead of floating over the page (full screen). */
  inline?: boolean;
}) {
  const active = alerts.filter((a) => a.status === "active");
  const a = topAlert(alerts);
  if (!a) return null;
  const severe = a.level === "severe";
  const quiet = severe ? "bg-black/25" : "bg-black/10";
  return (
    <div
      key={a.level}
      role="alert"
      aria-live="assertive"
      className={cn(
        "px-3 pb-2",
        severe ? "sim-flash text-white" : "bg-[#ffb340] text-black",
        inline
          ? "shrink-0 rounded-2xl pt-2"
          : cn(severe && "border-b-4 border-white/70", "fixed inset-x-0 top-0 z-[70] pt-[max(env(safe-area-inset-top),0.5rem)] shadow-2xl"),
      )}
    >
      <style>{`
        @keyframes sim-flash { 0%, 49% { background: #d70015; } 50%, 100% { background: #7a000c; } }
        .sim-flash { background: #d70015; animation: sim-flash 0.9s steps(1, end) infinite; }
        @media (prefers-reduced-motion: reduce) { .sim-flash { animation: none; } }
      `}</style>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <p className="flex min-w-0 items-center gap-2 text-base leading-tight font-bold sm:text-lg">
          <ShieldAlert className="size-5 shrink-0" />
          <span>
            {severe ? `${hasLeft(a) ? "Left" : "About to leave"} without paying · #${a.ev.shopperId}` : `Possible concealment · Aisle ${a.aisleCode}`}
            {active.length > 1 && <span className="font-medium opacity-80"> · +{active.length - 1}</span>}
          </span>
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          {onReplay && replayable.includes(a.ev.id) && (
            <button
              type="button"
              onClick={() => onReplay(a)}
              aria-label="Watch the replay again"
              title="Watch the replay again"
              className={cn("pressable inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 text-sm font-semibold", quiet)}
            >
              <RotateCcw className="size-4" />
              <span className="max-sm:hidden">Replay</span>
            </button>
          )}
          <button type="button" onClick={onDetails} className={cn("pressable min-h-10 rounded-full px-3.5 text-sm font-semibold", quiet)}>
            Details
          </button>
          {severe ? (
            <button type="button" onClick={() => onConfirm(a.ev.id)} className="pressable min-h-10 rounded-full bg-white px-3.5 text-sm font-bold text-[#b00012]">
              Confirm
            </button>
          ) : (
            <button type="button" onClick={() => onAck(a.ev.id)} className="pressable min-h-10 rounded-full bg-black px-3.5 text-sm font-bold text-white">
              OK
            </button>
          )}
          <button type="button" onClick={() => onDismiss(a.ev.id)} className={cn("pressable min-h-10 rounded-full px-3.5 text-sm font-semibold", quiet)}>
            False alarm
          </button>
          {severe && (
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={muted ? "Unmute siren" : "Mute siren"}
              className={cn("pressable inline-flex size-10 shrink-0 items-center justify-center rounded-full max-sm:hidden", quiet)}
            >
              <BellOff className={cn("size-4", !muted && "opacity-60")} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[12px] text-subtle">{label}</p>
      <p className={cn("truncate text-lg leading-tight font-semibold tabular-nums", tone ?? "text-fg")}>{value}</p>
    </div>
  );
}

export function NowCard({ stats, layout }: { stats: Stats | null; layout: StoreLayout }) {
  const busiest = stats?.aisles.reduce<AisleStat | null>((b, a) => (a.now > 0 && (!b || a.now > b.now) ? a : b), null);
  return (
    <Card className="p-4">
      <div className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Stat label="Store time" value={stats ? clockLabel(stats.time) : "9:00:00"} />
        <Stat label="Shoppers inside" value={stats?.inStore ?? 0} />
        <Stat
          label="On camera now"
          value={stats ? `${stats.seen} of ${stats.inStore}` : "0"}
          tone={stats && stats.inStore > 0 && stats.seen < stats.inStore ? "text-fg" : undefined}
        />
        <Stat label="Checked out" value={stats?.served ?? 0} />
      </div>
      <div className="mt-4 rounded-xl bg-fill px-3 py-2.5">
        <p className="text-[12px] text-subtle">Busiest aisle now</p>
        <p className="text-base font-semibold text-fg">
          {busiest ? (
            <>
              {aislePlace(layout, busiest.aisle)}{" "}
              <span className="font-normal text-subtle">
                ({busiest.now} {busiest.now === 1 ? "person" : "people"})
              </span>
            </>
          ) : (
            <span className="text-subtle">Nobody in the aisles</span>
          )}
        </p>
      </div>
    </Card>
  );
}

function fmtDuration(s: number): string {
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${Math.round(s % 60)}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function AislesCard({ stats, layout, onClear }: { stats: Stats | null; layout: StoreLayout; onClear: () => void }) {
  const [by, setBy] = useState<"visits" | "dwell">("visits");
  const rows = [...(stats?.aisles ?? [])].sort((a, b) => b[by] - a[by] || a.aisle - b.aisle);
  const max = Math.max(1, ...rows.map((r) => r[by]));
  return (
    <Card>
      <CardHeader
        title="Aisle traffic"
        action={
          <Button size="sm" variant="ghost" onClick={onClear}>
            Clear
          </Button>
        }
      />
      <div className="px-5 pb-2">
        <Segmented
          label="Rank aisles by"
          value={by}
          onChange={setBy}
          options={[
            { value: "visits", label: "Visits" },
            { value: "dwell", label: "Time spent" },
          ]}
        />
      </div>
      <ol className="px-3 pb-3">
        {rows.map((r, i) => (
          <li key={r.aisle} className="flex items-center gap-3 rounded-xl px-2 py-2">
            <span className="w-4 text-right text-xs text-subtle tabular-nums">{i + 1}</span>
            <span className="flex h-7 min-w-9 shrink-0 items-center justify-center rounded-full bg-accent px-1.5 text-xs font-bold text-white">
              {aisleCode(layout, r.aisle)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <p className="truncate text-sm text-fg">
                  {deptName(layout, r.aisle)} <span className="text-subtle">· {aisleName(layout, r.aisle)}</span>
                </p>
                <p className="shrink-0 text-xs text-subtle tabular-nums">
                  {by === "visits" ? `${r.visits} visits` : fmtDuration(r.dwell)}
                </p>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-fill">
                <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${(r[by] / max) * 100}%` }} />
              </div>
              <p className="mt-0.5 text-[12px] text-subtle">
                {r.now > 0 ? `${r.now} here now · ` : ""}avg stay {r.visits > 0 ? fmtDuration(r.dwell / r.visits) : "—"}
              </p>
            </div>
          </li>
        ))}
        {rows.length === 0 && <p className="px-2 py-3 text-sm text-subtle">No aisles yet. Add shelves in Draw mode.</p>}
      </ol>
    </Card>
  );
}

/** Nobody has said yet whether it was real, and no payment settled it. */
const undecided = (a: Alert) => a.status === "active" || a.status === "acknowledged";

function StatusBadge({ alert: a }: { alert: Alert }) {
  if (a.status === "paid") return <Badge tone="success">Paid</Badge>;
  if (a.status === "dismissed") return <Badge>False alarm</Badge>;
  if (a.status === "confirmed") return <Badge tone="danger">Confirmed</Badge>;
  if (a.level === "severe") return <Badge tone="danger">{hasLeft(a) ? "Left unpaid" : "Leaving unpaid"}</Badge>;
  return <Badge tone="warning">{a.status === "active" ? "Warning" : "Watching"}</Badge>;
}

export function AlertLog({
  alerts,
  onAck,
  onConfirm,
  onDismiss,
  onFocus,
  replayable = [],
  onReplay,
}: {
  alerts: Alert[];
  onAck: (id: number) => void;
  onConfirm: (id: number) => void;
  onDismiss: (id: number) => void;
  onFocus: (a: Alert) => void;
  /** Alerts whose replay can be watched, and how to watch one. */
  replayable?: number[];
  onReplay?: (a: Alert) => void;
}) {
  return (
    <Card>
      <CardHeader title="Alert log" />
      {alerts.length === 0 ? (
        <p className="px-5 pb-4 text-sm text-subtle">No alerts.</p>
      ) : (
        <ul className="divide-y divide-border px-5 pb-2">
          {[...alerts].reverse().map((a) => (
            <li key={a.ev.id} className="flex gap-3 py-3">
              <button
                type="button"
                onClick={() => onFocus(a)}
                className="size-16 shrink-0 overflow-hidden rounded-lg bg-fill"
                aria-label="Show on the map"
              >
                {a.snapshot ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a data URL captured from the canvas
                  <img src={a.snapshot} alt={`Snapshot of person #${a.ev.shopperId}`} className="size-full object-cover" />
                ) : (
                  <CameraIcon className="m-auto size-5 text-subtle" />
                )}
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-sm font-semibold text-fg">
                    Aisle {a.aisleCode} · person #{a.ev.shopperId}
                  </p>
                  <StatusBadge alert={a} />
                </div>
                <p className="mt-0.5 text-xs text-subtle">
                  {clockLabel(a.ev.time)} · {a.ev.productName} · {a.place} · {a.ev.cameraName} camera
                </p>
                <ol className="mt-1.5 space-y-1 text-xs" aria-label="What the cameras saw">
                  {[...a.trail].sort((x, y) => x.time - y.time).map((n, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="shrink-0 text-subtle tabular-nums">{clockLabel(n.time)}</span>
                      <span className={n.kind === "lost" ? "text-subtle italic" : "text-fg"}>
                        {n.text}
                        {n.cameraName && <span className="text-subtle"> · {n.cameraName} camera</span>}
                      </span>
                    </li>
                  ))}
                </ol>
                {(undecided(a) || (onReplay && replayable.includes(a.ev.id))) && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {undecided(a) && a.level === "severe" && (
                      <Button size="sm" variant="danger" onClick={() => onConfirm(a.ev.id)}>
                        Confirm
                      </Button>
                    )}
                    {a.status === "active" && a.level === "warning" && (
                      <Button size="sm" onClick={() => onAck(a.ev.id)}>
                        OK
                      </Button>
                    )}
                    {undecided(a) && (
                      <Button size="sm" onClick={() => onDismiss(a.ev.id)}>
                        False alarm
                      </Button>
                    )}
                    {onReplay && replayable.includes(a.ev.id) && (
                      <Button size="sm" onClick={() => onReplay(a)}>
                        <RotateCcw className="size-3.5" />
                        Watch replay
                      </Button>
                    )}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function LowStockCard({ stats, layout, onRestock }: { stats: Stats | null; layout: StoreLayout; onRestock: () => void }) {
  const low = stats?.low ?? [];
  return (
    <Card>
      <CardHeader
        title="Running low"
        action={
          <Button size="sm" variant="ghost" onClick={onRestock}>
            Restock all
          </Button>
        }
      />
      {low.length === 0 ? (
        <p className="px-5 pb-4 text-sm text-subtle">Every shelf is well stocked.</p>
      ) : (
        <ul className="px-5 pb-3">
          {low.slice(0, 6).map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-1.5 text-sm">
              <span className="flex min-w-0 items-center gap-2">
                {p.stock === 0 && <PackageX className="size-4 shrink-0 text-danger" />}
                <span className="truncate text-fg">{p.name}</span>
              </span>
              <span className={cn("shrink-0 text-xs tabular-nums", p.stock === 0 ? "text-danger" : "text-warning")}>
                Aisle {aisleCode(layout, p.aisle)} · {p.stock === 0 ? "out" : `${p.stock} left`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function StockBar({ stock, max }: { stock: number; max: number }) {
  const ratio = max > 0 ? stock / max : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill">
      <div
        className={cn("h-full rounded-full", stock === 0 ? "bg-danger" : ratio <= 0.25 ? "bg-warning" : "bg-success")}
        style={{ width: `${Math.max(4, ratio * 100)}%` }}
      />
    </div>
  );
}

export function ShelfCard({
  shelf,
  layout,
  stock,
  highlight,
  onClose,
}: {
  shelf: Shelf;
  layout: StoreLayout;
  stock: Record<string, number> | undefined;
  highlight?: string | null;
  onClose: () => void;
}) {
  return (
    <Card className="animate-fade-in">
      <CardHeader
        title={`Shelf ${shelf.label}`}
        description={`${aislePlace(layout, shelf.aisle)} · ${aisleName(layout, shelf.aisle)}`}
        action={
          <button type="button" onClick={onClose} aria-label="Close" className="-mt-1 -mr-2 flex size-9 shrink-0 items-center justify-center rounded-full text-subtle hover:bg-fill">
            <X className="size-4" />
          </button>
        }
      />
      <ul className="px-5 pb-4">
        {shelf.products.map((p, i) => {
          const n = stock?.[p.id] ?? p.stock;
          return (
            <li key={p.id} className={cn("rounded-lg py-2", highlight === p.id && "-mx-2 bg-accent/10 px-2")}>
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate text-fg">
                  <span className="text-subtle">{i + 1}.</span> {p.name}
                </span>
                <span className={cn("shrink-0 text-xs tabular-nums", n === 0 ? "text-danger" : "text-subtle")}>
                  {n === 0 ? "Out of stock" : `${n} / ${p.max}`}
                </span>
              </div>
              <div className="mt-1">
                <StockBar stock={n} max={p.max} />
              </div>
            </li>
          );
        })}
        {shelf.products.length === 0 && <p className="text-sm text-subtle">Nothing on this shelf yet.</p>}
      </ul>
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* Draw mode                                                           */
/* ------------------------------------------------------------------ */

const field =
  "min-h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-fg outline-none focus:border-accent";

function Slider({ label, value, min, max, step = 1, unit, onChange }: { label: string; value: number; min: number; max: number; step?: number; unit: string; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="flex justify-between text-xs text-subtle">
        {label}
        <span className="tabular-nums">
          {Math.round(value)}
          {unit}
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-9 w-full accent-[var(--accent)]"
      />
    </label>
  );
}

export function ShelfEditor({
  shelf,
  layout,
  onChange,
  onAisleRename,
  onAddProduct,
  onRemoveProduct,
  onDelete,
}: {
  shelf: Shelf;
  layout: StoreLayout;
  onChange: (patch: Partial<Shelf>) => void;
  onAisleRename: (aisle: number, name: string) => void;
  onAddProduct: (name: string) => void;
  onRemoveProduct: (id: string) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState("");
  const aisles = [...layout.aisles].sort((a, b) => a.id - b.id);
  const nextAisle = Math.max(0, ...layout.aisles.map((a) => a.id)) + 1;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="text-xs text-subtle">Shelf label</span>
          <input className={field} value={shelf.label} maxLength={8} onChange={(e) => onChange({ label: e.target.value })} />
        </label>
        <label className="block">
          <span className="text-xs text-subtle">Aisle</span>
          <select
            className={field}
            value={shelf.aisle}
            onChange={(e) => onChange({ aisle: Number(e.target.value) })}
          >
            {aisles.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
            <option value={nextAisle}>New aisle {nextAisle}</option>
          </select>
        </label>
      </div>
      <label className="block">
        <span className="text-xs text-subtle">Aisle {aisleCode(layout, shelf.aisle)} name</span>
        <input
          className={field}
          value={aisleName(layout, shelf.aisle)}
          placeholder="e.g. Snacks & Candy"
          onChange={(e) => onAisleRename(shelf.aisle, e.target.value)}
        />
      </label>
      <div>
        <p className="text-xs text-subtle">
          Products ({shelf.products.length}) · {shelf.w}×{shelf.h} cells
        </p>
        <ul className="mt-1 max-h-48 overflow-y-auto">
          {shelf.products.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2 py-1 text-sm">
              <span className="truncate text-fg">{p.name}</span>
              <button
                type="button"
                aria-label={`Remove ${p.name}`}
                onClick={() => onRemoveProduct(p.id)}
                className="flex size-9 shrink-0 items-center justify-center rounded-full text-subtle hover:bg-fill hover:text-danger"
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
        <form
          className="mt-2 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim()) onAddProduct(draft.trim());
            setDraft("");
          }}
        >
          <input className={field} value={draft} placeholder="Add a product" onChange={(e) => setDraft(e.target.value)} />
          <Button type="submit" size="sm" variant="primary" disabled={!draft.trim()} className="min-h-10">
            Add
          </Button>
        </form>
      </div>
      <Button variant="danger" size="sm" icon={<Trash2 className="size-3.5" />} onClick={onDelete}>
        Delete shelf
      </Button>
    </div>
  );
}

export function CameraEditor({
  camera,
  onChange,
  onDelete,
}: {
  camera: Camera;
  onChange: (patch: Partial<Camera>) => void;
  onDelete: () => void;
}) {
  const angle = ((camera.angle % 360) + 360) % 360;
  return (
    <div className="space-y-3">
      <label className="block">
        <span className="text-xs text-subtle">Camera name</span>
        <input className={field} value={camera.name} maxLength={24} onChange={(e) => onChange({ name: e.target.value })} />
      </label>
      <Slider label="Facing" value={angle} min={0} max={359} unit="°" onChange={(v) => onChange({ angle: v })} />
      <Slider label="View width" value={camera.fov} min={15} max={150} unit="°" onChange={(v) => onChange({ fov: v })} />
      <Slider label="Range" value={camera.range} min={3} max={30} unit=" cells" onChange={(v) => onChange({ range: v })} />
      <Button variant="danger" size="sm" icon={<Trash2 className="size-3.5" />} onClick={onDelete}>
        Delete camera
      </Button>
    </div>
  );
}

/** The customer page for one kiosk: directions there start at that kiosk. */
export const kioskHref = (id: string) => `/simulator/store/kiosk?at=${encodeURIComponent(id)}`;

export function KioskCard({ kiosk, isStart, onStart, onClose }: { kiosk: Kiosk; isStart: boolean; onStart: () => void; onClose: () => void }) {
  return (
    <Card className="p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-fg">{kiosk.name} kiosk</p>
          <p className="mt-0.5 text-xs text-subtle">Customers search here and get directions from this spot.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="pressable flex size-8 shrink-0 items-center justify-center rounded-full bg-fill text-muted">
          <X className="size-4" />
        </button>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link
          href={kioskHref(kiosk.id)}
          target="_blank"
          className="pressable inline-flex min-h-9 items-center gap-1.5 rounded-full bg-accent px-4 text-xs font-medium text-white"
        >
          <ExternalLink className="size-3.5" /> Open this kiosk
        </Link>
        <Button size="sm" variant="secondary" icon={<Navigation className="size-3.5" />} disabled={isStart} onClick={onStart}>
          {isStart ? "Routes start here" : "Start routes here"}
        </Button>
      </div>
    </Card>
  );
}

export function KioskEditor({ kiosk, onChange, onDelete }: { kiosk: Kiosk; onChange: (patch: Partial<Kiosk>) => void; onDelete: () => void }) {
  return (
    <div className="space-y-3">
      <label className="block">
        <span className="text-xs text-subtle">Kiosk name</span>
        <input className={field} value={kiosk.name} maxLength={24} onChange={(e) => onChange({ name: e.target.value })} />
      </label>
      <div>
        <p className="mb-1 text-xs text-subtle">Screen faces, on the plan</p>
        <Segmented
          label="Screen faces"
          value={String(kiosk.facing)}
          onChange={(v) => onChange({ facing: Number(v) })}
          options={[
            { value: "270", label: "Up" },
            { value: "0", label: "Right" },
            { value: "90", label: "Down" },
            { value: "180", label: "Left" },
          ]}
        />
      </div>
      <Button variant="danger" size="sm" icon={<Trash2 className="size-3.5" />} onClick={onDelete}>
        Delete kiosk
      </Button>
    </div>
  );
}
