"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/services/api";
import { clearPending, readPending } from "./restock-cart";

export type ReturnState =
  | { kind: "none" }
  | { kind: "checking" }
  | { kind: "paid"; items: string[] }
  | { kind: "cancelled" }
  | { kind: "expired" }
  | { kind: "unconfirmed" };

/**
 * Back from Bilt's checkout page (?checkout=success|cancel|expired). The redirect
 * isn't proof of payment, so a success is confirmed with a session read first.
 */
export function useRestockReturn(source: "camera" | "simulator", onPaid?: (items: string[]) => void): ReturnState {
  const [state, setState] = useState<ReturnState>({ kind: "none" });
  const paid = useRef(onPaid);
  useEffect(() => {
    paid.current = onPaid;
  }, [onPaid]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("checkout");
    const pending = readPending();
    if (!outcome || !pending || pending.source !== source) return;
    let stopped = false;
    const clean = () => {
      const url = new URL(window.location.href);
      for (const k of ["checkout", "sessionId", "orderId"]) url.searchParams.delete(k);
      window.history.replaceState(null, "", url.toString());
    };
    const t = setTimeout(async () => {
      if (outcome !== "success") {
        setState({ kind: outcome === "expired" ? "expired" : "cancelled" });
        clearPending();
        clean();
        return;
      }
      setState({ kind: "checking" });
      for (let i = 0; i < 10 && !stopped; i += 1) {
        try {
          const order = await api.restockOrder(pending.session_id);
          if (order.status === "COMPLETED") {
            clearPending();
            clean();
            setState({ kind: "paid", items: pending.items });
            paid.current?.(pending.items);
            return;
          }
        } catch {
          // keep trying a few times
        }
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (!stopped) setState({ kind: "unconfirmed" });
    }, 0);
    return () => {
      stopped = true;
      clearTimeout(t);
    };
  }, [source]);

  return state;
}

export function returnMessage(state: ReturnState): { tone: "success" | "info" | "danger"; text: string } | null {
  switch (state.kind) {
    case "checking":
      return { tone: "info", text: "Back from Bilt. Confirming the payment…" };
    case "paid":
      return { tone: "success", text: `Paid with Bilt. ${state.items.length} item${state.items.length === 1 ? "" : "s"} restocked.` };
    case "cancelled":
      return { tone: "info", text: "Checkout cancelled. Nothing was charged." };
    case "expired":
      return { tone: "info", text: "The Bilt checkout expired. Nothing was charged; try again." };
    case "unconfirmed":
      return { tone: "danger", text: "Bilt hasn't confirmed the payment yet. Check your orders in a minute." };
    default:
      return null;
  }
}
