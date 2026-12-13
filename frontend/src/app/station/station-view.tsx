"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ChevronRight, Eye, Moon, RefreshCw, Square, SwitchCamera, Video } from "lucide-react";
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
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";

const PLACES = ["Desk", "Kitchen counter", "Living room", "Hallway", "Nightstand"];
const RECOVER_MS = 5000; // retry the camera this often after it drops
const STALE_MS = 15000; // no answer from the backend for this long = offline

/**
 * Camera station: turns this device (typically an old phone on a stand) into
 * a 24/7 Recall camera. Full screen, back camera, screen kept awake, restarts
 * the camera if it drops, and keeps retrying if the backend goes away.
 * Frames go to the same /api/watch/frame endpoint as every other camera, so
 * everything it sees lands in the shared Memories and Search.
 */
export function StationView() {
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
    <div className="always-dark fixed inset-0 z-50 bg-black">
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
      <div className="absolute inset-x-0 top-0 flex items-center gap-3 bg-gradient-to-b from-black/75 to-transparent pr-[max(env(safe-area-inset-right),1.25rem)] pl-[max(env(safe-area-inset-left),1.25rem)] pt-[max(env(safe-area-inset-top),16px)] pb-10">
        <StatusDot tone={status.tone} pulse={status.tone === "success"} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{identity.name || "This phone"}</p>
          <p className="truncate text-xs text-muted">
            {status.text}
            {identity.location && ` · ${identity.location}`}
          </p>
        </div>
        {watch.liveViewer && (
          <span className="flex shrink-0 items-center gap-1.5 rounded-full bg-danger/25 px-2.5 py-1 text-xs text-fg">
            <Eye className="size-3.5" /> Viewed live
          </span>
        )}
      </div>

      {/* Bottom bar */}
      <div className="absolute inset-x-0 bottom-0 space-y-5 bg-gradient-to-t from-black/85 to-transparent pr-[max(env(safe-area-inset-right),1.25rem)] pl-[max(env(safe-area-inset-left),1.25rem)] pt-14 pb-[max(env(safe-area-inset-bottom),20px)]">
        <div className="space-y-2.5 text-center">
          <div className="flex flex-wrap justify-center gap-1.5 text-xs">
            {[...new Set(watch.scene.map((o) => o.name))].map((name) => (
              <span key={name} className="rounded-full bg-white/15 px-3 py-1 font-medium backdrop-blur-md">
                {name}
              </span>
            ))}
          </div>
          <p className="truncate text-xs text-muted">
            {lastChange
              ? `${lastChange.object_name} ${lastChange.kind} ${formatRelative(lastChange.at, now)}`
              : watch.scene.length
                ? "No changes yet"
                : "Nothing recognized in view yet"}
            {!wakeActive && " · screen may sleep"}
          </p>
        </div>
        {/* Four equal columns: fits a 320px-wide phone. */}
        <div className="mx-auto grid max-w-sm grid-cols-4 gap-2">
          <Control icon={<Moon />} label="Dim" onClick={() => setDim(true)} />
          <Control icon={<SwitchCamera />} label="Flip" onClick={() => void flip()} />
          <Control
            icon={<RefreshCw />}
            label="Start over"
            title="Forget what is in view; the next picture becomes the new starting point"
            onClick={() => void watchReset()}
          />
          <Control icon={<Square className="fill-current" />} label="Stop" danger onClick={shutdown} />
        </div>
      </div>

      {/* Dim mode: black screen (saves battery/OLED), capture continues. */}
      {dim && (
        <button
          className="absolute inset-0 flex flex-col items-center justify-end bg-black pb-10 text-[12px] text-subtle"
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
        <div className="absolute inset-x-4 top-24 rounded-2xl bg-elevated p-4 text-xs text-warning">
          This page is in the background. Phones pause the camera for background pages, so keep it open
          and on screen.
        </div>
      )}
    </div>
  );
}

