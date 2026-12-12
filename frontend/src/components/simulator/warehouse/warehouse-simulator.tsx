"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  Box,
  Cctv,
  Map as MapIcon,
  Eye,
  Library,
  EyeOff,
  Minus,
  MousePointer2,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Trash2,
  Warehouse,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { WarehouseEngine, type Snapshot, type Tool } from "./engine";
import { ActivityPanel, InventoryPanel, LocatePanel, needsRestock, RestockPanel } from "./panels";
import { formatClock } from "./sim";

type Tab = "locate" | "restock" | "inventory" | "activity";
const SPEEDS = [1, 5, 20, 60];

export function WarehouseSimulator() {
  const [engine] = useState(() => new WarehouseEngine());
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot, () => null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const host3dRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>("locate");

  useEffect(() => engine.start(), [engine]);
  useEffect(() => {
    const c = canvasRef.current;
    return c ? engine.attach(c) : undefined;
  }, [engine]);
  useEffect(() => {
    const h = host3dRef.current;
    return h ? engine.attach3d(h) : undefined;
  }, [engine]);

  const drawing = snap?.mode === "draw";
  const show3d = !drawing && (snap?.view ?? "3d") === "3d";
  useEffect(() => {
    if (!drawing) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === "Delete" || e.key === "Backspace") engine.deleteSelection();
      if (e.key === "r" || e.key === "R") engine.rotateSelection(e.shiftKey ? -45 : 45);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawing, engine]);

  const restockCount = snap ? needsRestock(snap.items).length : 0;

  return (
    <div className="space-y-4">
      {/* Controls */}
      <Card className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
        <Segmented
          label="Mode"
          value={snap?.mode ?? "run"}
          onChange={(m) => engine.setMode(m)}
          options={[
            { value: "run", label: "Run", icon: <Play className="size-3.5" /> },
            { value: "draw", label: "Draw", icon: <Pencil className="size-3.5" /> },
          ]}
        />
        {!drawing && (
          <>
            <Button
              size="sm"
              variant={snap?.paused ? "primary" : "secondary"}
              icon={snap?.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
              onClick={() => engine.setPaused(!snap?.paused)}
              disabled={!snap}
            >
              {snap?.paused ? "Resume" : "Pause"}
            </Button>
            <Segmented
              label="Speed"
              value={String(snap?.speed ?? 5)}
              onChange={(v) => engine.setSpeed(Number(v))}
              options={SPEEDS.map((x) => ({ value: String(x), label: `${x}×` }))}
            />
          </>
        )}
        {!drawing && snap?.webgl !== false && (
          <Segmented
            label="View"
            value={snap?.view ?? "3d"}
            onChange={(v) => engine.setView(v)}
            options={[
              { value: "3d", label: "3D", icon: <Box className="size-3.5" /> },
              { value: "2d", label: "2D", icon: <MapIcon className="size-3.5" /> },
            ]}
          />
        )}
        <div className="ml-auto flex items-center gap-4 text-xs">
          <span className="text-subtle">
            Sim time <span className="font-mono text-sm font-semibold text-fg tabular-nums">{snap ? formatClock(snap.t) : "--:--:--"}</span>
          </span>
        </div>
      </Card>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-4">
          {drawing && snap && <DrawBar snap={snap} engine={engine} />}

          <Card className="overflow-hidden p-2 sm:p-3">
            <div className={cn("relative aspect-[4/3] max-h-[78vh] min-h-72 w-full overflow-hidden rounded-xl", !show3d && "hidden")}>
              <div ref={host3dRef} className="absolute inset-0" aria-label="3D model of the simulated warehouse" role="img" />
              {snap && (
                <div className="absolute top-2 left-2 flex gap-1">
                  <ViewButton onClick={() => engine.preset("overview")}>Overview</ViewButton>
                  <ViewButton onClick={() => engine.preset("iso")}>Isometric</ViewButton>
                </div>
              )}
              <p className="pointer-events-none absolute right-2 bottom-2 hidden rounded-full bg-surface/80 px-2 py-1 text-[11px] text-subtle sm:block">
                Drag to orbit · pinch or scroll to zoom · right-drag or two fingers to pan · tap a rack
              </p>
              {!snap && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Spinner className="size-5" />
                </div>
              )}
            </div>
            <div className={cn("relative", show3d && "hidden")}>
              <canvas
                ref={canvasRef}
                className={cn("block w-full", drawing ? "cursor-crosshair touch-none" : "cursor-pointer")}
                aria-label="Top-down map of the simulated warehouse"
                role="img"
              />
              {!snap && (
                <div className="absolute inset-0 flex min-h-64 items-center justify-center">
                  <Spinner className="size-5" />
                </div>
              )}
            </div>
            {snap && <Legend snap={snap} engine={engine} />}
          </Card>

          {snap && <Stats snap={snap} />}
        </div>

        <Card className="overflow-hidden lg:sticky lg:top-6">
          <div className="border-b border-border p-3">
            <Segmented
              label="Panel"
              value={tab}
              onChange={setTab}
              options={[
                { value: "locate", label: "Locate" },
                { value: "restock", label: restockCount ? `Restock ${restockCount}` : "Restock" },
                { value: "inventory", label: "Inventory" },
                { value: "activity", label: "Activity" },
              ]}
            />
          </div>
          {!snap ? (
            <div className="flex justify-center py-12">
              <Spinner className="size-5" />
            </div>
          ) : tab === "locate" ? (
            <LocatePanel snap={snap} engine={engine} />
          ) : tab === "restock" ? (
            <RestockPanel snap={snap} engine={engine} />
          ) : tab === "inventory" ? (
            <InventoryPanel
              snap={snap}
              onPick={(sku) => {
                engine.selectSku(sku);
                setTab("locate");
              }}
            />
          ) : (
            <ActivityPanel snap={snap} />
          )}
        </Card>
      </div>
    </div>
  );
}

