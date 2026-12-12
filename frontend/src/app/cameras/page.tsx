"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Cctv, Clock, MapPin, Play, RefreshCw, Smartphone, Trash2, Users } from "lucide-react";
import { api } from "@/services/api";
import { formatRelative } from "@/lib/format";
import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/ui/state";
import { StatusDot } from "@/components/ui/status-dot";
import { PhaseBadge } from "@/components/camera/watch-status";
import { LiveOverlay } from "@/components/camera/live-overlay";
import { LiveViewer } from "@/components/camera/live-viewer";
import type { CameraInfo } from "@/types";

const POLL_MS = 3000;

export default function CamerasPage() {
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
        description="Every phone or CCTV feed watching for Recall. They all save into the same Memories and Search."
        actions={
          <Link href="/station">
            <Button variant="primary" size="sm" icon={<Smartphone className="size-3.5" />}>
              Use this device as a camera
            </Button>
          </Link>
        }
      />

      {error && <ErrorState message={error} />}
      {!cameras && !error && <LoadingState label="Loading cameras" />}

      {cameras && (
        <div className="space-y-6">
          {cameras.length > 0 && (
            <p className="text-xs text-subtle">
              {online} of {cameras.length} online · updates every {POLL_MS / 1000}s
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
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
  const [loaded, setLoaded] = useState(false);
  return (
    <div className="absolute inset-0">
      {/* eslint-disable-next-line @next/next/no-img-element -- versioned analyzed JPEG */}
      <img
        src={api.cameraPreviewUrl(camera.device_id, camera.last_analysis ?? "0", camera.latest_analyzed?.received_at)}
        alt={`Analyzed preview from ${camera.name ?? camera.device_id}`}
        className="size-full object-contain"
        onLoad={() => setLoaded(true)}
      />
      {loaded && <LiveOverlay observations={camera.spatial_observations} />}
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
        style={c.latest_analyzed ? { aspectRatio: `${c.latest_analyzed.frame_width} / ${c.latest_analyzed.frame_height}` } : undefined}
        className="group relative block aspect-video w-full bg-bg text-left disabled:cursor-default"
        aria-label={`Watch ${c.name ?? c.device_id} live`}
      >
        {c.has_preview ? (
          <AnalyzedPreview key={c.latest_analyzed?.received_at} camera={c} />
        ) : (
          <div className="flex size-full items-center justify-center text-xs text-subtle">
            <Cctv className="mr-2 size-4" /> No analyzed view yet
          </div>
        )}
        <div className="absolute top-2 left-2 flex items-center gap-1.5">
          <span className="flex items-center gap-1.5 rounded-md bg-black/60 px-2 py-1 text-[11px] backdrop-blur-sm">
            <StatusDot tone={c.online ? "success" : "neutral"} pulse={c.online} />
            {c.online ? "Online" : "Offline"}
          </span>
          <span className="rounded bg-black/70 px-2 py-1 text-[11px]">Analyzed preview</span>
          {c.online && <PhaseBadge phase={c.phase} />}
        </div>
        {c.person_present && c.online && (
          <span className="absolute top-2 right-2 flex items-center gap-1 rounded-md bg-black/60 px-2 py-1 text-[11px] text-muted">
            <Users className="size-3" /> Person in view
          </span>
        )}
        {c.online && (
          <span className="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition group-hover:bg-black/40 group-hover:opacity-100 group-focus-visible:bg-black/40 group-focus-visible:opacity-100">
            <span className="flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-xs font-medium text-black">
              <Play className="size-3.5 fill-current" /> Watch live
            </span>
          </span>
        )}
      </button>

      <div className="space-y-3 p-4">
        <div>
          <p className="truncate text-sm font-medium">{c.name ?? c.device_id}</p>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-subtle">
            {c.location_name && (
              <span className="flex items-center gap-1">
                <MapPin className="size-3" /> {c.location_name}
              </span>
            )}
            {c.last_seen && (
              <span className="flex items-center gap-1">
                <Clock className="size-3" /> seen {formatRelative(c.last_seen, now)}
              </span>
            )}
          </div>
        </div>

        <div className="space-y-1 text-xs text-muted">
          <p className="break-all font-mono">{c.device_id}</p>
          <p>{c.latest_received?.environment_id ?? "No environment"} · {c.latest_received?.camera_role ?? "Role unassigned"}</p>
          <p>{c.frames_received} frames received · {received ? new Date(received.received_at).toLocaleTimeString() : "Awaiting first frame"}</p>
          <p>Last analysis {c.last_analysis ? new Date(c.last_analysis).toLocaleTimeString() : "pending"}
            {c.latest_analyzed && ` · source #${c.latest_analyzed.frame_sequence ?? "unknown"}`}
            {c.analysis_stale && " · stale or unavailable"}
          </p>
          <p>{ready
              ? "Ready for calibration" : "Awaiting assigned role and fresh analysis"} · uncalibrated</p>
          {c.analysis_busy && <p>Processing a frame…</p>}
          {c.analysis_error && <p className="text-warning">{c.analysis_error}</p>}
        </div>

        <div className="flex min-h-5 flex-wrap gap-1">
          {c.scene.length ? (
            c.scene.map((o, i) => <Badge key={`${o.name}-${i}`}>{o.name}</Badge>)
          ) : (
            <span className="text-[11px] text-subtle">No tracked items in view</span>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-border pt-3 text-[11px] text-subtle">
          <span className="flex-1">
            {c.changes_stored} change{c.changes_stored === 1 ? "" : "s"} saved
            {c.last_change && ` · last ${formatRelative(c.last_change, now)}`}
          </span>
          <Button
            size="sm"
            variant="ghost"
            title="Forget the current scene; the next frame becomes a new baseline"
            disabled={busy}
            icon={<RefreshCw className="size-3.5" />}
            onClick={() => void act(() => api.resetWatch(c.device_id))}
          >
            Rebaseline
          </Button>
          {!c.online && (
            <Button
              size="sm"
              variant="ghost"
              title="Remove from this list (its memories are kept)"
              disabled={busy}
              icon={<Trash2 className="size-3.5" />}
              onClick={() => void act(() => api.forgetCamera(c.device_id))}
            >
              Remove
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

function AddCamera({ empty }: { empty: boolean }) {
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- window is client-only
    setOrigin(window.location.origin);
  }, []);
  const onLan = origin.startsWith("https://") && !origin.includes("localhost");

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="text-sm font-medium">{empty ? "No cameras yet. Add one:" : "Add another camera"}</h2>
        <p className="mt-1 text-xs text-muted">
          Use as many as you like. Each one watches its own spot, and everything they see is searchable together.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2 rounded-lg border border-border bg-bg p-4 text-xs">
          <p className="flex items-center gap-2 font-medium text-fg">
            <Smartphone className="size-3.5" /> A phone (recommended)
          </p>
          <ol className="list-decimal space-y-1 pl-4 text-muted">
            <li>
              On the Recall computer, run <code className="font-mono text-fg">npm run dev:phone</code> in{" "}
              <code className="font-mono">frontend/</code>.
            </li>
            <li>
              On the phone (same Wi-Fi), open{" "}
              <code className="font-mono break-all text-fg">
                {onLan ? `${origin}/station` : "https://<computer-ip>:3000/station"}
              </code>{" "}
              using a certificate trusted by this phone.
            </li>
            <li>Name it, tap Start, prop it up and plug it in.</li>
          </ol>
        </div>
        <div className="space-y-2 rounded-lg border border-border bg-bg p-4 text-xs">
          <p className="flex items-center gap-2 font-medium text-fg">
            <Cctv className="size-3.5" /> A CCTV / IP camera
          </p>
          <p className="text-muted">Any RTSP or MJPEG stream (also &ldquo;IP camera&rdquo; phone apps). In <code className="font-mono">backend/</code>:</p>
          <pre className="overflow-x-auto rounded-md bg-elevated p-2 font-mono text-[10.5px] leading-relaxed text-fg">
{`.venv/bin/python scripts/camera_feed.py \\
  --source "rtsp://user:pass@CAMERA-IP:554/stream1" \\
  --id cctv-hall --name "Hall CCTV" --location "Hallway"`}
          </pre>
        </div>
      </div>
    </Card>
  );
}
