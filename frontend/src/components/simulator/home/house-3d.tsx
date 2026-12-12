"use client";

import { useEffect, useRef, useState } from "react";
import { readPalette } from "./draw";
import { HouseScene, type FloorView, type Preset } from "./scene3d";
import { darkQuery } from "@/lib/theme";

/**
 * Mounts the 3D dollhouse. The parent's animation loop drives it through
 * `sceneRef` (frame / focus), so 2D and 3D share one simulation and one loop.
 */
export function House3D({
  sceneRef,
  view,
  onPick,
}: {
  sceneRef: React.RefObject<HouseScene | null>;
  view: FloorView;
  onPick: (itemId: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const pick = useRef(onPick);
  const [cones, setCones] = useState(true);
  const [roof, setRoof] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    pick.current = onPick;
  }, [onPick]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let scene: HouseScene;
    try {
      scene = new HouseScene(el, readPalette(el), (id) => pick.current(id));
    } catch (err) {
      console.error(err);
      // No WebGL (old phone, blocked GPU): the 2D plan still works.
      queueMicrotask(() => setFailed(true));
      return;
    }
    sceneRef.current = scene;
    // Dev only: lets screenshot scripts frame the camera.
    if (process.env.NODE_ENV !== "production") (window as unknown as { __house?: HouseScene }).__house = scene;
    const mq = darkQuery();
    const onTheme = () => scene.setTheme(readPalette(el));
    mq.addEventListener("change", onTheme);
    return () => {
      mq.removeEventListener("change", onTheme);
      if (sceneRef.current === scene) sceneRef.current = null;
      scene.dispose();
    };
  }, [sceneRef]);

  useEffect(() => {
    sceneRef.current?.setView(view);
  }, [view, sceneRef, failed]);

  useEffect(() => {
    sceneRef.current?.setCones(cones);
  }, [cones, sceneRef]);

  useEffect(() => {
    sceneRef.current?.setRoof(roof && view === "both");
  }, [roof, view, sceneRef]);

  const preset = (p: Preset) => sceneRef.current?.preset(p);

  if (failed) {
    return (
      <div className="flex aspect-[4/3] items-center justify-center rounded-xl bg-fill p-6 text-center text-sm text-muted">
        3D needs WebGL, which this browser doesn&apos;t offer. Switch to 2D above.
      </div>
    );
  }

  return (
    <div className="relative">
      <div ref={box} className="relative aspect-square max-h-[75vh] w-full overflow-hidden rounded-xl sm:aspect-[16/10]" />
      <div className="pointer-events-none absolute inset-x-2 top-2 flex flex-wrap items-start justify-between gap-2">
        <div className="pointer-events-auto flex gap-1 rounded-full bg-surface/85 p-0.5 shadow-sm backdrop-blur">
          {(
            [
              ["dollhouse", "Dollhouse"],
              ["top", "Top-down"],
            ] as const
          ).map(([p, label]) => (
            <button key={p} type="button" onClick={() => preset(p)} className="min-h-8 rounded-full px-3 text-xs font-medium text-fg hover:bg-fill">
              {label}
            </button>
          ))}
        </div>
        <div className="flex gap-1">
          {view === "both" && (
            <label className="pointer-events-auto flex min-h-8 items-center gap-2 rounded-full bg-surface/85 px-3 text-xs text-fg shadow-sm backdrop-blur">
              <input type="checkbox" checked={roof} onChange={(e) => setRoof(e.target.checked)} className="accent-[var(--accent)]" />
              Roof
            </label>
          )}
          <label className="pointer-events-auto flex min-h-8 items-center gap-2 rounded-full bg-surface/85 px-3 text-xs text-fg shadow-sm backdrop-blur">
            <input type="checkbox" checked={cones} onChange={(e) => setCones(e.target.checked)} className="accent-[var(--accent)]" />
            View cones
          </label>
        </div>
      </div>
      <p className="pointer-events-none absolute bottom-3 left-3 rounded-full bg-surface/80 px-2 py-0.5 text-[11px] text-subtle">
        <span className="sm:hidden">Drag to turn · pinch to zoom · tap a thing</span>
        <span className="hidden sm:inline">Drag to turn · scroll to zoom · right-drag to pan · click a thing to look it up</span>
      </p>
    </div>
  );
}
