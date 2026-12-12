"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { Aperture, Eye, EyeOff, RotateCcw, Smartphone, Square, UserRound } from "lucide-react";
import { useCamera } from "@/hooks/use-camera";
import { useHealth } from "@/hooks/use-health";
import { useWatch } from "@/hooks/use-watch";
import { api } from "@/services/api";
import { cn } from "@/lib/cn";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState } from "@/components/ui/state";
import { CameraView } from "@/components/camera/camera-view";
import { CaptureResult } from "@/components/camera/capture-result";
import { ChangeLog } from "@/components/camera/change-log";
import { LiveOverlay } from "@/components/camera/live-overlay";
import { MotionMeter, PhaseBadge } from "@/components/camera/watch-status";
import { loadIdentity } from "@/lib/camera-identity";
import type { CaptureResponse } from "@/types";

type Mode = "watch" | "manual";
type UploadState =
  | { kind: "idle" }
  | { kind: "uploading" }
  | { kind: "done"; result: CaptureResponse }
  | { kind: "error"; message: string };


function VisionNotice() {
  const { health } = useHealth();
  if (!health) return null;
  if (health.vision_mode === "mock")
    return (
      <ErrorState message="Watch mode needs a real detector. Set VISION_MODE=yolo_world in backend/.env, install requirements-vision.txt, and restart the backend." />
    );
  if (health.vision_status === "error")
    return <ErrorState message={health.vision_error ?? "The object detector failed to load."} />;
  if (health.vision_status !== "ready")
    return <p className="text-xs text-subtle">Loading the object detector (about 10 seconds after the backend starts)…</p>;
  return null;
}

