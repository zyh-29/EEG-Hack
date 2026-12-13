"use client";

import { cameraName } from "@/lib/place";
import { useCallback, useState } from "react";
import { Cctv, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { LiveViewer } from "@/components/camera/live-viewer";
import type { SightingCamera } from "@/types";

/** Which camera saw the item, whether it still sees it, and a button to look live. */
export function CameraStatus({ camera }: { camera: SightingCamera }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const name = cameraName(camera);

  const status =
    camera.still_in_view === true
      ? { tone: "success" as const, text: "Still in view right now" }
      : camera.still_in_view === false
        ? { tone: "warning" as const, text: "No longer in view: it may have been moved" }
        : camera.online
          ? { tone: "neutral" as const, text: "Camera online; not re-checked since" }
          : { tone: "neutral" as const, text: "Camera offline" };

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-fill px-4 py-2.5">
      <Cctv className="size-4 shrink-0 text-subtle" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium text-fg">Seen by {name}</p>
        <p className="flex items-center gap-1.5 text-[12px] text-muted">
          <StatusDot tone={status.tone} pulse={camera.still_in_view === true} />
          {status.text}
        </p>
      </div>
      {camera.online && (
        <Button size="sm" icon={<Play className="size-3.5" />} onClick={() => setOpen(true)}>
          Watch live
        </Button>
      )}
      {open && <LiveViewer camera={camera} onClose={close} />}
    </div>
  );
}