function Stats({ snap }: { snap: Snapshot }) {
  const inbound = snap.trucks.filter((t) => t.status !== "leaving").length;
  const stats = [
    { label: "Camera coverage", value: `${Math.round(snap.coverage * 100)}%`, hint: `of shelf bays, ${snap.cameras} cameras` },
    { label: "Open orders", value: String(snap.openOrders), hint: "being picked" },
    { label: "Crew busy", value: `${snap.busy}/${snap.agents}`, hint: "pickers and forklifts" },
    { label: "Inbound trucks", value: String(inbound), hint: "on the way or unloading" },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {stats.map((s) => (
        <Card key={s.label} className="px-4 py-3">
          <p className="text-xs text-subtle">{s.label}</p>
          <p className="mt-0.5 text-[1.5rem] leading-tight font-semibold tracking-tight text-fg tabular-nums">{s.value}</p>
          <p className="text-[12px] text-subtle">{s.hint}</p>
        </Card>
      ))}
    </div>
  );
}

function Legend({ snap, engine }: { snap: Snapshot; engine: WarehouseEngine }) {
  const swatch = (cls: string, label: string) => (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("size-3 rounded-[3px]", cls)} />
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-1 pt-3 text-[12px] text-muted">
      {swatch("bg-success/40", "In stock")}
      {swatch("bg-warning/70", "Low")}
      {swatch("bg-danger/80", "Out")}
      <span className="inline-flex items-center gap-1.5">
        <span className="size-3 rounded-[3px] border border-subtle bg-[repeating-linear-gradient(135deg,var(--subtle)_0_1px,transparent_1px_4px)]" />
        No camera sees it
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="size-3 rounded-[3px] border-[1.5px] border-success" />
        Detected by a camera
      </span>
      <span className="ml-auto flex gap-1">
        <button
          type="button"
          onClick={() => engine.setShowCones(!snap.showCones)}
          className={cn("pressable inline-flex items-center gap-1 rounded-full px-2.5 py-1", snap.showCones ? "bg-accent/12 text-accent" : "bg-fill")}
          aria-pressed={snap.showCones}
        >
          <Cctv className="size-3.5" /> Camera views
        </button>
        <button
          type="button"
          onClick={() => engine.setShowHidden(!snap.showHidden)}
          className={cn("pressable inline-flex items-center gap-1 rounded-full px-2.5 py-1", snap.showHidden ? "bg-accent/12 text-accent" : "bg-fill")}
          aria-pressed={snap.showHidden}
          title="People and forklifts no camera can see are drawn faded"
        >
          {snap.showHidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />} Unseen crew
        </button>
      </span>
    </div>
  );
}

