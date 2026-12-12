"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { clockFields, measureClock } from "@/lib/space/clock";
import { api, ApiError } from "@/services/api";
import type { CameraIdentity } from "@/lib/camera-identity";
import type { useCamera } from "./use-camera";
import type { ChangeEvent, Frame, TrackedObject, WatchPhase } from "@/types";

const INTERVAL_MS = 1000;
const ERROR_BACKOFF_MS = 3000;
// While someone watches this camera live, a second loop sends small frames
// just for the video (not analyzed), independent of the 1/s analysis loop.
const LIVE_FRAME_MS = 100; // up to ~10 frames/s
const LIVE_MAX_WIDTH = 640;
const LIVE_QUALITY = 0.6;
const MAX_WIDTH = 960; // enough for detection, small enough to send every second
const MAX_LOG = 50;

export interface LoggedChange extends ChangeEvent {
  id: string;
  at: string; // ISO time the change was stored
  frameId: string | null;
}

export interface WatchStats {
  framesSent: number;
  analyses: number;
  stored: number;
}

interface Options {
  capture: ReturnType<typeof useCamera>["captureFrame"];
  identity?: CameraIdentity | null;
  deviceId: string;
  locationName: string;
  cameraName?: string;
  /** "station" = phone-as-camera (Home plan and up). */
  kind?: "browser" | "station";
}

/**
 * Sends one frame at a time to /api/watch/frame. The backend decides whether
 * anything changed; this loop never overlaps requests, so a slow analysis just
 * lowers the frame rate instead of piling up uploads.
 */
