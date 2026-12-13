"use client";

import { useEffect, useRef } from "react";
import { api } from "@/services/api";
import type { SpaceState } from "@/types";

const KEY = "recall.space.cameraHeights";

/** Measured camera heights (device -> metres), remembered in this browser. */
export function loadHeights(): Record<string, number> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function rememberHeight(device: string | null, height: number | null) {
  try {
    const heights = device ? loadHeights() : {};
    if (device && height) heights[device] = height;
    else if (device) delete heights[device];
    localStorage.setItem(KEY, JSON.stringify(heights));
  } catch {
    // private mode: the heights just aren't remembered
  }
}

/** Automatic mode: the backend keeps measured heights in memory, so a restart
 * forgets them. When it comes back with none, send again the ones entered in
 * this browser for cameras that are connected now. Once per page load. */
export function useRestoredHeights(state: SpaceState | null) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current || !state || state.mode === "fixed" || state.status === "off") return;
    if ((state.camera_heights ?? []).length > 0) {
      done.current = true; // the backend still has them
      return;
    }
    const stored = loadHeights();
    const online = state.cameras.filter((c) => stored[c.device_id]);
    if (!online.length) return; // wait until one of those cameras shows up
    done.current = true;
    void Promise.all(online.map((c) => api.setCameraHeight(c.device_id, stored[c.device_id]).catch(() => undefined)));
  }, [state]);
}
