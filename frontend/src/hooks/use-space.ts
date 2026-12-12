"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/services/api";
import type { SpaceState } from "@/types";

const POLL_MS = 250;
const ERROR_MS = 2000;

/**
 * Live 3D state. Polling also tells the backend someone is looking: it models
 * the space only while this hook runs, and pauses when the tab is hidden.
 */
export function useSpace(onSurface: (data: ArrayBuffer) => void) {
  const [state, setState] = useState<SpaceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const version = useRef(-1);

  useEffect(() => {
    let alive = true;
    const loop = async () => {
      while (alive) {
        let wait = POLL_MS;
        if (!document.hidden) {
          try {
            const next = await api.spaceState();
            if (!alive) return;
            if (next.map_version !== version.current) {
              const surface = await api.spaceSurface();
              if (!alive) return;
              // A mode switch or rebuild may have landed between the two requests.
              if (surface.version !== next.map_version) continue;
              version.current = surface.version;
              onSurface(surface.data);
            }
            setState(next);
            setError(null);
          } catch (e) {
            if (!alive) return;
            setError(e instanceof Error ? e.message : "Could not load the 3D space");
            wait = ERROR_MS;
          }
        }
        await new Promise((r) => setTimeout(r, wait));
      }
    };
    void loop();
    return () => {
      alive = false;
    };
  }, [onSurface]);

  const reset = useCallback(() => api.resetSpace(), []);
  return { state, error, reset };
}