function Control({
  icon,
  label,
  title,
  danger = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  title?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} title={title} className="pressable flex flex-col items-center gap-1.5 text-[12px] font-medium">
      <span
        className={cn(
          "flex size-14 items-center justify-center rounded-full backdrop-blur-xl [&>svg]:size-6",
          danger ? "bg-[#ff453a] text-white" : "bg-white/18",
        )}
      >
        {icon}
      </span>
      {label}
    </button>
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
    <div className="mx-auto max-w-md">
      <PageHeader
        back={{ href: "/cameras", label: "Cameras" }}
        title="Use as a camera"
        description="Prop it up facing what you want to watch, and plug it in."
      />
      <form onSubmit={submit} className="space-y-6">
        <Card className="space-y-4 p-5">
          <div className="space-y-2.5">
            <Input
              id="camera-place"
              label="What is it looking at?"
              placeholder="Kitchen counter"
              hint={`Recall answers with this: “Your keys were last seen at ${identity.location.trim() || "Kitchen counter"}”.`}
              value={identity.location}
              required
              pattern=".*\S.*"
              title="Name the place, so Recall can tell you where things are"
              maxLength={120}
              onChange={(e) => onChange({ ...identity, location: e.target.value })}
            />
            {!identity.location.trim() && (
              <div className="flex flex-wrap gap-2" role="group" aria-label="Suggestions">
                {PLACES.map((place) => (
                  <button
                    key={place}
                    type="button"
                    onClick={() => onChange({ ...identity, location: place })}
                    className="pressable min-h-9 rounded-full bg-fill px-3.5 text-xs text-fg"
                  >
                    {place}
                  </button>
                ))}
              </div>
            )}
          </div>
          <Input
            id="camera-name"
            label="Camera name"
            placeholder="Kitchen phone"
            value={identity.name}
            maxLength={60}
            onChange={(e) => onChange({ ...identity, name: e.target.value })}
          />
          <Segmented
            label="Camera"
            options={[
              { value: "environment", label: "Back camera" },
              { value: "user", label: "Front camera" },
            ]}
            value={identity.facing}
            onChange={(facing) => onChange({ ...identity, facing })}
          />
        </Card>

        <div className="space-y-3">
          <Button type="submit" variant="primary" className="w-full" icon={<Video className="size-5" />}>
            {resumable ? "Resume watching" : "Start watching"}
          </Button>
          <p className="px-2 text-center text-xs text-subtle">
            {detectorReady
              ? "Keep this page open. Dim turns the screen black while it keeps watching."
              : "Recall is still getting ready. You can start now; pictures are checked as soon as it is."}
          </p>
        </div>

        <details className="group/advanced rounded-2xl bg-surface px-5 py-4 shadow-card">
          <summary className="-my-3 flex min-h-11 list-none items-center text-sm [&::-webkit-details-marker]:hidden">
            <span className="flex-1">Advanced</span>
            <ChevronRight className="size-4 text-subtle transition-transform group-open/advanced:rotate-90" />
          </summary>
          <div className="mt-6 space-y-4">
            <Input
              id="camera-environment"
              label="Environment ID"
              value={identity.environmentId}
              required
              pattern="[A-Za-z0-9_\-]{1,64}"
              maxLength={64}
              hint="The same on every phone in one room."
              onChange={(e) => onChange({ ...identity, environmentId: e.target.value })}
            />
            <label className="block space-y-1.5 text-xs text-muted">
              <span>Role</span>
              <select
                className="block h-11 w-full rounded-xl bg-fill px-3 text-sm text-fg"
                required={identity.fixedRig}
                value={identity.cameraRole}
                onChange={(e) => onChange({ ...identity, cameraRole: e.target.value as CameraIdentity["cameraRole"] })}
              >
                <option value="">None</option>
                {(["camera_a", "camera_b", "camera_c"] as const).map((role) => (
                  <option key={role}>{role}</option>
                ))}
              </select>
            </label>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0 accent-accent"
                checked={!!identity.fixedRig}
                onChange={(e) => onChange({ ...identity, fixedRig: e.target.checked })}
              />
              <span>
                Part of a fixed rig
                <span className="block text-xs text-subtle">
                  Sends full-size pictures. Keep the phone on a stand, with the same orientation, lens and zoom.
                </span>
              </span>
            </label>
            <Input
              id="camera-calibration"
              label="Calibration reference (optional)"
              value={identity.calibrationRef}
              maxLength={120}
              onChange={(e) => onChange({ ...identity, calibrationRef: e.target.value })}
            />
            <p className="text-xs text-subtle">Camera ID: {identity.id}</p>
          </div>
        </details>
      </form>
    </div>
  );
}
