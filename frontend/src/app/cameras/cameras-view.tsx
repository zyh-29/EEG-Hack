"use client";

import { cameraName } from "@/lib/place";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Cctv, ChevronRight, Play, Smartphone } from "lucide-react";
import { api } from "@/services/api";
import { formatRelative } from "@/lib/format";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/state";
import { StatusDot } from "@/components/ui/status-dot";
import { JoinCode } from "@/components/camera/join-code";
import { LiveOverlay } from "@/components/camera/live-overlay";
import { LiveViewer } from "@/components/camera/live-viewer";
import type { CameraInfo } from "@/types";

const POLL_MS = 3000;

export function CamerasView() {
  const [cameras, setCameras] = useState<CameraInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0); // set after mount (no clock reads during prerender)
  const [watching, setWatching] = useState<string | null>(null);
  const closeViewer = useCallback(() => setWatching(null), []);

  const load = useCallback(async () => {
    try {
      const res = await api.listCameras();
      setCameras(res.cameras);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load cameras");
    }
    setNow(Date.now());
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch, then polling
    void load();
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const online = cameras?.filter((c) => c.online).length ?? 0;

  const watchedCamera = watching ? (cameras?.find((c) => c.device_id === watching) ?? null) : null;

  return (
    <>
      <PageHeader
        title="Cameras"
        description={cameras?.length ? `${online} of ${cameras.length} watching` : undefined}
        actions={
          <Link href="/station">
            <Button size="sm" tabIndex={-1} icon={<Smartphone className="size-4" />}>
              Use this device
            </Button>
          </Link>
        }
      />

      {error && <ErrorState message={error} />}
      {!cameras && !error && <LoadingState label="Loading cameras" />}

      {cameras && (
        <div className="space-y-10">
          <div className="grid items-start gap-4 empty:hidden sm:grid-cols-2 xl:grid-cols-3">
            {cameras.map((c) => (
              <CameraCard
                key={c.device_id}
                camera={c}
                now={now}
                onChanged={load}
                onWatch={() => setWatching(c.device_id)}
              />
            ))}
          </div>
          <AddCamera empty={cameras.length === 0} />
        </div>
      )}

      {watchedCamera && <LiveViewer camera={watchedCamera} onClose={closeViewer} />}
    </>
  );
}

function AnalyzedPreview({ camera }: { camera: CameraInfo }) {
  const [aspect, setAspect] = useState<number | null>(null); // the picture's width / height, once loaded
  return (
    <div className="absolute inset-0">
      {/* eslint-disable-next-line @next/next/no-img-element -- versioned analyzed JPEG */}
      <img
        src={api.cameraPreviewUrl(camera.device_id, camera.last_analysis ?? "0", camera.latest_analyzed?.received_at)}
        alt={`Analyzed preview from ${cameraName(camera)}`}
        className="size-full object-contain"
        onLoad={(e) => setAspect(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
      />
      {/* As big as the picture inside the 4:3 card, so the outlines line up with it. */}
      {aspect && (
        <div
          className="absolute top-1/2 left-1/2 -translate-1/2"
          style={aspect > 4 / 3 ? { width: "100%", aspectRatio: aspect } : { height: "100%", aspectRatio: aspect }}
        >
          <LiveOverlay observations={camera.spatial_observations} />
        </div>
      )}
    </div>
  );
}

function CameraCard({
  camera: c,
  now,
  onChanged,
  onWatch,
}: {
  camera: CameraInfo;
  now: number;
  onChanged: () => void;
  onWatch: () => void;
}) {
  const frame = c.latest_analyzed;
  const received = c.latest_received;
  const ready = !!(frame?.camera_role && received && frame.camera_role === received.camera_role
    && frame.environment_id === received.environment_id && frame.capture_session_id === received.capture_session_id
    && frame.frame_width === received.frame_width && frame.frame_height === received.frame_height
    && frame.screen_angle_deg === received.screen_angle_deg && !c.analysis_stale);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <Card className="overflow-hidden p-0">
      <button
        type="button"
        onClick={onWatch}
        disabled={!c.online}
        style={{ aspectRatio: "4 / 3" }}
        className="group relative block max-h-96 w-full bg-black text-left disabled:cursor-default"
        aria-label={`Watch ${cameraName(c)} live`}
      >
        {c.has_preview ? (
          <AnalyzedPreview key={c.latest_analyzed?.received_at} camera={c} />
        ) : (
          <div className="flex size-full items-center justify-center text-xs text-subtle">
            <Cctv className="mr-2 size-4" /> No analyzed view yet
          </div>
        )}
        <span className="absolute top-3 left-3 flex items-center gap-1.5 rounded-full bg-black/55 px-2.5 py-1 text-[12px] font-medium text-white backdrop-blur-md">
          <StatusDot tone={c.online ? "success" : "neutral"} pulse={c.online} />
          {c.online ? (c.person_present ? "Person in view" : "Watching") : "Offline"}
        </span>
        {c.online && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition group-hover:bg-black/40 group-hover:opacity-100 group-focus-visible:bg-black/40 group-focus-visible:opacity-100 pointer-coarse:items-end pointer-coarse:justify-end pointer-coarse:bg-transparent! pointer-coarse:p-3 pointer-coarse:opacity-100">
            <span className="flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-black">
              <Play className="size-3.5 fill-current" /> Watch live
            </span>
          </span>
        )}
      </button>

      <div className="space-y-3 p-4">
        <div>
          <p className="truncate text-base font-semibold">{cameraName(c)}</p>
          <p className="truncate text-xs text-subtle">
            {[c.location_name, c.online ? null : c.last_seen && `last on ${formatRelative(c.last_seen, now)}`]
              .filter(Boolean)
              .join(" · ") || "No place set"}
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {[...new Set(c.scene.map((o) => o.name))].map((name) => (
            <Badge key={name} className="max-w-full">
              <span className="-my-1 truncate py-1">{name}</span>
            </Badge>
          ))}
          {!c.scene.length && <span className="text-xs text-subtle">Nothing recognized in view</span>}
        </div>
        {c.analysis_error && <p className="text-xs text-warning">{c.analysis_error}</p>}

        <details className="group/details border-t border-border pt-3 text-xs text-subtle">
          <summary className="-my-2 flex min-h-10 list-none items-center gap-1 text-accent [&::-webkit-details-marker]:hidden">
            Details <ChevronRight className="size-3.5 transition-transform group-open/details:rotate-90" />
          </summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 [&>dd]:text-right [&>dd]:break-all [&>dd]:text-muted">
            <dt>Camera ID</dt>
            <dd>{c.device_id}</dd>
            <dt>Setup</dt>
            <dd>
              {received?.environment_id ?? "No environment"} · {received?.camera_role ?? "no role"}
            </dd>
            <dt>Pictures received</dt>
            <dd>{c.frames_received}</dd>
            <dt>Last received</dt>
            <dd>{received ? new Date(received.received_at).toLocaleTimeString() : "Waiting for the first"}</dd>
            <dt>Last analyzed</dt>
            <dd>
              {c.last_analysis ? new Date(c.last_analysis).toLocaleTimeString() : "Not yet"}
              {frame && ` · #${frame.frame_sequence ?? "unknown"}`}
              {c.analysis_stale && " · out of date"}
              {c.analysis_busy && " · working"}
            </dd>
            <dt>Calibration</dt>
            <dd>{ready ? "Ready" : "Waiting for a role and a fresh picture"}</dd>
            <dt>Changes saved</dt>
            <dd>
              {c.changes_stored}
              {c.last_change && ` · last ${formatRelative(c.last_change, now)}`}
            </dd>
          </dl>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              title="Forget what is in view now; the next picture becomes the new starting point"
              disabled={busy}
              onClick={() => void act(() => api.resetWatch(c.device_id))}
            >
              Start over
            </Button>
            {!c.online && (
              <Button
                size="sm"
                variant="danger"
                title="Remove from this list (its memories are kept)"
                disabled={busy}
                onClick={() => void act(() => api.forgetCamera(c.device_id))}
              >
                Remove
              </Button>
            )}
          </div>
        </details>
      </div>
    </Card>
  );
}

function AddCamera({ empty }: { empty: boolean }) {
  return (
    <section>
      <SectionTitle title={empty ? "Add your first camera" : "Add a camera"} />
      <Card className="p-5 sm:p-6">
        <JoinCode />
        <details className="group/cctv mt-5 border-t border-border pt-4 text-sm">
          <summary className="-my-2 flex min-h-10 list-none items-center gap-1 text-accent [&::-webkit-details-marker]:hidden">
            Use a security camera instead <ChevronRight className="size-4 transition-transform group-open/cctv:rotate-90" />
          </summary>
          <p className="mt-3 text-subtle">
            Any RTSP or MJPEG stream works. On the Recall computer, in <code className="font-mono text-xs">backend/</code>:
          </p>
          <pre className="mt-2 overflow-x-auto rounded-xl bg-fill p-3.5 font-mono text-[12px] leading-relaxed text-fg">
{`.venv/bin/python scripts/camera_feed.py \\
  --source "rtsp://user:pass@CAMERA-IP:554/stream1" \\
  --id cctv-hall --name "Hall CCTV" --location "Hallway"`}
          </pre>
        </details>
      </Card>
    </section>
  );
}
