"use client";

import { useEffect, useMemo, useState } from "react";
import { Minus, Plus, ShoppingBag } from "lucide-react";
import { api } from "@/services/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { RestockStatus } from "@/types";

export interface CartRow {
  id: string;
  name: string;
  unit: string;
  price_cents: number;
  status: RestockStatus;
  /** 0-1 in the simulator; null from cameras. */
  level: number | null;
  days_left: number | null;
  in_cart: boolean;
  running_low?: boolean;
}

const PENDING_KEY = "recall.restock.pending";

export interface PendingOrder {
  session_id: string;
  source: "camera" | "simulator";
  items: string[];
}

/** Remembered across the trip to Bilt's checkout page and back. */
export function readPending(): PendingOrder | null {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY) ?? "null") as PendingOrder | null;
  } catch {
    return null;
  }
}

export function clearPending() {
  localStorage.removeItem(PENDING_KEY);
}

export function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function statusBadge(row: CartRow) {
  if (row.status === "out") return <Badge tone="danger">Out</Badge>;
  if (row.status === "low") return <Badge tone="warning">Low</Badge>;
  if (row.running_low) return <Badge tone="warning">Running low</Badge>;
  if (row.status === "unknown") return <Badge>Not seen yet</Badge>;
  return <Badge tone="success">OK</Badge>;
}

function detail(row: CartRow): string {
  if (row.level !== null) return `${Math.round(row.level * 100)}% left`;
  if (row.days_left === null) return "No camera has seen it yet";
  if (row.days_left <= 0) return "Used up";
  return `About ${row.days_left < 1 ? "less than a day" : `${Math.round(row.days_left)} day${Math.round(row.days_left) === 1 ? "" : "s"}`} left`;
}

/**
 * The Restock list and cart: items that are low or out start in the cart, you
 * confirm it, and checkout happens on Bilt's page (staging, test cards only).
 */
export function RestockCart({
  rows,
  source,
  checkoutConfigured,
  onRunningLow,
  compact = false,
}: {
  rows: CartRow[];
  source: "camera" | "simulator";
  checkoutConfigured: boolean;
  onRunningLow?: (id: string, low: boolean) => void;
  compact?: boolean;
}) {
  const suggested = useMemo(() => rows.filter((r) => r.in_cart).map((r) => r.id).join(","), [rows]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New low items join the cart; quantities the user set stay.
  useEffect(() => {
    const t = setTimeout(() => {
      setQty((q) => {
        const next = { ...q };
        for (const id of suggested.split(",").filter(Boolean)) if (next[id] === undefined) next[id] = 1;
        return next;
      });
    }, 0);
    return () => clearTimeout(t);
  }, [suggested]);

  const lines = rows.filter((r) => (qty[r.id] ?? 0) > 0);
  const total = lines.reduce((sum, r) => sum + r.price_cents * (qty[r.id] ?? 0), 0);

  const change = (id: string, delta: number) => setQty((q) => ({ ...q, [id]: Math.max(0, Math.min(20, (q[id] ?? 0) + delta)) }));

  const checkout = async () => {
    setBusy(true);
    setError(null);
    try {
      const order = await api.restockCheckout(lines.map((r) => ({ id: r.id, quantity: qty[r.id] })), source);
      localStorage.setItem(PENDING_KEY, JSON.stringify({ session_id: order.session_id, source, items: lines.map((r) => r.id) }));
      if (order.url) window.location.assign(order.url); // Bilt's checkout page; comes back with ?checkout=success
      else setError("This order was already opened on Bilt. Check your orders, or change the cart.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start Bilt checkout");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <ul className={cn("divide-y divide-border", compact && "text-sm")}>
        {rows.map((r) => {
          const n = qty[r.id] ?? 0;
          return (
            <li key={r.id} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-fg">{r.name}</span>
                  {statusBadge(r)}
                </div>
                <p className="mt-0.5 text-xs text-subtle">
                  {r.unit} · {money(r.price_cents)} · {detail(r)}
                </p>
                {r.level !== null && (
                  <div className="mt-1.5 h-1.5 w-full max-w-48 overflow-hidden rounded-full bg-fill">
                    <div
                      className={cn("h-full rounded-full", r.level <= 0 ? "bg-danger" : r.level <= 0.25 ? "bg-warning" : "bg-success")}
                      style={{ width: `${Math.max(2, r.level * 100)}%` }}
                    />
                  </div>
                )}
              </div>
              {onRunningLow && (
                <button
                  type="button"
                  onClick={() => onRunningLow(r.id, !r.running_low)}
                  className={cn("pressable rounded-full px-3 py-1.5 text-xs", r.running_low ? "bg-warning/15 text-warning" : "bg-fill text-muted")}
                >
                  {r.running_low ? "Marked low" : "Running low"}
                </button>
              )}
              <div className="flex items-center gap-1">
                <button type="button" aria-label={`Fewer ${r.name}`} onClick={() => change(r.id, -1)} className="pressable flex size-8 items-center justify-center rounded-full bg-fill text-fg disabled:opacity-40" disabled={n === 0}>
                  <Minus className="size-3.5" />
                </button>
                <span className="w-5 text-center text-sm tabular-nums text-fg">{n}</span>
                <button type="button" aria-label={`More ${r.name}`} onClick={() => change(r.id, 1)} className="pressable flex size-8 items-center justify-center rounded-full bg-fill text-fg">
                  <Plus className="size-3.5" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        <div>
          <p className="text-sm font-semibold text-fg">
            {lines.length ? `${lines.length} item${lines.length === 1 ? "" : "s"} · ${money(total)}` : "Cart is empty"}
          </p>
          <p className="text-xs text-subtle">Placeholder prices. Bilt staging checkout: test cards only, no real money.</p>
        </div>
        <Button
          variant="primary"
          icon={<ShoppingBag className="size-4" />}
          loading={busy}
          disabled={!lines.length || !checkoutConfigured}
          onClick={checkout}
        >
          {checkoutConfigured ? "Check out with Bilt" : "Bilt Checkout not set up"}
        </Button>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
