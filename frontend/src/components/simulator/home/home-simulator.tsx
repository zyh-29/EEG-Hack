"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, ShoppingBag, Shuffle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { SearchBar } from "@/components/search/search-bar";
import { cn } from "@/lib/cn";
import { FURNITURE_BY_ID, ROOM_BY_ID, type FloorId } from "./house";
import {
  ITEMS,
  ITEM_BY_ID,
  createSim,
  formatClock,
  hideItem,
  tick,
  type Knowledge,
  type SimState,
} from "./sim";
import { matchItems } from "./search";
import { drawFloor, readPalette, viewTransform, type Palette } from "./draw";
import { House3D } from "./house-3d";
import type { HouseScene } from "./scene3d";
import { darkQuery } from "@/lib/theme";
import { AngleCountPicker, AngleGrid, type AngleCount } from "../shared/angles";
import { FitBox, FullscreenButton, SimFrame } from "../shared/sim-frame";
import { FreeMoveKeys, FreeMoveOverlay } from "../shared/free-move-overlay";
import { OptionRow, OptionsMenu, OptionSwitch } from "../shared/options-menu";
import { useFullscreen } from "../shared/use-fullscreen";
import { angleOptions, DEFAULT_ANGLES, FALLBACK_ANGLES } from "./angles";
import { CONSUMABLES, Pantry, statusFor } from "./consumables";
import { RestockCart } from "@/components/restock/restock-cart";
import { returnMessage, useRestockReturn } from "@/components/restock/use-restock-return";
import { api } from "@/services/api";

type View = "1" | "2" | "both";
type Mode = "3d" | "2d";
type Speed = "1" | "4" | "16" | "60";

interface UiSnapshot {
  t: number;
  knowledge: Record<string, Knowledge | null>;
  hide: SimState["hide"];
}

function snapshot(sim: SimState): UiSnapshot {
  return {
    t: sim.t,
    knowledge: Object.fromEntries(Object.entries(sim.knowledge).map(([k, v]) => [k, v ? { ...v } : null])),
    hide: sim.hide ? { ...sim.hide } : null,
  };
}

const ASPECT = 58 / 32;
/** Finger-sized choices. */
const SEG = "shrink-0 [&_button]:min-h-9";

interface Result {
  query: string;
  itemId: string | null;
}

