"use client";

import { useState, type ReactNode, type RefObject } from "react";
import { CameraOff, Video } from "lucide-react";
import type { CameraStatus } from "@/hooks/use-camera";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";

export function CameraView({
  videoRef,
  status,
  error,
  onStart,
  overlay,
  badge,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  status: CameraStatus;
  error: string | null;
  onStart: () => void;
  overlay?: ReactNode;
  badge?: ReactNode;
}) {
  // Match the container to the camera's real aspect ratio so normalized
  // bounding boxes line up exactly with the video.
  const [aspect, setAspect] = useState(16 / 9);
  return (
    <div
      className={`relative overflow-hidden rounded-xl bg-fill ${status === "active" ? "" : "max-sm:aspect-auto! max-sm:h-56"}`}
      style={{ aspectRatio: aspect }}
    >
      {/* Always mounted so the stream can attach before it becomes visible. */}
      <video
        ref={videoRef}
        playsInline
        muted
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
        }}
        className={`size-full object-cover ${status === "active" ? "opacity-100" : "opacity-0"}`}
      />

      {status === "active" && overlay}

      {status === "active" && (
        <div className="absolute top-3 left-3 flex items-center gap-2">
          <span className="flex items-center gap-1.5 rounded-md bg-black/60 px-2 py-1 text-[12px] text-white backdrop-blur-sm">
            <StatusDot tone="danger" pulse />
            Live
          </span>
          {badge}
        </div>
      )}

      {status !== "active" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
          {status === "starting" ? (
            <>
              <Spinner />
              <p className="text-xs text-subtle">Waiting for camera permission</p>
            </>
          ) : (
            <>
              <div className="flex size-10 items-center justify-center rounded-2xl border border-border bg-elevated text-subtle">
                {status === "error" ? <CameraOff className="size-4" /> : <Video className="size-4" />}
              </div>
              <p className="max-w-sm text-xs leading-relaxed text-subtle">
                {error ?? "The camera is off. It only turns on when you start it, and nothing is uploaded until you capture a frame."}
              </p>
              <Button size="sm" variant="primary" onClick={onStart}>
                {status === "error" ? "Try again" : "Start camera"}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
