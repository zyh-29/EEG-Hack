"use client";

import { cameraName } from "@/lib/place";
import { useEffect, useRef, useState } from "react";
import { EyeOff, MapPin, X } from "lucide-react";
import { api } from "@/services/api";
import { StatusDot } from "@/components/ui/status-dot";
import { Spinner } from "@/components/ui/spinner";
import type { CameraInfo } from "@/types";

const RETRY_MS = 1500;
const RECONNECT_MS = 9 * 60 * 1000; // the backend ends a stream after 10 min

/**
 * Full-screen live view of one camera, played as an MJPEG stream: the backend
 * pushes each frame the moment the camera sends it (no polling). While open,
 * the camera sends extra small frames (~10/s) just for this view. Nothing is
 * stored.
 */
type ViewerCamera = Pick<CameraInfo, "device_id" | "name" | "location_name" | "online">;

export function LiveViewer({ camera, onClose }: { camera: ViewerCamera; onClose: () => void }) {
  const [status, setStatus] = useState<"connecting" | "live" | "waiting">("connecting");
  const [attempt, setAttempt] = useState(0);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const base = api.cameraStreamUrl(camera.device_id);
  const src = `${base}${base.includes("?") ? "&" : "?"}n=${attempt}`;

  // Reconnect before the backend closes the stream.
  useEffect(() => {
    const t = setTimeout(() => setAttempt((a) => a + 1), RECONNECT_MS);
    return () => clearTimeout(t);
  }, [attempt]);
  useEffect(() => () => {
    if (retry.current) clearTimeout(retry.current);
  }, []);

  const onError = () => {
    // 404 (camera not sending yet) or the connection dropped: try again shortly.
    setStatus("waiting");
    if (retry.current) clearTimeout(retry.current);
    retry.current = setTimeout(() => setAttempt((a) => a + 1), RETRY_MS);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const stale = !camera.online;
  const label =
    status === "connecting"
      ? "Connecting…"
      : status === "waiting"
        ? "Waiting for the camera to send a frame…"
        : stale
            ? "Camera offline: showing the last frame"
            : "Live";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Live view: ${cameraName(camera)}`}
      className="always-dark fixed inset-0 z-50 flex flex-col bg-black/95 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
      onClick={onClose}
    >
      <div className="flex items-center gap-3 px-4 py-3 sm:px-6" onClick={(e) => e.stopPropagation()}>
        <StatusDot tone={status === "live" && !stale ? "danger" : "neutral"} pulse={status === "live" && !stale} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-white">{cameraName(camera)}</p>
          <p className="flex flex-wrap items-center gap-x-3 text-[12px] text-subtle">
            <span>{label}</span>
            {camera.location_name && (
              <span className="flex items-center gap-1">
                <MapPin className="size-3" /> {camera.location_name}
              </span>
            )}
            <span className="flex items-center gap-1">
              <EyeOff className="size-3" /> not recorded
            </span>
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="-mr-2 rounded-full p-3 text-muted hover:bg-white/10 hover:text-white"
          aria-label="Close live view"
        >
          <X className="size-5" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center p-2 sm:p-6" onClick={(e) => e.stopPropagation()}>
        {/* eslint-disable-next-line @next/next/no-img-element -- MJPEG stream */}
        <img
          key={attempt}
          src={src}
          alt={`Live view from ${cameraName(camera)}`}
          onLoad={() => setStatus("live")}
          onError={onError}
          className={`max-h-full max-w-full rounded-lg object-contain ${stale ? "opacity-60" : ""} ${status === "live" ? "" : "hidden"}`}
        />
        {status !== "live" && (
          <div className="flex items-center gap-2 text-sm text-subtle">
            <Spinner className="size-4" /> {label}
          </div>
        )}
      </div>
    </div>
  );
}
