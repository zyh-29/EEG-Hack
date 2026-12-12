"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, Eye, Moon, Power, RefreshCw, SwitchCamera, Video } from "lucide-react";
import { useCamera } from "@/hooks/use-camera";
import { useHealth } from "@/hooks/use-health";
import { useWakeLock } from "@/hooks/use-wake-lock";
import { useWatch } from "@/hooks/use-watch";
import {
  isArmed,
  loadIdentity,
  saveIdentity,
  setArmed,
  type CameraIdentity,
  type Facing,
} from "@/lib/camera-identity";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StatusDot } from "@/components/ui/status-dot";
import { PhaseBadge } from "@/components/camera/watch-status";

const RECOVER_MS = 5000; // retry the camera this often after it drops
const STALE_MS = 15000; // no answer from the backend for this long = offline

/**
 * Camera station: turns this device (typically an old phone on a stand) into
 * a 24/7 Recall camera. Full screen, back camera, screen kept awake, restarts
 * the camera if it drops, and keeps retrying if the backend goes away.
 * Frames go to the same /api/watch/frame endpoint as every other camera, so
 * everything it sees lands in the shared Memories and Search.
 */
export default function StationPage() {
  const stationRun = useRef(0);
  useEffect(() => () => { stationRun.current += 1; }, []);
  const [identity, setIdentity] = useState<CameraIdentity | null>(null);
  const [resumable, setResumable] = useState(false);
  const [live, setLive] = useState(false);
  const [dim, setDim] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [now, setNow] = useState(0); // set after mount (no clock reads during prerender)
  const [aspect, setAspect] = useState(16 / 9);

  const { videoRef, status: camStatus, error: camError, start: camStart, stop: camStop, captureFrame } = useCamera();
  const { active: wakeActive, request: wakeRequest, release: wakeRelease } = useWakeLock();
  const { health } = useHealth();
  const watch = useWatch({
    capture: captureFrame,
    identity,
    deviceId: identity?.id ?? "pending",
    locationName: identity?.location ?? "",
    cameraName: identity?.name || undefined,
    kind: "station",
  });

  // Load this browser's camera identity (client only).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading localStorage after mount
    setIdentity(loadIdentity());
    setResumable(isArmed());
  }, []);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 1000);
    const onVis = () => setHidden(document.visibilityState !== "visible");
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  const { start: watchStart, stop: watchStop, reset: watchReset } = watch;

  const goLive = useCallback(
    async (facing: Facing) => {
      stationRun.current++;
      setLive(true);
      setArmed(true);
      void wakeRequest();
      if (await camStart(facing, identity?.fixedRig)) watchStart();
    },
    [camStart, wakeRequest, watchStart, identity?.fixedRig],
  );

  const shutdown = useCallback(() => {
    stationRun.current++;
    watchStop();
    camStop();
    void wakeRelease();
    setArmed(false);
    setLive(false);
    setDim(false);
    setResumable(false);
  }, [camStop, wakeRelease, watchStop]);

  // Self-healing: if the camera drops while live, keep trying to bring it back.
  useEffect(() => {
    const interrupted = camError === "The camera stopped." || camError === "The camera is in use by another application.";
    if (!live || hidden || !identity || camStatus !== "error" || !interrupted) return;
    const t = setTimeout(async () => {
      if (await camStart(identity.facing, identity.fixedRig)) watchStart();
    }, RECOVER_MS);
    return () => clearTimeout(t);
  }, [live, hidden, identity, camStatus, camError, camStart, watchStart]);

  // Coming back to the page: browsers may have paused the video.
  useEffect(() => {
    if (!hidden && live) void videoRef.current?.play().catch(() => undefined);
  }, [hidden, live, videoRef]);

  const flip = async () => {
    if (!identity) return;
    const run = ++stationRun.current;
    const next: CameraIdentity = { ...identity, facing: identity.facing === "user" ? "environment" : "user" };
    setIdentity(next);
    saveIdentity(next);
    watchStop();
    if (await camStart(next.facing, next.fixedRig)) {
      await watchReset().catch(() => undefined); // new view = new baseline
      if (stationRun.current === run) watchStart();
    }
  };

  const connected = watch.lastContact !== null && now - watch.lastContact < STALE_MS;
  if (!identity) return null;

  if (!live) {
    return (
      <Setup
        identity={identity}
        resumable={resumable}
        detectorReady={health?.vision_status === "ready" && health.vision_mode !== "mock"}
        onChange={(next) => {
          setIdentity(next);
          saveIdentity(next);
        }}
        onStart={() => void goLive(identity.facing)}
      />
    );
  }

  const status = camError || watch.error
    ? { tone: "danger" as const, text: camError ?? watch.error }
    : !connected
    ? { tone: "danger" as const, text: watch.error ?? "Connecting to Recall…" }
    : camStatus !== "active"
      ? { tone: "warning" as const, text: camError ?? "Starting camera…" }
      : { tone: "success" as const, text: "Watching" };
  const lastChange = watch.log[0];

  return (
    <div className="fixed inset-0 z-50 bg-black text-fg">
      {/* Video + boxes share one box with the camera's aspect ratio, so boxes line up
          (and mirror together for the front camera). */}
      <div className="absolute inset-0 flex items-center justify-center">
        <div
          className={cn("relative max-h-full max-w-full", identity.facing === "user" && "-scale-x-100")}
          style={{ aspectRatio: aspect, width: `min(100vw, calc(100dvh * ${aspect}))` }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
            }}
            className="size-full"
          />

        </div>
      </div>

      {/* Top bar */}
      <div className="absolute inset-x-0 top-0 flex items-center gap-3 bg-gradient-to-b from-black/80 to-transparent px-4 pt-[max(env(safe-area-inset-top),12px)] pb-6 text-xs">
        <StatusDot tone={status.tone} pulse={status.tone === "success"} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{identity.name || identity.id}</p>
          <p className="text-muted">
            {status.text}
            {identity.location && ` · ${identity.location}`}
          </p>
        </div>
        <PhaseBadge phase={watch.phase} />
      </div>

      {/* Bottom bar */}
      <div className="absolute inset-x-0 bottom-0 space-y-3 bg-gradient-to-t from-black/85 to-transparent px-4 pt-8 pb-[max(env(safe-area-inset-bottom),12px)]">
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {watch.scene.length ? (
            watch.scene.map((o, i) => (
              <span key={`${o.name}-${i}`} className="rounded-md border border-white/15 bg-black/40 px-2 py-0.5">
                {o.name}
              </span>
            ))
          ) : (
            <span className="text-muted">No tracked items in view</span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-muted">
          <span className="flex-1 truncate">
            {lastChange
              ? `Last: ${lastChange.object_name} ${lastChange.kind} ${formatRelative(lastChange.at, now)}`
              : "No changes yet"}
            {" · "}
            {watch.stats.framesSent} frames · {watch.stats.stored} saved
            {!wakeActive && " · screen may sleep"}
          </span>
          {watch.liveViewer && (
            <span className="flex shrink-0 items-center gap-1 rounded-md bg-red-500/15 px-1.5 py-0.5 text-red-300">
              <Eye className="size-3" /> Viewed live
            </span>
          )}
        </div>
        {/* Four equal columns: fits a 320px-wide phone. */}
        <div className="grid grid-cols-4 gap-2">
          <Button size="sm" className="px-1" icon={<Moon className="size-3.5 shrink-0" />} onClick={() => setDim(true)}>
            Dim
          </Button>
          <Button size="sm" className="px-1" icon={<SwitchCamera className="size-3.5 shrink-0" />} onClick={() => void flip()}>
            Flip
          </Button>
          <Button
            size="sm"
            className="px-1"
            title="Forget the current scene; the next frame becomes a new baseline"
            icon={<RefreshCw className="size-3.5 shrink-0" />}
            onClick={() => void watchReset()}
          >
            Reset
          </Button>
          <Button size="sm" variant="danger" className="px-1" icon={<Power className="size-3.5 shrink-0" />} onClick={shutdown}>
            Stop
          </Button>
        </div>
      </div>

      {/* Dim mode: black screen (saves battery/OLED), capture continues. */}
      {dim && (
        <button
          className="absolute inset-0 flex flex-col items-center justify-end bg-black pb-10 text-[11px] text-subtle"
          onClick={() => setDim(false)}
          aria-label="Wake display"
        >
          <span className="flex items-center gap-2">
            <StatusDot tone={status.tone} />
            {status.text} · {watch.stats.stored} saved · tap to wake
          </span>
        </button>
      )}

      {hidden && (
        <div className="absolute inset-x-4 top-20 rounded-lg border border-warning/30 bg-warning/15 p-3 text-xs text-warning">
          This page is in the background. Phones pause the camera for background pages, so keep it open
          and on screen.
        </div>
      )}
    </div>
  );
}