function DrawBar({ snap, engine }: { snap: Snapshot; engine: WarehouseEngine }) {
  const info = snap.selectionInfo;
  const hint =
    snap.tool === "rack" || snap.tool === "shelf"
      ? "Tap the floor where it should start."
      : snap.tool === "camera"
        ? "Tap where the camera hangs."
        : info?.kind === "camera"
          ? "Drag the camera to move it, or drag the round handle to turn it."
          : info?.kind === "rack"
            ? "Drag the rack to move it. It snaps to the 1 m grid."
            : "Tap a rack or camera to edit it. The sim is paused while you draw.";
  return (
    <Card className="space-y-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented<Tool>
          label="Tool"
          value={snap.tool}
          onChange={(t) => engine.setTool(t)}
          options={[
            { value: "select", label: "Select", icon: <MousePointer2 className="size-3.5" /> },
            { value: "rack", label: "Pallet rack", icon: <Warehouse className="size-3.5" /> },
            { value: "shelf", label: "Shelving", icon: <Library className="size-3.5" /> },
            { value: "camera", label: "Camera", icon: <Cctv className="size-3.5" /> },
          ]}
        />
        <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => engine.resetLayout()} className="ml-auto" disabled={!snap.customLayout}>
          Reset layout
        </Button>
      </div>

      {info && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl bg-fill/60 px-3 py-2 text-xs">
          {info.kind === "rack" ? (
            <>
              <span className="mr-1 font-semibold text-fg">
                {info.zoneName} {info.label}
              </span>
              <span className="text-subtle">{info.bays} bays</span>
              <IconButton label="Fewer bays" onClick={() => engine.resizeRack(-1)}>
                <Minus className="size-3.5" />
              </IconButton>
              <IconButton label="More bays" onClick={() => engine.resizeRack(1)}>
                <Plus className="size-3.5" />
              </IconButton>
              <IconButton label="Turn 90°" onClick={() => engine.rotateSelection()}>
                <RotateCw className="size-3.5" />
              </IconButton>
            </>
          ) : (
            <>
              <span className="mr-1 font-semibold text-fg">Camera {info.n}</span>
              <IconButton label="Turn left" onClick={() => engine.rotateSelection(-15)}>
                <RotateCcw className="size-3.5" />
              </IconButton>
              <IconButton label="Turn right" onClick={() => engine.rotateSelection(15)}>
                <RotateCw className="size-3.5" />
              </IconButton>
              <label className="flex items-center gap-1 text-subtle">
                Lens
                <select
                  value={info.fov}
                  onChange={(e) => engine.setCameraField("fov", Number(e.target.value))}
                  className="h-8 rounded-lg bg-fill px-2 text-fg"
                >
                  {[40, 60, 70, 90, 110].map((v) => (
                    <option key={v} value={v}>
                      {v}°
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1 text-subtle">
                Range
                <select
                  value={info.range}
                  onChange={(e) => engine.setCameraField("range", Number(e.target.value))}
                  className="h-8 rounded-lg bg-fill px-2 text-fg"
                >
                  {[6, 9, 12, 16, 20, 25].map((v) => (
                    <option key={v} value={v}>
                      {v} m
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <Button size="sm" variant="danger" icon={<Trash2 className="size-3.5" />} onClick={() => engine.deleteSelection()} className="ml-auto">
            Delete
          </Button>
        </div>
      )}
      <p className="text-xs text-subtle">
        {hint} Coverage now: <span className="font-semibold text-fg">{Math.round(snap.coverage * 100)}%</span> of bays.
      </p>
    </Card>
  );
}

function ViewButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="pressable rounded-full bg-surface/90 px-3 py-1.5 text-xs font-medium text-fg shadow-sm backdrop-blur">
      {children}
    </button>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="pressable flex size-8 items-center justify-center rounded-full bg-surface text-fg shadow-sm">
      {children}
    </button>
  );
}