export function HomeSimulator() {
  const [sim] = useState(() => createSim(20261212));
  const [ui, setUi] = useState<UiSnapshot>(() => snapshot(sim));
  const [mode, setMode] = useState<Mode>("3d");
  const [view, setView] = useState<View>("both");
  const [speed, setSpeed] = useState<Speed>("1");
  const [paused, setPaused] = useState(false);
  const [showTruth, setShowTruth] = useState(true);
  const [cones, setCones] = useState(true);
  const [roof, setRoof] = useState(false);
  const [free, setFree] = useState(false);
  const { full, enter, exit } = useFullscreen();
  const [count, setCount] = useState<AngleCount>("1");
  const [angles, setAngles] = useState(DEFAULT_ANGLES);
  const [result, setResult] = useState<Result | null>(null);
  const [hideChoice, setHideChoice] = useState("keys");
  const [barKey, setBarKey] = useState(0);
  // Restock with Bilt: consumables the family uses up (levels 0-1), and the cart.
  const pantry = useRef<Pantry | null>(null);
  const [levels, setLevels] = useState<Record<string, number> | null>(null);
  const [restockOpen, setRestockOpen] = useState(false);
  const [checkoutReady, setCheckoutReady] = useState(false);
  const getPantry = useCallback(() => (pantry.current ??= Pantry.load(sim.t)), [sim]);
  const restockBack = useRestockReturn(
    "simulator",
    useCallback(
      (ids: string[]) => {
        getPantry().refill(ids, sim.t);
        setRestockOpen(true);
      },
      [getPantry, sim],
    ),
  );
  const restockNote = returnMessage(restockBack);

  useEffect(() => {
    let live = true;
    api
      .restock()
      .then((r) => live && setCheckoutReady(r.checkout_configured))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const canvases = useRef(new Map<string, HTMLCanvasElement>());
  const sceneRef = useRef<HouseScene | null>(null);
  const opts = useRef({ speed: 1, paused: false, showTruth: true, itemId: null as string | null });

  useEffect(() => {
    opts.current = { speed: Number(speed), paused, showTruth, itemId: result?.itemId ?? null };
  }, [speed, paused, showTruth, result]);

  // One loop: advance the house, draw every visible floor, refresh the UI a few times a second.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    let palette: Palette | null = null;
    const mq = darkQuery();
    const resetPalette = () => {
      palette = null;
    };
    mq.addEventListener("change", resetPalette);

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (document.hidden) return;
      const o = opts.current;
      if (!o.paused) tick(sim, dt * o.speed);

      const k = o.itemId ? sim.knowledge[o.itemId] : null;
      const highlight = k && o.itemId ? { itemId: o.itemId, floor: k.floor, x: k.x, y: k.y } : null;

      sceneRef.current?.frame(sim, { showTruth: o.showTruth, itemId: o.itemId, knowledge: k ?? null, now });

      for (const [key, canvas] of canvases.current) {
        palette ??= readPalette(canvas);
        const floor = Number(key.split(":")[0]) as FloorId;
        const ctx = fit(canvas);
        if (!ctx) continue;
        drawFloor(ctx, sim, {
          floor,
          width: canvas.clientWidth,
          height: canvas.clientHeight,
          dpr: window.devicePixelRatio || 1,
          palette,
          showTruth: o.showTruth,
          highlight,
          now,
        });
      }

      if (now - lastUi > 250) {
        lastUi = now;
        setUi(snapshot(sim));
        const p = getPantry();
        setLevels(p.levels(sim.t));
        if (Math.floor(now / 5000) !== Math.floor((now - 250) / 5000)) p.save(sim.t);
      }
    };
    raf = requestAnimationFrame(frame);
    const onVisible = () => {
      last = performance.now();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisible);
      mq.removeEventListener("change", resetPalette);
    };
  }, [sim, getPantry]);

  const registerCanvas = useCallback((key: string, el: HTMLCanvasElement | null) => {
    if (el) canvases.current.set(key, el);
    else canvases.current.delete(key);
  }, []);

  const showItem = useCallback(
    (itemId: string, query: string) => {
      setResult({ query, itemId });
      const k = sim.knowledge[itemId];
      if (!k) return;
      if (mode === "3d") {
        // Fly to the spot first, so the floor switch doesn't reframe the camera.
        sceneRef.current?.focus(k);
        setView(String(k.floor) as View);
      } else setView((v) => (v === "both" ? v : (String(k.floor) as View)));
    },
    [sim, mode],
  );

  const getViews = useCallback(() => sceneRef.current?.views ?? null, []);
  const pickFromView = useCallback((id: string) => showItem(id, ITEM_BY_ID[id].name), [showItem]);

  const search = (query: string) => {
    const matches = matchItems(query);
    if (!matches.length) {
      setResult({ query, itemId: null });
      return;
    }
    showItem(matches[0].item.id, query);
  };

  const hide = () => {
    hideItem(sim, hideChoice);
    setResult(null);
    setUi(snapshot(sim));
    setPaused(false);
  };

  const onCanvasClick = (floor: FloorId, e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const { toPlan } = viewTransform({ width: rect.width, height: rect.height });
    const p = toPlan(e.clientX - rect.left, e.clientY - rect.top);
    let best: { id: string; d: number } | null = null;
    for (const item of sim.items) {
      if (item.floor !== floor) continue;
      const d = Math.hypot(item.x - p.x, item.y - p.y);
      if (d < 1.6 && (!best || d < best.d)) best = { id: item.def.id, d };
    }
    if (best) showItem(best.id, ITEM_BY_ID[best.id].name);
  };

  const floors: FloorId[] = view === "both" ? [1, 2] : [Number(view) as FloorId];
  const options = angleOptions(view);
  const shownAngles = angles.map((a, i) => (options.some((o) => o.value === a) ? a : FALLBACK_ANGLES[i]));
  const hideState = ui.hide;
  const hideItemName = hideState ? ITEM_BY_ID[hideState.itemId].name.toLowerCase() : "";

  const moving = !!hideState && !hideState.done;
  const ask = `Where ${/s$/.test(hideItemName) ? "are" : "is"} my ${hideItemName}?`;

  const lowCount = levels ? CONSUMABLES.filter((c) => statusFor(levels[c.id]) !== "ok").length : 0;
  const restockPanel = restockOpen && levels && (
    <Card className="shrink-0 p-4">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-fg">Restock with Bilt</h2>
          <p className="text-xs text-subtle">The family uses things up as you watch (an hour of house time is a day of use). 25% or less goes in the cart.</p>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => getPantry().reset(sim.t)}>
            Reset levels
          </Button>
          <button type="button" onClick={() => setRestockOpen(false)} aria-label="Close Restock" className="pressable flex size-9 items-center justify-center text-subtle">
            <X className="size-4" />
          </button>
        </div>
      </div>
      <RestockCart
        compact
        source="simulator"
        checkoutConfigured={checkoutReady}
        rows={CONSUMABLES.map((c) => {
          const level = levels[c.id];
          const status = statusFor(level);
          return { id: c.id, name: c.name, unit: c.unit, price_cents: c.price_cents, status, level, days_left: null, in_cart: status !== "ok" };
        })}
      />
    </Card>
  );

  const toolbar = (
    <Card className="flex flex-wrap items-center gap-2 p-1.5 max-md:flex-nowrap max-md:overflow-x-auto max-md:no-scrollbar [&>*]:shrink-0">
      <Button
        size="sm"
        variant="secondary"
        aria-label={paused ? "Play" : "Pause"}
        onClick={() => setPaused((p) => !p)}
        icon={paused ? <Play className="size-4" /> : <Pause className="size-4" />}
        className="px-3 max-md:-order-2"
      />
      {!full && <FullscreenButton onClick={enter} className="max-md:-order-2" />}
      <Segmented<Mode>
        label="View"
        value={mode}
        onChange={setMode}
        options={[
          { value: "3d", label: "3D" },
          { value: "2d", label: "2D" },
        ]}
        className={SEG}
      />
      {mode === "3d" && <AngleCountPicker value={count} onChange={setCount} />}
      <Segmented<View>
        label="Floor"
        value={view}
        onChange={setView}
        options={[
          { value: "both", label: "House" },
          { value: "1", label: "Floor 1" },
          { value: "2", label: "Floor 2" },
        ]}
        className={SEG}
      />
      <Button
        size="sm"
        variant={restockOpen ? "primary" : "secondary"}
        icon={<ShoppingBag className="size-4" />}
        onClick={() => setRestockOpen((v) => !v)}
        aria-pressed={restockOpen}
      >
        Restock{lowCount > 0 ? ` (${lowCount})` : ""}
      </Button>
      <OptionsMenu>
        <OptionRow label="Speed">
          <Segmented<Speed>
            label="Speed"
            value={speed}
            onChange={setSpeed}
            options={[
              { value: "1", label: "1×" },
              { value: "4", label: "4×" },
              { value: "16", label: "16×" },
              { value: "60", label: "60×" },
            ]}
          />
        </OptionRow>
        {mode === "3d" && <OptionSwitch label="Free move" on={free} onChange={setFree} />}
        {mode === "3d" && free && <FreeMoveKeys />}
        <OptionSwitch label="Real locations" on={showTruth} onChange={setShowTruth} />
        <OptionSwitch label="Camera views" on={cones} onChange={setCones} />
        <OptionSwitch label="Roof" on={roof} onChange={setRoof} />
        <OptionRow label="Hide">
          <select
            value={hideChoice}
            onChange={(e) => setHideChoice(e.target.value)}
            aria-label="Thing to hide"
            className="h-9 min-w-0 flex-1 rounded-full bg-fill px-3 text-xs text-fg"
          >
            {ITEMS.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
          <Button size="sm" variant="primary" icon={<Shuffle className="size-4" />} onClick={hide} loading={moving}>
            Hide
          </Button>
        </OptionRow>
      </OptionsMenu>
    </Card>
  );

  const stage = (
    <div className={cn(full ? "flex h-full flex-col gap-2" : "space-y-3")}>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div className="min-w-48 flex-1">
          <SearchBar key={barKey} onSearch={search} />
        </div>
        {hideState?.done && !result && (
          <Button
            variant="primary"
            onClick={() => {
              setBarKey((k) => k + 1);
              search(ask);
            }}
          >
            {ask}
          </Button>
        )}
      </div>

      <div className={cn("relative", full && "min-h-0 flex-1")}>
        {mode === "3d" ? (
          <Card
            className={cn(
              "overflow-hidden",
              full ? "h-full" : cn("p-1.5 md:h-[min(70vh,46rem)]", count === "1" ? "h-[min(55svh,26rem)]" : "h-[min(58svh,30rem)]"),
            )}
          >
            <AngleGrid
              count={count}
              options={options}
              angles={shownAngles}
              onAngle={(i, v) => setAngles(shownAngles.map((a, j) => (j === i ? v : a)))}
              views={getViews}
            >
              <House3D sceneRef={sceneRef} view={view} onPick={pickFromView} cones={cones} roof={roof} compact={count !== "1"} />
              {free && <FreeMoveOverlay get={() => sceneRef.current?.free ?? null} compact={count !== "1"} />}
            </AngleGrid>
          </Card>
        ) : (
          <div
            className={cn(
              "grid gap-2",
              full && "h-full",
              view === "both" && (full ? "grid-rows-2 landscape:grid-cols-2 landscape:grid-rows-1" : "xl:grid-cols-2"),
            )}
          >
            {floors.map((floor) => (
              <Card key={`${view}-${floor}`} className={cn("relative min-h-0 overflow-hidden p-2", full && "p-1")}>
                {view === "both" && (
                  <div className={cn("text-xs font-medium text-muted", full ? "absolute top-1.5 left-3 z-10" : "px-2 pt-1 pb-2")}>Floor {floor}</div>
                )}
                <FitBox full={full} ratio={ASPECT}>
                  <canvas
                    ref={(el) => registerCanvas(`${floor}:${view}`, el)}
                    onClick={(e) => onCanvasClick(floor, e)}
                    className="block w-full cursor-pointer rounded-xl"
                    style={{ aspectRatio: ASPECT }}
                    aria-label={`Floor ${floor} plan`}
                  />
                </FitBox>
              </Card>
            ))}
          </div>
        )}
        {result && <Answer result={result} ui={ui} onClose={() => setResult(null)} />}
      </div>
      {restockNote && (
        <div
          role="status"
          className={cn(
            "shrink-0 rounded-2xl px-4 py-2.5 text-sm",
            restockNote.tone === "success" ? "bg-success/12 text-success" : restockNote.tone === "danger" ? "bg-danger/12 text-danger" : "bg-accent/10 text-fg",
          )}
        >
          {restockNote.text}
        </div>
      )}
      {restockPanel}
    </div>
  );

  return (
    <SimFrame full={full} onExit={exit} title="Home simulator" toolbar={toolbar} stage={stage} />
  );
}