export function useWatch({ capture, deviceId, locationName, cameraName, identity, kind = "browser" }: Options) {
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<WatchPhase | null>(null);
  const [motion, setMotion] = useState(0);
  const [scene, setScene] = useState<TrackedObject[]>([]);
  const [personPresent, setPersonPresent] = useState(false);
  const [log, setLog] = useState<LoggedChange[]>([]);
  const [lastFrame, setLastFrame] = useState<Frame | null>(null);
  const [stats, setStats] = useState<WatchStats>({ framesSent: 0, analyses: 0, stored: 0 });
  const [error, setError] = useState<string | null>(null);
  const [lastContact, setLastContact] = useState<number | null>(null);
  const [liveViewer, setLiveViewer] = useState(false);

  const controller = useRef<AbortController | null>(null);
  const runId = useRef(0);
  const location = useRef(locationName);
  const name = useRef(cameraName);
  useEffect(() => {
    location.current = locationName;
    name.current = cameraName;
  }, [locationName, cameraName]);

  const stop = useCallback(() => {
    runId.current += 1; // invalidates the running loop
    controller.current?.abort();
    setLiveViewer(false);
    setRunning(false);
    setPhase(null);
  }, []);

  const start = useCallback(() => {
    const id = ++runId.current;
    controller.current?.abort();
    const run = new AbortController();
    controller.current = run;
    const session = crypto.randomUUID();
    let sequence = 0;
    let clock: Awaited<ReturnType<typeof measureClock>> = null;
    if (kind === "station" && identity?.fixedRig) {
      const probe = async () => { clock = await measureClock(run.signal); };
      void probe();
      const timer = setInterval(probe, 20000);
      run.signal.addEventListener("abort", () => clearInterval(timer), {once:true});
    }
    setLiveViewer(false);
    setLastContact(null);
    setRunning(true);
    setError(null);

    const loop = async () => {
      while (runId.current === id) {
        const started = performance.now();
        let delay = INTERVAL_MS;
        try {
          const full = kind === "station" && identity?.fixedRig;
          const timing = full ? clockFields(clock, started, Date.now()) : {};
          const frame = full ? await capture(0.94) : await capture(0.75, MAX_WIDTH);
          // Bind calibration to capture settings without sending the browser's raw hardware ID.
          const fingerprint = full ? await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
            JSON.stringify([...frame.optics, identity.facing, frame.angle, identity.calibrationRef]),
          )) : null;
          if (run.signal.aborted) return;
          const res = await api.watchFrame(frame.blob, deviceId, location.current, name.current, {
            ...timing,
            ...(fingerprint && { rig_config: Array.from(new Uint8Array(fingerprint), b => b.toString(16).padStart(2, "0")).join("") }),
            capture_session_id: session, frame_sequence: String(++sequence),
            captured_at: frame.capturedAt, frame_width: String(frame.width), frame_height: String(frame.height),
            ...(frame.angle === undefined ? {} : { screen_angle_deg: String(frame.angle) }),
            ...(identity?.cameraRole && { camera_role: identity.cameraRole }),
            ...(identity?.environmentId && { environment_id: identity.environmentId }),
            ...(identity?.calibrationRef && { calibration_ref: identity.calibrationRef }),
          }, run.signal, kind);
          if (runId.current !== id) return;
          setError(res.analysis_error);
          setLastContact(Date.now());
          setLiveViewer(res.live_viewer);
          setPhase(res.phase);
          setMotion(res.motion);
          setScene(res.scene);
          if (res.analyzed) setPersonPresent(res.person_present);
          setStats((s) => ({
            framesSent: s.framesSent + 1,
            analyses: s.analyses + (res.analyzed ? 1 : 0),
            stored: s.stored + (res.stored ? 1 : 0),
          }));
          if (res.stored) {
            const at = new Date().toISOString();
            setLastFrame(res.frame);
            setLog((prev) =>
              [
                ...res.changes.map((c, i) => ({
                  ...c,
                  id: `${at}-${i}`,
                  at,
                  frameId: res.frame?.id ?? null,
                })),
                ...prev,
              ].slice(0, MAX_LOG),
            );
          }
        } catch (e) {
          if (runId.current !== id) return;
          setError(e instanceof Error ? e.message : "Watch request failed");
          if (e instanceof ApiError && e.isUpgrade) {
            // Plan limit (camera count or kind): retrying won't help, so stop.
            runId.current += 1;
            run.abort();
            setLiveViewer(false);
            setRunning(false);
            setPhase(null);
            return;
          }
          delay = ERROR_BACKOFF_MS;
        }
        const elapsed = performance.now() - started;
        // Aim at the next whole server second without queuing uploads.
        if (clock && delay === INTERVAL_MS && clockFields(clock, performance.now(), Date.now()).clock_offset_ms) {
          const wait = INTERVAL_MS - ((Date.now()+clock.offset) % INTERVAL_MS);
          delay = elapsed + wait + (elapsed+wait < INTERVAL_MS/2 ? INTERVAL_MS : 0);
        }
        await new Promise((r) => setTimeout(r, Math.max(0, delay - elapsed)));
      }
    };
    void loop();
  }, [capture, deviceId, identity, kind]);

  const reset = useCallback(async () => {
    await api.resetWatch(deviceId);
    setScene([]);
    setPhase(null);
  }, [deviceId]);

  // Live video loop: runs only while the backend says someone is watching.
  useEffect(() => {
    if (!running || !liveViewer) return;
    const live = new AbortController();
    let alive = true;
    // Only shed preview load. Full resolution calibration and analysis stay unchanged.
    let pressure = 0;
    const loop = async () => {
      while (alive) {
        const started = performance.now();
        try {
          const frame = await capture(pressure >= 3 ? 0.5 : LIVE_QUALITY, LIVE_MAX_WIDTH);
          if (!alive) return;
          const res = await api.watchLiveFrame(frame.blob, deviceId, live.signal);
          if (!alive) return;
          if (!res.live_viewer) {
            setLiveViewer(false); // viewer closed: back to analysis frames only
            return;
          }
        } catch {
          if (!alive) return;
          await new Promise((r) => setTimeout(r, ERROR_BACKOFF_MS));
          continue;
        }
        const elapsed = performance.now() - started;
        pressure = Math.max(0, Math.min(6, pressure + (elapsed > 150 ? 1 : -1)));
        await new Promise((r) => setTimeout(r, Math.max(0, (pressure >= 3 ? 250 : LIVE_FRAME_MS) - elapsed)));
      }
    };
    void loop();
    return () => {
      live.abort();
      alive = false;
    };
  }, [running, liveViewer, capture, deviceId]);

  // Stop the loop when the component unmounts (navigating away).
  useEffect(() => () => {
    runId.current += 1;
    controller.current?.abort();
  }, []);

  return {
    running, phase, motion, scene, personPresent, log, lastFrame, stats, error, lastContact, liveViewer, start, stop, reset,
  };
}