function Setup({
  identity,
  resumable,
  detectorReady,
  onChange,
  onStart,
}: {
  identity: CameraIdentity;
  resumable: boolean;
  detectorReady: boolean;
  onChange: (next: CameraIdentity) => void;
  onStart: () => void;
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onStart();
  };
  return (
    <div className="mx-auto max-w-md space-y-6">
      <Link href="/cameras" className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-fg">
        <ArrowLeft className="size-3.5" /> All cameras
      </Link>
      <div className="space-y-1.5">
        <h1 className="text-xl font-semibold tracking-tight">Use this device as a camera</h1>
        <p className="text-sm text-muted">
          Prop this phone up facing the area to watch and plug it in. It sends a frame each second to Recall,
          which saves a memory only when something appears, moves or disappears.
        </p>
      </div>

      <form onSubmit={submit} className="space-y-4 rounded-xl border border-border bg-surface p-5">
        <Input
          label="Camera name"
          placeholder="Kitchen phone"
          value={identity.name}
          maxLength={60}
          onChange={(e) => onChange({ ...identity, name: e.target.value })}
        />
        <Input
          label="What it's watching"
          placeholder="Kitchen counter"
          hint="Used in answers, e.g. “last seen at Kitchen counter · left side”."
          value={identity.location}
          maxLength={120}
          onChange={(e) => onChange({ ...identity, location: e.target.value })}
        />
        <Input label="Shared environment ID" value={identity.environmentId} required
          pattern="[A-Za-z0-9_\-]{1,64}" maxLength={64} hint="Use the same ID on the three phones."
          onChange={(e) => onChange({ ...identity, environmentId: e.target.value })} />
        <label className="block space-y-1 text-xs text-muted">
          <span>Camera role</span>
          <select className="block w-full rounded-md border border-border bg-bg p-2 text-fg"
            required={identity.fixedRig} value={identity.cameraRole}
            onChange={(e) => onChange({ ...identity, cameraRole: e.target.value as CameraIdentity["cameraRole"] })}>
            <option value="">Unassigned</option>
            {(["camera_a", "camera_b", "camera_c"] as const).map(role => <option key={role}>{role}</option>)}
          </select>
        </label>
        <label className="block text-sm">
          <input type="checkbox" checked={!!identity.fixedRig} className="mr-2"
            onChange={e => onChange({ ...identity, fixedRig: e.target.checked })} />
          Fixed rig · full-resolution frames
          <span className="mt-1 block text-xs text-muted">Use a stand. Keep the same orientation, lens and zoom. Higher network usage.</span>
        </label>
        <Input label="Calibration reference (optional)" value={identity.calibrationRef} maxLength={120}
          onChange={(e) => onChange({ ...identity, calibrationRef: e.target.value })} />
        <div className="space-y-1.5">
          <span className="text-xs text-muted">Camera</span>
          <div className="flex rounded-lg border border-border bg-bg p-0.5">
            {(["environment", "user"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => onChange({ ...identity, facing: f })}
                className={cn(
                  "flex-1 rounded-md py-1.5 text-xs transition-colors",
                  identity.facing === f ? "bg-white/[0.08] text-fg" : "text-muted hover:text-fg",
                )}
              >
                {f === "environment" ? "Back camera" : "Front camera"}
              </button>
            ))}
          </div>
        </div>
        <Button type="submit" variant="primary" className="w-full" icon={<Video className="size-4" />}>
          {resumable ? "Resume watching" : "Start watching"}
        </Button>
        {!detectorReady && (
          <p className="text-xs text-warning">
            The detector isn&apos;t ready on the Recall computer yet. You can start anyway; frames are analyzed
            once it is.
          </p>
        )}
        <p className="font-mono text-[11px] text-subtle">Camera ID: {identity.id}</p>
      </form>

      <ul className="space-y-1.5 text-xs text-subtle">
        <li>Keep this page open and on screen. Use “Dim” to black out the screen; it keeps watching.</li>
        <li>Plug the phone in. Turn off auto-lock if the screen still sleeps.</li>
        <li>Several phones can run this at once; each shows up on the Cameras page.</li>
      </ul>
    </div>
  );
}
