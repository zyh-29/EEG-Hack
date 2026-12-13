"use client";

import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import * as THREE from "three";
import { ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/cn";
import { AXES, type AxisId, type FreeMove } from "./free-move";

const COLOR = { X: "#f0465a", Y: "#6fa51f", Z: "#2f83e3" } as const;
const NAME: Record<AxisId, string> = { X: "Right", "-X": "Left", Y: "Back", "-Y": "Front", Z: "Top" };
const ARM = 30;

/** Free movement is on for as long as this is shown over the main view. */
export function FreeMoveOverlay({ get, compact = false }: { get: () => FreeMove | null; compact?: boolean }) {
  const getRef = useRef(get);
  const gizmo = useRef<SVGSVGElement>(null);
  const knob = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getRef.current = get;
  });

  useEffect(() => {
    const svg = gizmo.current;
    if (!svg) return;
    let free: FreeMove | null = null;
    const v = new THREE.Vector3();
    const parts = AXES.map((a) => ({ id: a.id, g: svg.querySelector<SVGGElement>(`[data-axis="${a.id}"]`)!, line: svg.querySelector<SVGLineElement>(`[data-line="${a.id}"]`), z: 0 }));
    let raf = 0;
    let shown = "";
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const now = getRef.current();
      if (now !== free) {
        // The scene may come after this, or be rebuilt.
        free?.disable();
        free = now;
        free?.enable();
        // Dev only: lets test scripts read where the viewer is.
        if (process.env.NODE_ENV !== "production") (window as unknown as { __free?: FreeMove | null }).__free = free;
      }
      if (!free) return;
      let key = "";
      for (const p of parts) {
        free.project(p.id, v);
        p.z = v.z;
        const x = (v.x * ARM).toFixed(1);
        const y = (v.y * ARM).toFixed(1);
        key += `${x},${y};`;
        p.g.setAttribute("transform", `translate(${x} ${y})`);
        p.line?.setAttribute("x2", x);
        p.line?.setAttribute("y2", y);
      }
      if (key === shown) return;
      shown = key;
      // Nearest on top.
      for (const p of [...parts].sort((a, b) => a.z - b.z)) svg.append(p.g);
    };
    draw();
    return () => {
      cancelAnimationFrame(raf);
      free?.disable();
    };
  }, []);

  const steer = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const r = e.currentTarget.getBoundingClientRect();
    const reach = r.width * 0.4;
    let x = (e.clientX - r.left - r.width / 2) / reach;
    let y = (e.clientY - r.top - r.height / 2) / reach;
    const l = Math.max(1, Math.hypot(x, y));
    x /= l;
    y /= l;
    if (knob.current) knob.current.style.transform = `translate(${x * reach * 0.7}px, ${y * reach * 0.7}px)`;
    getRef.current()?.steer(x, y);
  };
  const letGo = () => {
    if (knob.current) knob.current.style.transform = "";
    getRef.current()?.steer(0, 0);
  };

  return (
    <>
      <svg ref={gizmo} viewBox="-42 -42 84 84" className={cn("absolute right-2 z-10 size-21 select-none", compact ? "top-12" : "top-12 sm:top-2")} role="group" aria-label="View along an axis">
        {AXES.filter((a) => a.id.length === 1).map((a) => (
          <line key={a.id} data-line={a.id} stroke={COLOR[a.id as "X"]} strokeWidth={2.5} strokeLinecap="round" />
        ))}
        {AXES.map((a) => {
          const letter = a.id.slice(-1) as "X" | "Y" | "Z";
          const main = a.id.length === 1;
          const go = () => getRef.current()?.view(a.id);
          return (
            <g
              key={a.id}
              data-axis={a.id}
              role="button"
              tabIndex={0}
              aria-label={`${NAME[a.id]} view`}
              className="cursor-pointer"
              onClick={go}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  go();
                }
              }}
            >
              <title>{NAME[a.id]}</title>
              <circle r={main ? 10 : 8} fill={COLOR[letter]} fillOpacity={main ? 1 : 0.35} stroke={COLOR[letter]} strokeWidth={1.5} />
              {main && (
                <text textAnchor="middle" dominantBaseline="central" fontSize={12} fontWeight={700} fill="#fff">
                  {letter}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {/* Touch screens have no WASD. */}
      <div className="hidden pointer-coarse:block">
        <div
          role="application"
          aria-label="Move"
          className={cn("absolute left-3 z-10 flex touch-none items-center justify-center rounded-full bg-elevated/60 shadow-lg ring-1 ring-border backdrop-blur", compact ? "bottom-3 size-18" : "bottom-16 size-24")}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            steer(e);
          }}
          onPointerMove={steer}
          onLostPointerCapture={letGo}
        >
          <div ref={knob} className="pointer-events-none size-2/5 rounded-full bg-fg/70 shadow" />
        </div>
        <div className={cn("absolute right-3 z-10 flex flex-col gap-2", compact ? "bottom-3" : "bottom-16")}>
          <HoldButton label="Up" onHold={(on) => getRef.current()?.rise(on ? 1 : 0)}>
            <ChevronUp className="size-5" />
          </HoldButton>
          <HoldButton label="Down" onHold={(on) => getRef.current()?.rise(on ? -1 : 0)}>
            <ChevronDown className="size-5" />
          </HoldButton>
        </div>
      </div>
    </>
  );
}

function HoldButton({ label, onHold, children }: { label: string; onHold: (on: boolean) => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      className="flex size-11 touch-none items-center justify-center rounded-full bg-elevated/60 text-fg shadow-lg ring-1 ring-border backdrop-blur"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        onHold(true);
      }}
      onLostPointerCapture={() => onHold(false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}

/** Under the switch in the Options menu, where it's looked for and not in the way. */
export function FreeMoveKeys() {
  return (
    <p className="px-3 pb-2 text-xs leading-relaxed text-subtle pointer-coarse:hidden">
      WASD to fly, Q/E down and up, Shift faster. Drag to orbit, Shift-drag to pan. 1, 3, 7: front, right, top.
    </p>
  );
}
