"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/services/api";
import { loadEnvironment, saveEnvironment } from "@/lib/space/rig";
import type { RigAction, RigStatus } from "@/types";

/** The fixed-rig calibration for one environment: its status, and the actions
 * that move it on. `poll` refreshes the status every few seconds (cheap: it
 * reads the latest frames, it does not look for boards). */
export function useRig({ environment: fixedTo, poll = 0 }: { environment?: string | null; poll?: number } = {}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [stored, setStored] = useState("demo");
  // localStorage is only there after mount (no reads during prerender).
  // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after mount
  useEffect(() => setStored(loadEnvironment()), []);
  const environment = chosen ?? fixedTo ?? stored;

  const [status, setStatus] = useState<RigStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = useRef(environment);
  useEffect(() => {
    current.current = environment;
  }, [environment]);

  const run = useCallback(
    async (action: RigAction, options: { height?: number; device?: string; sync?: import("@/types").SyncMode; side?: number } = {}) => {
      const env = current.current;
      setBusy(true);
      setError("");
      try {
        const next = await api.rig(action, env, options.height ?? 0, options.device, status?.environment === env ? status.revision : undefined, options.sync, options.side);
        if (current.current === env) setStatus(next);
        return next;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Calibration failed");
        const after = await api.rig("status", env, 0).catch(() => null);
        if (current.current === env) setStatus(after);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [status],
  );

  const setEnvironment = useCallback((id: string) => {
    setChosen(id);
    setStatus(null);
    setError("");
    if (id.trim()) saveEnvironment(id.trim());
  }, []);

  useEffect(() => {
    if (!poll) return;
    let stopped = false;
    const tick = async () => {
      if (document.hidden) return;
      const env = current.current;
      const next = await api.rig("status", env, 0).catch(() => null);
      if (!stopped && next && current.current === env) setStatus(next);
    };
    void tick();
    const timer = setInterval(tick, poll);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [poll, environment]);

  return { environment, setEnvironment, status, busy, error, setError, run };
}
