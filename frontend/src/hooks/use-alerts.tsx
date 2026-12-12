"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellRing, X } from "lucide-react";
import { api } from "@/services/api";
import type { AlertEvent } from "@/types";

const POLL_MS = 5000;
const TOAST_MS = 15000;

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
  return e.kind === "disappeared"
    ? `Your ${e.object_name} disappeared from ${where}${e.location ? ` (was ${e.location})` : ""}.`
    : `Your ${e.object_name} moved on ${where}${e.location ? ` to ${e.location}` : ""}.`;
}

/**
 * Polls the alert feed while the app is open (not on camera stations) and shows
 * a toast, plus a system notification when the tab is in the background.
 */
export function AlertsProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const isStation = pathname.startsWith("/station");
  const [rules, setRules] = useState<string[]>([]);
  const [toasts, setToasts] = useState<AlertEvent[]>([]);
  const cursor = useRef<string | null>(null);

  useEffect(() => {
    if (isStation) return;
    let alive = true;
    const poll = async () => {
      try {
        const feed = await api.alertEvents(cursor.current);
        if (!alive) return;
        setRules(feed.rules);
        cursor.current = feed.cursor ?? cursor.current;
        if (feed.events.length) {
          setToasts((t) => [...feed.events, ...t].slice(0, 5));
          if (document.hidden && "Notification" in window && Notification.permission === "granted") {
            for (const e of feed.events) new Notification("Recall", { body: describe(e), tag: e.id });
          }
        }
      } catch {
        // Backend down: the sidebar already says so; try again next tick.
      }
    };
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [isStation]);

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
        <div className="fixed right-4 bottom-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
          {toasts.map((e) => (
            <div key={e.id} className="animate-fade-in flex gap-3 rounded-lg border border-amber-500/30 bg-surface p-3 shadow-lg">
              <BellRing className="mt-0.5 size-4 shrink-0 text-amber-400" />
              <div className="min-w-0 flex-1">
                <p className="text-sm text-fg">{describe(e)}</p>
                <p className="mt-1 flex gap-3 text-[11px]">
                  <span className="text-subtle">{new Date(e.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                  <Link href={`/search?q=${encodeURIComponent(`where is my ${e.object_name}`)}`} className="text-accent hover:underline">
                    Where is it now?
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
