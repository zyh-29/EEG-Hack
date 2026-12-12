"use client";

import { useState } from "react";
import { ImageOff } from "lucide-react";
import { resolveImageUrl } from "@/services/api";
import { cn } from "@/lib/cn";
import type { BoundingBox } from "@/types";

export interface Annotation {
  id: string;
  label: string;
  box: BoundingBox;
  highlight?: boolean;
  demo?: boolean;
}

const LABEL_PX = 20;

/** Where each box's label goes: above the box normally; inside it when the box
 *  touches the top edge (it would be clipped) or when another label already
 *  sits at nearly the same spot (stacked downwards so none overlap). */
function labelOffsets(annotations: Annotation[]): Map<string, number> {
  const placed: { x: number; y: number }[] = [];
  const out = new Map<string, number>();
  for (const a of [...annotations].sort((p, q) => p.box.y - q.box.y || p.box.x - q.box.x)) {
    const clash = placed.filter((p) => Math.abs(p.x - a.box.x) < 0.12 && Math.abs(p.y - a.box.y) < 0.05).length;
    const nearTop = a.box.y < 0.06;
    // negative = above the box (outside); >= 0 = px down from the box's top, inside
    out.set(a.id, !nearTop && clash === 0 ? -LABEL_PX - 2 : (clash - (nearTop ? 0 : 1)) * LABEL_PX + 2);
    placed.push({ x: a.box.x, y: a.box.y });
  }
  return out;
}

/**
 * Image with normalized (0-1) bounding boxes drawn on top. Boxes are positioned
 * in percentages, so they stay aligned at any rendered size.
 */
export function AnnotatedImage({
  src,
  alt,
  annotations = [],
  aspect,
  className,
}: {
  src: string | null;
  alt: string;
  annotations?: Annotation[];
  aspect?: number; // width / height
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const url = resolveImageUrl(src);
  const offsets = labelOffsets(annotations);
  // Highlighted box last, so it draws on top.
  const ordered = [...annotations].sort((a, b) => Number(!!a.highlight) - Number(!!b.highlight));

  return (
    <div
      className={cn("relative overflow-hidden rounded-lg border border-border bg-bg", className)}
      style={aspect ? { aspectRatio: aspect } : undefined}
    >
      {url && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- dynamic API / signed URLs
        <img src={url} alt={alt} onError={() => setFailed(true)} className="block size-full object-contain" />
      ) : (
        <div className="flex aspect-video size-full items-center justify-center text-subtle">
          <ImageOff className="size-5" />
        </div>
      )}
      {!failed &&
        ordered.map((a) => (
          <div
            key={a.id}
            className={cn(
              "pointer-events-none absolute rounded-[3px] border-2 transition-opacity",
              a.highlight ? "border-accent shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" : "border-white/70",
              a.demo && "border-dashed",
            )}
            style={{
              left: `${a.box.x * 100}%`,
              top: `${a.box.y * 100}%`,
              width: `${a.box.width * 100}%`,
              height: `${a.box.height * 100}%`,
            }}
          >
            <span
              className={cn(
                "absolute left-[-2px] rounded-sm px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap",
                a.highlight ? "bg-accent text-bg" : "bg-white/85 text-bg",
              )}
              style={{ top: offsets.get(a.id) }}
            >
              {a.label}
              {a.demo && " (demo)"}
            </span>
          </div>
        ))}
    </div>
  );
}