export default function CameraPage() {
  const camera = useCamera();
  const { health } = useHealth();
  const [mode, setMode] = useState<Mode>("watch");
  const [location, setLocation] = useState("");
  const [label, setLabel] = useState("");
  const [demo, setDemo] = useState(false);
  const [upload, setUpload] = useState<UploadState>({ kind: "idle" });
  // Same per-browser camera ID as the station page, so this view also shows up on Cameras.
  const [identity, setIdentity] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    const { id, name } = loadIdentity();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is client-only
    setIdentity({ id, name });
  }, []);
  const watch = useWatch({
    capture: camera.capture,
    deviceId: identity?.id ?? "browser",
    locationName: location,
    cameraName: identity?.name || undefined,
  });

  const active = camera.status === "active";
  const recent = useMemo(() => {
    const latest = watch.log[0]?.at;
    return new Set(watch.log.filter((e) => e.at === latest).map((e) => e.object_name));
  }, [watch.log]);

  const startWatching = async () => {
    if (!active && !(await camera.start())) return;
    watch.start();
  };

  const stopCamera = () => {
    watch.stop();
    camera.stop();
  };

  const capture = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!active || upload.kind === "uploading") return;
    setUpload({ kind: "uploading" });
    try {
      const image = await camera.capture();
      const result = await api.capture({
        image,
        filename: `capture-${Date.now()}.jpg`,
        locationName: location,
        objectLabel: label,
        includeDemoDetections: demo,
      });
      setUpload({ kind: "done", result });
      setLabel("");
    } catch (err) {
      setUpload({ kind: "error", message: err instanceof Error ? err.message : "Upload failed" });
    }
  };

  return (
    <>
      <PageHeader
        title="Camera"
        description={
          mode === "watch"
            ? "Leave the camera running. Recall saves a memory only when something appears, moves or disappears."
            : "Capture a single frame, optionally with a manual label."
        }
        actions={
          <>
            <Link href="/station" className="hidden sm:block">
              <Button size="sm" variant="ghost" icon={<Smartphone className="size-3.5" />}>
                24/7 camera mode
              </Button>
            </Link>
            <div className="flex rounded-lg border border-border bg-surface p-0.5" role="tablist">
              {(["watch", "manual"] as const).map((m) => (
                <button
                  key={m}
                  role="tab"
                  aria-selected={mode === m}
                  onClick={() => {
                    if (m === "manual") watch.stop();
                    setMode(m);
                  }}
                  className={cn(
                    "rounded-md px-3 py-1 text-xs transition-colors",
                    mode === m ? "bg-white/[0.08] text-fg" : "text-muted hover:text-fg",
                  )}
                >
                  {m === "watch" ? "Watch" : "Manual capture"}
                </button>
              ))}
            </div>
            {active && (
              <Button size="sm" variant="ghost" icon={<Square className="size-3" />} onClick={stopCamera}>
                Stop camera
              </Button>
            )}
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-[1.5fr_1fr]">
        <Card className="space-y-4 p-4">
          <CameraView
            videoRef={camera.videoRef}
            status={camera.status}
            error={camera.error}
            onStart={mode === "watch" ? startWatching : camera.start}
            overlay={mode === "watch" && watch.running ? <LiveOverlay scene={watch.scene} highlight={recent} /> : null}
            badge={mode === "watch" && watch.running ? <PhaseBadge phase={watch.phase} /> : null}
          />

          {mode === "watch" ? (
            <div className="space-y-4">
              <VisionNotice />
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <Input
                    id="location"
                    label="Camera location"
                    placeholder="e.g. Bedroom desk"
                    value={location}
                    maxLength={120}
                    onChange={(e) => setLocation(e.target.value)}
                    hint="Prefixed to every stored location, e.g. “Bedroom desk · lower left”."
                  />
                </div>
                {watch.running ? (
                  <Button icon={<EyeOff className="size-4" />} onClick={watch.stop}>
                    Stop watching
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    icon={<Eye className="size-4" />}
                    onClick={startWatching}
                    disabled={camera.status === "starting"}
                  >
                    Start watching
                  </Button>
                )}
              </div>
              {watch.error && <ErrorState message={watch.error} />}
            </div>
          ) : (
            <form onSubmit={capture} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  id="location"
                  label="Location"
                  placeholder="e.g. Desk, Kitchen counter"
                  value={location}
                  maxLength={120}
                  onChange={(e) => setLocation(e.target.value)}
                />
                <Input
                  id="label"
                  label="Object label (manual)"
                  placeholder="e.g. wallet"
                  value={label}
                  maxLength={120}
                  onChange={(e) => setLabel(e.target.value)}
                  hint="Stored as a manual observation, in addition to anything the detector finds."
                />
              </div>
              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
                {health?.vision_mode === "mock" ? (
                  <label className="flex items-center gap-2 text-xs text-muted">
                    <input
                      type="checkbox"
                      checked={demo}
                      onChange={(e) => setDemo(e.target.checked)}
                      className="size-3.5 accent-[var(--color-warning)]"
                    />
                    Add demo detections (canned mock data, not real analysis)
                  </label>
                ) : (
                  <span />
                )}
                <Button
                  type="submit"
                  variant="primary"
                  disabled={!active}
                  loading={upload.kind === "uploading"}
                  icon={<Aperture className="size-4" />}
                >
                  {upload.kind === "uploading" ? "Uploading" : "Capture frame"}
                </Button>
              </div>
            </form>
          )}
        </Card>

        {mode === "watch" ? (
          <div className="space-y-6">
            <Card>
              <CardHeader
                title="Live status"
                action={
                  watch.running && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<RotateCcw className="size-3" />}
                      onClick={() => void watch.reset()}
                      title="Forget the tracked scene; the next frame becomes a new baseline"
                    >
                      Rebaseline
                    </Button>
                  )
                }
              />
              <div className="space-y-4 p-4">
                <MotionMeter value={watch.motion} />
                <dl className="grid grid-cols-3 gap-3 text-center">
                  {[
                    ["Frames", watch.stats.framesSent],
                    ["Analyses", watch.stats.analyses],
                    ["Saved", watch.stats.stored],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-lg border border-border bg-bg/60 py-2">
                      <dd className="font-mono text-base text-fg tabular-nums">{v}</dd>
                      <dt className="text-[10.5px] text-subtle">{k}</dt>
                    </div>
                  ))}
                </dl>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-muted">
                    <span>In view ({watch.scene.length})</span>
                    {watch.personPresent && (
                      <Badge>
                        <UserRound className="size-3" /> Person in view (not stored)
                      </Badge>
                    )}
                  </div>
                  <div className="flex min-h-6 flex-wrap gap-1">
                    {watch.scene.length ? (
                      watch.scene.map((o, i) => <Badge key={`${o.name}-${i}`}>{o.name}</Badge>)
                    ) : (
                      <span className="text-[11px] text-subtle">
                        {watch.running ? "No tracked objects in view" : "Not watching"}
                      </span>
                    )}
                  </div>
                </div>
                {health && (
                  <p className="text-[11px] text-subtle">
                    Detector: <span className="font-mono text-muted">{health.vision_mode}</span>
                    {health.vision_status !== "ready" && ` (${health.vision_status})`}
                  </p>
                )}
              </div>
            </Card>

            <Card>
              <CardHeader title="Changes" description="Saved to memory, newest first" />
              <ChangeLog entries={watch.log} />
            </Card>
          </div>
        ) : (
          <Card>
            <CardHeader title="Last capture" description="Preview, upload status and detected objects" />
            <div className="p-4">
              {upload.kind === "idle" && (
                <EmptyState
                  icon={<Aperture className="size-4" />}
                  title="No capture yet"
                  description="Start the camera, add a location (and optionally a label), then capture a frame."
                />
              )}
              {upload.kind === "uploading" && (
                <EmptyState icon={<Aperture className="size-4 animate-pulse" />} title="Uploading frame" />
              )}
              {upload.kind === "error" && (
                <ErrorState message={upload.message} onRetry={active ? capture : undefined} />
              )}
              {upload.kind === "done" && <CaptureResult result={upload.result} />}
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
