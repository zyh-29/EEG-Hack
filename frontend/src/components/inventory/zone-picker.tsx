"use client";

import { useRef, useState, type PointerEvent } from "react";
import { RefreshCw } from "lucide-react";
import { api } from "@/services/api";
import { Button } from "@/components/ui/button";
import type { Zone } from "@/types";

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Draw a box around one product's place on the camera's current view. */
export function ZonePicker({
  deviceId,
  zone,
  others,
  onChange,
}: {
  deviceId: string;
  zone: Zone | null;
  /** Areas already used on this camera. */
  others: { id: string; product: string; zone: Zone }[];
  onChange: (zone: Zone | null) => void;
}) {
  const [shot, setShot] = useState(() => Date.now());
  const [failed, setFailed] = useState(false);
  const start = useRef<{ x: number; y: number } | null>(null);

  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };

  return (
    <div className="space-y-2">
      <div
        className="relative cursor-crosshair touch-none overflow-hidden rounded-xl bg-fill select-none short:mx-auto short:w-fit"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = at(e);
          onChange(null);
        }}
        onPointerMove={(e) => {
          const a = start.current;
          if (!a) return;
          const b = at(e);
          onChange({
            x: Math.min(a.x, b.x),
            y: Math.min(a.y, b.y),
            width: Math.abs(a.x - b.x),
            height: Math.abs(a.y - b.y),
          });
        }}
        onPointerUp={() => (start.current = null)}
        onPointerCancel={() => (start.current = null)}
      >
        {failed ? (
          <p className="px-4 py-16 text-center text-xs text-subtle">No picture from this camera right now.</p>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- live frame served by the API
          <img
            src={api.cameraLiveUrl(deviceId, shot)}
            alt="Current camera view"
            draggable={false}
            onError={() => setFailed(true)}
            className="block min-h-40 w-full short:max-h-[55dvh] short:w-auto"
          />
        )}
        {others.map((o) => (
          <Box key={o.id} zone={o.zone} label={o.product} className="border-white/40 border-dashed" />
        ))}
        {zone && <Box zone={zone} className="border-accent bg-accent/15" />}
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-subtle">Drag a box around one product&apos;s place on the shelf, from its left end to its right end.</p>
        <Button
          size="sm"
          variant="ghost"
          icon={<RefreshCw className="size-3.5" />}
          onClick={() => {
            setFailed(false);
            setShot(Date.now());
          }}
        >
          New picture
        </Button>
      </div>
    </div>
  );
}

function Box({ zone, label, className }: { zone: Zone; label?: string; className: string }) {
  return (
    <div
      className={`pointer-events-none absolute border-2 ${className}`}
      style={{ left: `${zone.x * 100}%`, top: `${zone.y * 100}%`, width: `${zone.width * 100}%`, height: `${zone.height * 100}%` }}
    >
      {label && <span className="absolute top-0 left-0 max-w-full truncate bg-black/70 px-1 text-[11px] text-white">{label}</span>}
    </div>
  );
}
