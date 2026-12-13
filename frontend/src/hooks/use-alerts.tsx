"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellRing, X } from "lucide-react";
import { useAppMode } from "@/hooks/use-app-mode";
import { describePlace } from "@/lib/place";
import { api } from "@/services/api";
import type { AlertEvent, StockEvent } from "@/types";

const POLL_MS = 5000;
const TOAST_MS = 6000;

interface Toast {
  id: string;
  text: string;
  at: string;
  href: string;
  link: string;
}

interface AlertsValue {
  rules: string[];
  isWatched: (name: string) => boolean;
  toggle: (name: string) => Promise<void>;
}

const AlertsContext = createContext<AlertsValue>({
  rules: [],
  isWatched: () => false,
  toggle: async () => undefined,
});

export const useAlerts = () => useContext(AlertsContext);

function describe(e: AlertEvent): string {
  const where = e.camera_name ?? e.location_name ?? "a camera";
  const place = describePlace(e.location);
  return e.kind === "disappeared"
    ? `Your ${e.object_name} disappeared from ${where}${place ? ` (${place})` : ""}.`
    : `Your ${e.object_name} moved on ${where}${place ? ` (now ${place})` : ""}.`;
}

const itemToast = (e: AlertEvent): Toast => ({
  id: e.id,
  text: describe(e),
  at: e.at,
  href: `/search?q=${encodeURIComponent(`where is my ${e.object_name}`)}`,
  link: "Where is it now?",
});

/** Restocks are only listed on the Inventory page, not announced. */
const stockToasts = (events: StockEvent[]): Toast[] =>
  events
    .filter((e) => e.status !== "ok")
    .map((e) => ({
      id: e.id,
      text: e.status === "empty" ? `${e.product} is out of stock.` : `${e.product} is running low (about ${e.level}% left).`,
      at: e.at,
      href: "/inventory",
      link: "Open inventory",
    }));

/**
 * Polls the alert feeds (items and stock) while the app is open (not on camera stations) and shows
 * a toast, plus a system notification when the tab is in the background.
 */
export function AlertsProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const business = useAppMode().mode === "business"; // only a business has an inventory
  const isStation = pathname.startsWith("/station");
  const [rules, setRules] = useState<string[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const cursor = useRef<string | null>(null);
  const stockCursor = useRef<string | null>(null);

  useEffect(() => {
    if (isStation) return;
    let alive = true;
    const show = (fresh: Toast[]) => {
      if (!fresh.length) return;
      setToasts((t) => [...fresh, ...t].slice(0, 5));
      if (document.hidden && "Notification" in window && Notification.permission === "granted") {
        for (const t of fresh) new Notification("Recall", { body: t.text, tag: t.id });
      }
    };
    const pollItems = async () => {
      const feed = await api.alertEvents(cursor.current);
      if (!alive) return;
      setRules(feed.rules);
      cursor.current = feed.cursor ?? cursor.current;
      show(feed.events.map(itemToast));
    };
    if (!business) stockCursor.current = null; // later on, start from then instead of catching up
    const pollStock = async () => {
      if (!business) return;
      const since = stockCursor.current;
      const feed = await api.stockEvents(since);
      if (!alive) return;
      stockCursor.current = feed.cursor ?? since;
      if (since) show(stockToasts(feed.events)); // the first poll only finds the starting point
    };
    // Backend down: the sidebar already says so; try again next tick.
    const poll = () => Promise.allSettled([pollItems(), pollStock()]);
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [isStation, business]);

  useEffect(() => {
    if (!toasts.length) return;
    const t = setTimeout(() => setToasts((ts) => ts.slice(0, -1)), TOAST_MS);
    return () => clearTimeout(t);
  }, [toasts]);

  const toggle = useCallback(
    async (name: string) => {
      const key = name.trim().toLowerCase();
      const on = rules.includes(key);
      setRules((r) => (on ? r.filter((x) => x !== key) : [...r, key]));
      try {
        if (on) await api.removeAlertRule(key);
        else {
          await api.addAlertRule(key);
          if ("Notification" in window && Notification.permission === "default") {
            void Notification.requestPermission();
          }
        }
      } catch {
        setRules((r) => (on ? [...r, key] : r.filter((x) => x !== key)));
      }
    },
    [rules],
  );

  const isWatched = useCallback((name: string) => rules.includes(name.trim().toLowerCase()), [rules]);

  return (
    <AlertsContext.Provider value={{ rules, isWatched, toggle }}>
      {children}
      {!isStation && toasts.length > 0 && (
        <div className="fixed right-4 bottom-[calc(var(--tabbar)+1rem)] z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
          {/* One at a time, oldest first. */}
          {toasts.slice(-1).map((e) => (
            <div key={e.id} className="animate-fade-in flex gap-3 rounded-2xl bg-elevated p-4 shadow-xl ring-1 ring-border">
              <BellRing className="mt-0.5 size-4 shrink-0 text-warning" />
              <div className="min-w-0 flex-1">
                <p className="text-sm text-fg">{e.text}</p>
                <p className="mt-1 flex gap-3 text-[12px]">
                  <span className="text-subtle">{new Date(e.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                  <Link href={e.href} className="text-accent hover:underline">
                    {e.link}
                  </Link>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setToasts((t) => t.filter((x) => x.id !== e.id))}
                className="self-start rounded p-0.5 text-subtle hover:text-fg"
                aria-label="Dismiss alert"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </AlertsContext.Provider>
  );
}
