"use client";

import { useEffect, useRef, useState } from "react";
import { ImageOff, ZoomIn, ZoomOut } from "lucide-react";
import { resolveImageUrl } from "@/services/api";
import { cn } from "@/lib/cn";
import type { BoundingBox } from "@/types";

const SURROUNDINGS = 3.5; // the view is this many times the item, so you can tell where it is
const MAX_ZOOM = 3; // beyond this, camera pictures are only blur
const RING_PX = 36; // the ring around a tiny item is never smaller than this

interface Layout {
  width: number;
  height: number;
  left: number;
  top: number;
}

/** Size and position of the picture, as fractions of the view. */
function layout(view: number, picture: number, box: BoundingBox | null, zoomed: boolean): Layout {
  const contain = Math.min(1, picture / view);
  const tall = view / picture; // picture height (in views) when its width is 1 view
  let width = contain;
  if (zoomed && box) {
    const cover = Math.max(1, picture / view);
    const fit = (room: number) => Math.min(1 / (room * box.width), 1 / (room * box.height * tall));
    const wanted = fit(SURROUNDINGS);
    // Small item: zoom in. Big item: fill the view, unless that would cut the item off.
    width = wanted >= cover ? Math.min(wanted, cover * MAX_ZOOM) : Math.max(contain, Math.min(cover, fit(1.15)));
  }
  const height = width * tall;
  const place = (center: number, size: number) =>
    size <= 1 ? (1 - size) / 2 : Math.min(0, Math.max(1 - size, 0.5 - center * size));
  return {
    width,
    height,
    left: place(box ? box.x + box.width / 2 : 0.5, width),
    top: place(box ? box.y + box.height / 2 : 0.5, height),
  };
}

const percent = (v: number) => `${v * 100}%`;

/** The picture an item was seen in, opened on the item. Tap to see all of it. */
export function ItemPhoto({
  src,
  name,
  box,
  startWhole = false,
  className,
}: {
  src: string | null;
  name: string;
  box: BoundingBox | null;
  /** Open on the whole picture instead of the item. */
  startWhole?: boolean;
  className?: string;
}) {
  const host = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<number | null>(null); // width / height
  const [picture, setPicture] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoomed, setZoomed] = useState(!startWhole);
  const url = resolveImageUrl(src);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setView(width / height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  if (!url || failed)
    return (
      <div className={cn("flex items-center justify-center bg-fill text-subtle", className)}>
        <ImageOff className="size-6" aria-label="No picture" />
      </div>
    );

  const at = view && picture ? layout(view, picture, box, zoomed) : null;
  const close = view && picture && box ? layout(view, picture, box, true).width : 0;
  const canZoom = !!at && close > layout(view!, picture!, box, false).width * 1.05;
  return (
    <button
      ref={host}
      type="button"
      onClick={() => setZoomed((z) => !z)}
      disabled={!canZoom}
      aria-label={zoomed && canZoom ? `Show the whole picture of ${name}` : `Zoom in on ${name}`}
      className={cn("relative block w-full overflow-hidden bg-black text-left disabled:cursor-default", className)}
    >
      <span
        className="absolute block transition-all duration-300 ease-out motion-reduce:transition-none"
        style={
          at
            ? { width: percent(at.width), height: percent(at.height), left: percent(at.left), top: percent(at.top) }
            : { opacity: 0 }
        }
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- dynamic API / signed URLs */}
        <img
          src={url}
          alt={`Picture with your ${name}`}
          onLoad={(e) => setPicture(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
          onError={() => setFailed(true)}
          className="block size-full max-w-none"
        />
        {box && (
          <span
            aria-hidden
            className="pointer-events-none absolute -translate-1/2 rounded-lg border-[3px] border-white shadow-[0_0_0_2px_var(--color-accent-fill),0_2px_12px_rgb(0_0_0/0.5)]"
            style={{
              left: percent(box.x + box.width / 2),
              top: percent(box.y + box.height / 2),
              width: percent(box.width),
              height: percent(box.height),
              minWidth: RING_PX,
              minHeight: RING_PX,
            }}
          />
        )}
      </span>
      {canZoom && (
        <span className="absolute right-3 bottom-3 flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-md">
          {zoomed ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
          {zoomed ? "Whole picture" : "Zoom in"}
        </span>
      )}
    </button>
  );
}
