"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Sentinel = { release: () => Promise<void>; addEventListener: (t: "release", cb: () => void) => void };
type WakeLockApi = { request: (type: "screen") => Promise<Sentinel> };

/**
 * Keeps the screen on while a phone is acting as a camera. Browsers drop the
 * lock whenever the page is hidden, so it is re-acquired when the page is
 * visible again.
 */
export function useWakeLock() {
  const sentinel = useRef<Sentinel | null>(null);
  const acquiring = useRef(false);
  const wanted = useRef(false);
  const [active, setActive] = useState(false);
  const [supported] = useState(() => typeof navigator !== "undefined" && "wakeLock" in navigator);

  const acquire = useCallback(async () => {
    const api = (navigator as Navigator & { wakeLock?: WakeLockApi }).wakeLock;
    if (!api || document.visibilityState !== "visible" || sentinel.current || acquiring.current) return;
    acquiring.current = true;
    try {
      const s = await api.request("screen");
      if (!wanted.current || sentinel.current) {
        await s.release();
        return;
      }
      sentinel.current = s;
      setActive(true);
      s.addEventListener("release", () => {
        if (sentinel.current !== s) return;
        sentinel.current = null;
        setActive(false);
      });
    } catch {
      setActive(false); // e.g. low battery mode refused it
    } finally {
      acquiring.current = false;
    }
  }, []);

  const request = useCallback(async () => {
    wanted.current = true;
    await acquire();
  }, [acquire]);

  const release = useCallback(async () => {
    wanted.current = false;
    await sentinel.current?.release().catch(() => undefined);
    sentinel.current = null;
    setActive(false);
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (wanted.current && document.visibilityState === "visible") void acquire();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      wanted.current = false;
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel.current?.release().catch(() => undefined);
    };
  }, [acquire]);

  return { supported, active, request, release };
}
