"use client";

import { useState } from "react";
import { Box } from "lucide-react";
import { resolveImageUrl } from "@/services/api";
import { cn } from "@/lib/cn";
import type { Observation } from "@/types";

const ROOM = 1.5; // how much of the surroundings to keep around the item

/** A square picture of the item itself, cut out of the frame it was seen in. */
export function ObjectThumb({ observation, className }: { observation: Observation | null; className?: string }) {
  const [aspect, setAspect] = useState<number | null>(null); // the whole picture's width / height
  const [failed, setFailed] = useState(false);
  const url = resolveImageUrl(observation?.image_url);
  const box = observation?.bounding_box ?? { x: 0, y: 0, width: 1, height: 1 };

  let style: React.CSSProperties = { opacity: 0 };
  if (aspect) {
    // Picture width with the square as 1: the item fills 1 / ROOM of it, and the
    // picture always covers the square.
    const fit = 1 / (ROOM * Math.max(box.width, box.height / aspect));
    const w = Math.max(1, aspect, Math.min(fit, 8));
    const h = w / aspect;
    const place = (center: number, size: number) => Math.min(0, Math.max(1 - size, 0.5 - center * size)) * 100;
    style = {
      width: `${w * 100}%`,
      height: `${h * 100}%`,
      left: `${place(box.x + box.width / 2, w)}%`,
      top: `${place(box.y + box.height / 2, h)}%`,
    };
  }
  return (
    <span className={cn("relative block aspect-square overflow-hidden bg-fill", className)}>
      {url && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- dynamic API / signed URLs
        <img
          src={url}
          alt=""
          loading="lazy"
          onLoad={(e) => setAspect(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
          onError={() => setFailed(true)}
          className="absolute max-w-none transition-opacity duration-300"
          style={style}
        />
      ) : (
        <span className="flex size-full items-center justify-center text-subtle">
          <Box className="size-5" />
        </span>
      )}
    </span>
  );
}
