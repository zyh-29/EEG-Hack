"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  Box,
  Cctv,
  Map as MapIcon,
  Library,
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
  X,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { Spinner } from "@/components/ui/spinner";
import { AngleCountPicker, AngleGrid, type AngleCount, type AngleOption } from "../shared/angles";
import { FitBox, FullscreenButton, SimFrame } from "../shared/sim-frame";
import { FreeMoveKeys, FreeMoveOverlay } from "../shared/free-move-overlay";
import { ColourKey, OptionsMenu, OptionSwitch } from "../shared/options-menu";
import { useFullscreen } from "../shared/use-fullscreen";
import { WarehouseEngine, type ItemView, type Snapshot, type Tool } from "./engine";
import { ActivityPanel, InventoryPanel, LocatePanel, needsRestock, RestockPanel } from "./panels";
import { WORLD_H, WORLD_W } from "./render";
import { ANGLES } from "./scene3d";
import { formatClock } from "./sim";

type Tab = "locate" | "restock" | "inventory" | "activity";
const SPEEDS = [1, 5, 20, 60];
/** Extra views to start with: a person at work, the trucks, the whole floor. */
const FALLBACK_ANGLES = ["person", "receiving", "overview"];

export function WarehouseSimulator() {
  const [engine] = useState(() => new WarehouseEngine());
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot, () => null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const host3dRef = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>("locate");
  const { full, enter, exit } = useFullscreen();
  const [count, setCount] = useState<AngleCount>("1");
  const [free, setFree] = useState(false);
  const [angles, setAngles] = useState(FALLBACK_ANGLES);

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
  const angleOptions: AngleOption[] = [
    ...ANGLES,
    ...(snap?.cameraList ?? []).map((c) => ({ value: `cam:${c.id}`, label: `Camera ${c.n}`, group: "Cameras" })),
  ];
  // A camera deleted in Draw mode leaves its view on a standard angle.
  const shownAngles = angles.map((a, i) => (angleOptions.some((o) => o.value === a) ? a : FALLBACK_ANGLES[i]));
  const selected = snap?.selectedSku != null ? snap.items[snap.selectedSku] : null;

  const toolbar = (
    <Card className="flex flex-wrap items-center gap-2 p-1.5 max-md:flex-nowrap max-md:overflow-x-auto max-md:no-scrollbar [&_button]:min-h-9 [&>*]:shrink-0">
      {!full && <FullscreenButton onClick={enter} className="max-md:-order-2" />}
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
      <span className="text-xs whitespace-nowrap text-subtle">
        <span className="font-mono text-sm font-semibold text-fg tabular-nums">{snap ? formatClock(snap.t) : "--:--:--"}</span>
      </span>
      {show3d && snap?.webgl !== false && <AngleCountPicker value={count} onChange={setCount} />}
      {!drawing && snap && (
        <OptionsMenu>
          {show3d && <OptionSwitch label="Free move" on={free} onChange={setFree} />}
          {show3d && free && <FreeMoveKeys />}
          <OptionSwitch label="Camera views" on={snap.showCones} onChange={(on) => engine.setShowCones(on)} />
          <OptionSwitch label="People no camera sees" on={snap.showHidden} onChange={(on) => engine.setShowHidden(on)} />
          <ColourKey
            items={[
              { className: "bg-success/60", label: "In stock" },
              { className: "bg-warning/70", label: "Low" },
              { className: "bg-danger/80", label: "Out" },
            ]}
          />
        </OptionsMenu>
      )}
    </Card>
  );

  const stage = (
    <div className={cn(full ? "flex h-full flex-col gap-2" : "space-y-3")}>
      {drawing && snap && <DrawBar snap={snap} engine={engine} compact={full} />}
      <Card className={cn("overflow-hidden", full ? "relative min-h-0 flex-1 p-1" : "p-2 sm:p-3")}>
        <div
          className={cn(
            "relative w-full overflow-hidden rounded-xl",
            full ? "h-full" : "aspect-[4/3] max-h-[55svh] min-h-72 md:max-h-[78vh]",
            !full && count !== "1" && "aspect-auto h-[55svh] md:h-[70vh]",
            !show3d && "hidden",
          )}
        >
          <AngleGrid
            count={count}
            options={angleOptions}
            angles={shownAngles}
            onAngle={(i, v) => setAngles(shownAngles.map((a, j) => (j === i ? v : a)))}
            views={engine.extraViews}
          >
            <div ref={host3dRef} className="absolute inset-0" aria-label="3D model of the simulated warehouse" role="img" />
            {snap && (
              <div className="absolute top-2 left-2 flex flex-wrap gap-1">
                <ViewButton onClick={() => engine.preset("overview")}>Overview</ViewButton>
                <ViewButton onClick={() => engine.preset("iso")}>Isometric</ViewButton>
              </div>
            )}
            {show3d && free && <FreeMoveOverlay get={engine.freeMove} compact={count !== "1"} />}
          </AngleGrid>
          {!snap && (
            <div className="absolute inset-0 flex items-center justify-center">
              <Spinner className="size-5" />
            </div>
          )}
        </div>
        <FitBox full={full} ratio={WORLD_W / WORLD_H} className={cn(show3d && "hidden")}>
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
        </FitBox>
        {full && !drawing && selected && <PickedItem item={selected} onClear={() => engine.selectSku(null)} />}
      </Card>
    </div>
  );

  const panel = (
    <Card className={cn("overflow-hidden", !full && "lg:sticky lg:top-6")}>
      <div className="border-b border-border p-2 sm:p-3 [&_button]:min-h-9 [&_button]:px-2.5">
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
  );

  return (
    <SimFrame
      full={full}
      onExit={exit}
      title="Warehouse simulator"
      toolbar={toolbar}
      stage={stage}
      below={snap && <Stats snap={snap} />}
      panel={panel}
      panelLabel="Item finder"
    />
  );
}