/** One line over the house; the pin in the model shows the rest. */
function Answer({ result, ui, onClose }: { result: Result; ui: UiSnapshot; onClose: () => void }) {
  const item = result.itemId ? ITEM_BY_ID[result.itemId] : null;
  const k = item ? ui.knowledge[item.id] : null;
  return (
    <div
      role="status"
      className="absolute inset-x-2 bottom-2 z-20 mx-auto flex w-fit max-w-[calc(100%-1rem)] items-center gap-1 rounded-full bg-elevated/95 pl-4 text-sm font-medium text-fg shadow-lg ring-1 ring-border backdrop-blur animate-fade-in"
    >
      <p className="min-w-0 py-2">{item ? (k ? describe(k) : `No camera has seen your ${item.name.toLowerCase()} today`) : `No match for “${result.query}”`}</p>
      <button type="button" onClick={onClose} aria-label="Close answer" className="pressable flex size-10 shrink-0 items-center justify-center text-subtle">
        <X className="size-4" />
      </button>
    </div>
  );
}

function fit(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (!w || !h) return null;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return canvas.getContext("2d");
}

function describe(k: Knowledge): string {
  const where = ROOM_BY_ID[k.room]?.phrase ?? "the house";
  if (k.kind === "resting") {
    const spot = k.surface ? FURNITURE_BY_ID[k.surface].surface : null;
    return spot ? `${capitalize(spot)}, in ${where}` : capitalize(`in ${where}`);
  }
  return `Last seen in ${where} at ${formatClock(k.t)}`;
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
