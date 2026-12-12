"use client";

import { resolveImageUrl } from "@/services/api";
import { formatDateTime } from "@/lib/format";
import { frameChanges } from "@/lib/frame-changes";
import { Badge } from "@/components/ui/badge";
import type { Frame } from "@/types";

/** "laptop moved, mug appeared" -> "Laptop moved · mug appeared" */
function headline(frame: Frame): string {
  const { changes } = frameChanges(frame);
  const labels = [...new Set(frame.observations.map((o) => o.object_name).filter(Boolean))];
  const text = changes.length ? changes.map((c) => `${c.object_name} ${c.kind}`).join(" · ") : labels.join(", ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Nothing recognized";
}

export function MemoryCard({ frame, onOpen }: { frame: Frame; onOpen: (frame: Frame) => void }) {
  const url = resolveImageUrl(frame.image_url);
  const title = headline(frame);
  return (
    <button
      type="button"
      onClick={() => onOpen(frame)}
      className="pressable animate-fade-in block w-full overflow-hidden rounded-2xl bg-surface text-left shadow-card"
    >
      <span className="relative block aspect-[4/3] overflow-hidden bg-fill">
        {url && (
          // eslint-disable-next-line @next/next/no-img-element -- dynamic API / signed URLs
          <img src={url} alt="" loading="lazy" className="size-full object-cover" />
        )}
        {frame.observations.some((o) => o.source === "mock_demo") && (
          <Badge tone="warning" className="absolute top-2.5 left-2.5 bg-surface/90!">
            Demo
          </Badge>
        )}
      </span>
      <span className="block px-3.5 py-3">
        <span className="block truncate text-sm font-semibold text-fg">{title}</span>
        <span className="block truncate text-xs text-subtle">
          {formatDateTime(frame.captured_at)}
          {frame.location_name && ` · ${frame.location_name}`}
        </span>
      </span>
    </button>
  );
}
