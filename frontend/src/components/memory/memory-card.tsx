"use client";

import { MapPin } from "lucide-react";
import { resolveImageUrl } from "@/services/api";
import { formatDateTime } from "@/lib/format";
import { frameChanges } from "@/lib/frame-changes";
import { Badge } from "@/components/ui/badge";
import type { Frame } from "@/types";

export function MemoryCard({ frame, onOpen }: { frame: Frame; onOpen: (frame: Frame) => void }) {
  const url = resolveImageUrl(frame.image_url);
  const labels = [...new Set(frame.observations.map((o) => o.object_name).filter(Boolean))] as string[];
  const hasDemo = frame.observations.some((o) => o.source === "mock_demo");
  const { trigger, changes } = frameChanges(frame);
  const summary = changes
    .slice(0, 3)
    .map((c) => `${c.object_name} ${c.kind}`)
    .join(" \u00b7 ");

  return (
    <button
      onClick={() => onOpen(frame)}
      className="group animate-fade-in overflow-hidden rounded-xl border border-border bg-surface text-left transition-colors hover:border-border-strong"
    >
      <div className="relative aspect-[4/3] overflow-hidden bg-bg">
        {url && (
          // eslint-disable-next-line @next/next/no-img-element -- dynamic API / signed URLs
          <img
            src={url}
            alt={labels.join(", ") || "Captured frame"}
            loading="lazy"
            className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
          />
        )}
        {hasDemo && (
          <Badge tone="warning" className="absolute top-2 left-2">
            Demo
          </Badge>
        )}
        {trigger && (
          <Badge tone={trigger === "baseline" ? "neutral" : "accent"} className="absolute top-2 right-2">
            {trigger === "baseline" ? "Baseline" : "Change"}
          </Badge>
        )}
      </div>
      <div className="space-y-2 p-3">
        <div className="flex items-center justify-between gap-2 text-[11px] text-subtle">
          <span className="font-mono">{formatDateTime(frame.captured_at)}</span>
          {frame.location_name && (
            <span className="flex min-w-0 items-center gap-1">
              <MapPin className="size-3 shrink-0" />
              <span className="truncate">{frame.location_name}</span>
            </span>
          )}
        </div>
        {summary && <p className="truncate text-xs text-muted">{summary}</p>}
        <div className="flex min-h-5 flex-wrap gap-1">
          {labels.length ? (
            labels.slice(0, 4).map((l) => <Badge key={l}>{l}</Badge>)
          ) : (
            <span className="text-[11px] text-subtle">No objects detected</span>
          )}
          {labels.length > 4 && <Badge>+{labels.length - 4}</Badge>}
        </div>
      </div>
    </button>
  );
}