/** What was tapped or found, while the side panel may be closed in full screen. */
function PickedItem({ item, onClear }: { item: ItemView; onClear: () => void }) {
  return (
    <div className="absolute bottom-3 left-3 z-20 flex max-w-[calc(100%-1.5rem)] items-center gap-3 rounded-2xl bg-elevated/95 py-1.5 pr-1.5 pl-4 shadow-lg ring-1 ring-border backdrop-blur">
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-fg">{item.name}</p>
        <p className="truncate text-xs text-subtle">
          <span className="font-mono text-accent">{item.bin ?? "No bin"}</span> · {item.qty} {item.unit}
          {item.status !== "ok" && <span className={item.status === "out" ? "text-danger" : "text-warning"}> · {item.status === "out" ? "out" : "low"}</span>}
        </p>
      </div>
      <button type="button" onClick={onClear} aria-label="Clear" className="pressable flex size-10 shrink-0 items-center justify-center rounded-full text-subtle hover:bg-fill">
        <X className="size-4" />
      </button>
    </div>
  );
}

function Stats({ snap }: { snap: Snapshot }) {
  const inbound = snap.trucks.filter((t) => t.status !== "leaving").length;
  const stats = [
    { label: "Camera coverage", value: `${Math.round(snap.coverage * 100)}%` },
    { label: "Open orders", value: String(snap.openOrders) },
    { label: "Crew busy", value: `${snap.busy}/${snap.agents}` },
    { label: "Inbound trucks", value: String(inbound) },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {stats.map((s) => (
        <Card key={s.label} className="px-4 py-3">
          <p className="text-xs text-subtle">{s.label}</p>
          <p className="mt-0.5 text-[1.5rem] leading-tight font-semibold tracking-tight text-fg tabular-nums">{s.value}</p>
        </Card>
      ))}
    </div>
  );
}

function DrawBar({ snap, engine, compact }: { snap: Snapshot; engine: WarehouseEngine; compact: boolean }) {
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
            : "";
  return (
    <Card
      className={cn(
        "[&_button]:min-h-9 [&_select]:h-9",
        // Full screen: one row that scrolls sideways, to leave the floor plan the height.
        compact ? "flex shrink-0 items-center gap-2 overflow-x-auto p-2 no-scrollbar *:shrink-0" : "space-y-3 px-3 py-3 sm:px-4",
      )}
    >
      <div className={cn("flex items-center gap-3", !compact && "flex-wrap")}>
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
        <div className={cn("flex items-center gap-2 rounded-xl bg-fill/60 px-3 text-xs", compact ? "py-1 whitespace-nowrap" : "flex-wrap py-2")}>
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
                  {withValue([40, 60, 70, 90, 110], info.fov).map((v) => (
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
                  {withValue([6, 9, 12, 16, 20, 25], info.range).map((v) => (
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
    <button type="button" onClick={onClick} className="pressable min-h-9 rounded-full bg-surface/90 px-3 text-xs font-medium text-fg shadow-sm backdrop-blur">
      {children}
    </button>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="pressable flex size-9 items-center justify-center rounded-full bg-surface text-fg shadow-sm">
      {children}
    </button>
  );
}

/** The usual choices plus the current one, so the menu never shows a wrong value. */
function withValue(choices: number[], value: number): number[] {
  return choices.includes(value) ? choices : [...choices, value].sort((a, b) => a - b);
}
