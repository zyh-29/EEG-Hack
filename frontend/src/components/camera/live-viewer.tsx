"use client";

import { useEffect, useRef, useState } from "react";
import { EyeOff, MapPin, X } from "lucide-react";
import { api } from "@/services/api";
import { StatusDot } from "@/components/ui/status-dot";
import { Spinner } from "@/components/ui/spinner";
import type { CameraInfo } from "@/types";

const FRAME_GAP_MS = 250; // pause between fetches; the camera itself sends ~2 frames/s while watched
const RETRY_MS = 1500;

/**
 * Full-screen live view of one camera. Fetches the newest frame back-to-back
 * (people blurred by the backend; nothing is stored). While open, the backend
 * tells the camera to send frames faster.
 */
type ViewerCamera = Pick<CameraInfo, "device_id" | "name" | "location_name" | "online">;

export function LiveViewer({ camera, onClose }: { camera: ViewerCamera; onClose: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const [status, setStatus] = useState<"connecting" | "live" | "waiting" | "error">("connecting");
  const [frameAt, setFrameAt] = useState(0);
  const [now, setNow] = useState(0);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    const loop = async () => {
      while (alive) {
        let delay = FRAME_GAP_MS;
        try {
          const blob = await api.cameraLiveFrame(camera.device_id);
          if (!alive) return;
          if (blob) {
            const url = URL.createObjectURL(blob);
            if (urlRef.current) URL.revokeObjectURL(urlRef.current);
            urlRef.current = url;
            setSrc(url);
            setStatus("live");
            setFrameAt(Date.now());
          } else {
            setStatus("waiting");
            delay = RETRY_MS;
          }
        } catch {
          if (!alive) return;
          setStatus("error");
          delay = RETRY_MS;
        }
        await new Promise((r) => setTimeout(r, delay));
      }
    };
    void loop();
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      alive = false;
      clearInterval(clock);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, [camera.device_id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const stale = !camera.online || (now > 0 && frameAt > 0 && now - frameAt > 5000);
  const label =
    status === "connecting"
      ? "Connecting…"
      : status === "waiting"
        ? "Waiting for the camera to send a frame…"
        : status === "error"
          ? "Can't reach the backend; retrying…"
          : stale
            ? "Camera offline: showing the last frame"
            : "Live";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Live view: ${camera.name ?? camera.device_id}`}
      className="fixed inset-0 z-50 flex flex-col bg-black/95"
      onClick={onClose}
    >
      <div className="flex items-center gap-3 px-4 py-3 sm:px-6" onClick={(e) => e.stopPropagation()}>
        <StatusDot tone={status === "live" && !stale ? "danger" : "neutral"} pulse={status === "live" && !stale} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-white">{camera.name ?? camera.device_id}</p>
          <p className="flex flex-wrap items-center gap-x-3 text-[11px] text-subtle">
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
          className="rounded-md p-2 text-muted hover:bg-white/10 hover:text-white"
          aria-label="Close live view"
        >
          <X className="size-5" />
        </button>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center p-2 sm:p-6" onClick={(e) => e.stopPropagation()}>
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element -- live frame from an object URL
          <img
            src={src}
            alt={`Live view from ${camera.name ?? camera.device_id}`}
            className={`max-h-full max-w-full rounded-lg object-contain ${stale ? "opacity-60" : ""}`}
          />
        ) : (
          <div className="flex items-center gap-2 text-sm text-subtle">
            <Spinner className="size-4" /> {label}
          </div>
        )}
      </div>
    </div>
  );
}
