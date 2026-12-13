"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/services/api";
import { Card, SectionTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/state";
import { RestockCart, money } from "@/components/restock/restock-cart";
import { returnMessage, useRestockReturn } from "@/components/restock/use-restock-return";
import { cn } from "@/lib/cn";
import type { RestockOrder, RestockState } from "@/types";

export function RestockView() {
  const [data, setData] = useState<RestockState | null>(null);
  const [orders, setOrders] = useState<RestockOrder[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [state, past] = await Promise.all([api.restock(), api.restockOrders()]);
      setData(state);
      setOrders(past);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Restock");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 0);
    return () => clearTimeout(t);
  }, [load]);

  const back = useRestockReturn("camera", load);
  const message = returnMessage(back);

  const runningLow = async (id: string, low: boolean) => {
    try {
      const { items } = await api.setRunningLow(id, low);
      setData((d) => (d ? { ...d, items } : d));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update the item");
    }
  };

  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState label="Loading Restock" />;

  return (
    <div className="space-y-8">
      {message && (
        <div
          role="status"
          className={cn(
            "rounded-2xl px-4 py-3 text-sm",
            message.tone === "success" ? "bg-success/12 text-success" : message.tone === "danger" ? "bg-danger/12 text-danger" : "bg-accent/10 text-fg",
          )}
        >
          {message.text}
        </div>
      )}

      <Card className="p-5">
        <RestockCart
          rows={data.items.map((i) => ({ ...i, level: null }))}
          source="camera"
          checkoutConfigured={data.checkout_configured}
          onRunningLow={runningLow}
        />
      </Card>

      <p className="text-xs text-subtle">
        Want to see it work right now? The <Link href="/simulator/home" className="text-accent">house simulator</Link> has a Restock panel where the family uses things up while you watch.
      </p>

      {orders.length > 0 && (
        <section>
          <SectionTitle title="Orders" />
          <Card className="divide-y divide-border">
            {orders.map((o) => (
              <div key={o.session_id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <div className="min-w-0">
                  <p className="truncate text-fg">{o.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}</p>
                  <p className="text-xs text-subtle">
                    {new Date(o.created_at).toLocaleString()} · {o.source === "simulator" ? "simulator" : "cameras"}
                  </p>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-medium text-fg">{money(o.total_cents)}</p>
                  <p className="text-xs text-subtle">{o.status.toLowerCase()}</p>
                </div>
              </div>
            ))}
          </Card>
        </section>
      )}
    </div>
  );
}
