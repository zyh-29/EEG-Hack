"use client";

import { FlaskConical } from "lucide-react";
import { useHealth } from "@/hooks/use-health";

/** Thin notice whenever AI services are mocked, so no one mistakes stored labels for AI output. */
export function ModeBanner() {
  const { health } = useHealth();
  if (!health || health.vision_mode !== "mock") return null;
  return (
    <div className="flex items-center justify-center gap-2 border-b border-border bg-warning/[0.04] px-4 py-1.5 text-[11px] text-warning/80">
      <FlaskConical className="size-3" />
      Mock vision mode: images are stored but not analyzed. Set VISION_MODE=yolo_world to detect objects.
    </div>
  );
}
