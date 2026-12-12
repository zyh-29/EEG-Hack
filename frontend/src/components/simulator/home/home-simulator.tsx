"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, EyeOff, Pause, Play, Shuffle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { SearchBar } from "@/components/search/search-bar";
import { cn } from "@/lib/cn";
import { CAMERAS, FURNITURE_BY_ID, ROOMS, ROOM_BY_ID, coverageNote, type FloorId } from "./house";
import {
  ITEMS,
  ITEM_BY_ID,
  PEOPLE,
  createSim,
  formatClock,
  hideItem,
  tick,
  type Knowledge,
  type MemoryEntry,
  type SimState,
} from "./sim";
import { matchItems } from "./search";
import { drawFloor, readPalette, viewTransform, type Palette } from "./draw";
import { House3D } from "./house-3d";
import type { HouseScene } from "./scene3d";
import { darkQuery } from "@/lib/theme";

type View = "1" | "2" | "both";
type Mode = "3d" | "2d";
type Speed = "1" | "10" | "60";

interface UiSnapshot {
  t: number;
  memory: MemoryEntry[];
  knowledge: Record<string, Knowledge | null>;
  hide: SimState["hide"];
  people: { id: string; name: string; color: string; room: string; floor: FloorId; visible: boolean }[];
}

function snapshot(sim: SimState): UiSnapshot {
  return {
    t: sim.t,
    memory: sim.memory.slice(-200),
    knowledge: Object.fromEntries(Object.entries(sim.knowledge).map(([k, v]) => [k, v ? { ...v } : null])),
    hide: sim.hide ? { ...sim.hide } : null,
    people: sim.people.map((p) => ({
      id: p.def.id,
      name: p.def.name,
      color: p.def.color,
      room: p.room,
      floor: p.floor,
      visible: p.visible,
    })),
  };
}

const cameraName = (id: string) => CAMERAS.find((c) => c.id === id)?.name ?? "Camera";
const personName = (id: string | null) => PEOPLE.find((p) => p.id === id)?.name ?? "someone";
const ASPECT = 58 / 32;

interface Result {
  query: string;
  itemId: string | null;
  alternatives: string[];
}

export function HomeSimulator() {
  const [sim] = useState(() => createSim(20261212));
  const [ui, setUi] = useState<UiSnapshot>(() => snapshot(sim));
  const [mode, setMode] = useState<Mode>("3d");
  const [view, setView] = useState<View>("both");
  const [speed, setSpeed] = useState<Speed>("10");
  const [paused, setPaused] = useState(false);
  const [showTruth, setShowTruth] = useState(true);
  const [result, setResult] = useState<Result | null>(null);
  const [hideChoice, setHideChoice] = useState("keys");
  const [barKey, setBarKey] = useState(0);

  const canvases = useRef(new Map<string, HTMLCanvasElement>());
  const snapRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<HouseScene | null>(null);
  const opts = useRef({ speed: 10, paused: false, showTruth: true, itemId: null as string | null });

  useEffect(() => {
    opts.current = { speed: Number(speed), paused, showTruth, itemId: result?.itemId ?? null };
  }, [speed, paused, showTruth, result]);

  // One loop: advance the house, draw every visible floor, refresh the UI a few times a second.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    let lastSnapKey = "";
    let palette: Palette | null = null;
    const mq = darkQuery();
    const resetPalette = () => {
      palette = null;
      lastSnapKey = "";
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

      // The memory card's "snapshot": the camera's view of that spot, frozen when it changes.
      const snap = snapRef.current;
      if (snap && k && highlight) {
        const key = `${o.itemId}:${k.t}:${snap.clientWidth}`;
        if (key !== lastSnapKey) {
          palette ??= readPalette(snap);
          const ctx = fit(snap);
          if (ctx) {
            drawFloor(ctx, sim, {
              floor: k.floor,
              width: snap.clientWidth,
              height: snap.clientHeight,
              dpr: window.devicePixelRatio || 1,
              palette,
              showTruth: false,
              highlight: null,
              crop: { x: k.x, y: k.y, half: 5 },
              now,
            });
            ctx.setTransform(window.devicePixelRatio || 1, 0, 0, window.devicePixelRatio || 1, 0, 0);
            ctx.beginPath();
            ctx.arc(snap.clientWidth / 2, snap.clientHeight / 2, 14, 0, Math.PI * 2);
            ctx.strokeStyle = palette.danger;
            ctx.lineWidth = 2;
            ctx.stroke();
            lastSnapKey = key;
          }
        }
      } else {
        lastSnapKey = "";
      }

      if (now - lastUi > 250) {
        lastUi = now;
        setUi(snapshot(sim));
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
  }, [sim]);

  const registerCanvas = useCallback((key: string, el: HTMLCanvasElement | null) => {
    if (el) canvases.current.set(key, el);
    else canvases.current.delete(key);
  }, []);

  const showItem = useCallback(
    (itemId: string, query: string, alternatives: string[] = []) => {
      setResult({ query, itemId, alternatives });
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

  const pickFromView = useCallback((id: string) => showItem(id, ITEM_BY_ID[id].name), [showItem]);

  const search = (query: string) => {
    const matches = matchItems(query);
    if (!matches.length) {
      setResult({ query, itemId: null, alternatives: [] });
      return;
    }
    showItem(
      matches[0].item.id,
      query,
      matches.slice(1, 4).filter((m) => m.score >= 0.85).map((m) => m.item.id),
    );
  };

  const hide = () => {
    hideItem(sim, hideChoice);
    setResult(null);
    setUi(snapshot(sim));
    if (speed === "1") setSpeed("10");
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
  const hideState = ui.hide;
  const hideItemName = hideState ? ITEM_BY_ID[hideState.itemId].name.toLowerCase() : "";

  return (
    <div className="space-y-6">
      {/* Controls */}
      <Card className="flex flex-wrap items-center gap-3 p-3 sm:p-4">
        <div className="flex items-center gap-3">
          <Button
            size="sm"
            variant="secondary"
            aria-label={paused ? "Play" : "Pause"}
            onClick={() => setPaused((p) => !p)}
            icon={paused ? <Play className="size-4" /> : <Pause className="size-4" />}
            className="px-3"
          />
          <div>
            <div className="font-mono text-xl font-semibold tabular-nums text-fg">{formatClock(ui.t)}</div>
            <div className="text-[12px] text-subtle">{paused ? "Paused" : `House time, ${speed}x`}</div>
          </div>
        </div>
        <Segmented<Speed>
          label="Speed"
          value={speed}
          onChange={setSpeed}
          options={[
            { value: "1", label: "1x" },
            { value: "10", label: "10x" },
            { value: "60", label: "60x" },
          ]}
          className="w-40"
        />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <select
            value={hideChoice}
            onChange={(e) => setHideChoice(e.target.value)}
            aria-label="Thing to hide"
            className="h-9 rounded-full bg-fill px-3 text-xs text-fg focus:outline-none"
          >
            {ITEMS.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
          <Button size="sm" variant="primary" icon={<Shuffle className="size-4" />} onClick={hide}>
            Hide my {ITEM_BY_ID[hideChoice].name.toLowerCase()}
          </Button>
        </div>
      </Card>

      {hideState && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-sm animate-fade-in",
            hideState.done ? "bg-success/12 text-success" : "bg-warning/12 text-warning",
          )}
        >
          <span>
            {hideState.done
              ? `${personName(hideState.personId)} put your ${hideItemName} somewhere. Now ask Recall where ${/s$/.test(hideItemName ?? "") ? "they are" : "it is"}.`
              : `${personName(hideState.personId)} is moving your ${hideItemName}…`}
          </span>
          {hideState.done && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setBarKey((k) => k + 1);
                search(`Where ${/s$/.test(hideItemName ?? "") ? "are" : "is"} my ${hideItemName}?`);
              }}
            >
              Where {/s$/.test(hideItemName ?? "") ? "are" : "is"} my {hideItemName}?
            </Button>
          )}
        </div>
      )}

      <SearchBar key={barKey} size="lg" onSearch={search} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* Floor plan */}
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Segmented<Mode>
                label="View"
                value={mode}
                onChange={setMode}
                options={[
                  { value: "3d", label: "3D" },
                  { value: "2d", label: "2D" },
                ]}
                className="w-28"
              />
              <Segmented<View>
                label="Floor"
                value={view}
                onChange={setView}
                options={
                  mode === "3d"
                    ? [
                        { value: "both", label: "Both floors" },
                        { value: "1", label: "Floor 1" },
                        { value: "2", label: "Floor 2" },
                      ]
                    : [
                        { value: "1", label: "Floor 1" },
                        { value: "2", label: "Floor 2" },
                        { value: "both", label: "Both" },
                      ]
                }
                className="w-72 max-w-full"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" checked={showTruth} onChange={(e) => setShowTruth(e.target.checked)} className="accent-[var(--accent)]" />
              Show where things really are
            </label>
          </div>
          {mode === "3d" ? (
            <Card className="overflow-hidden p-2">
              <House3D sceneRef={sceneRef} view={view} onPick={pickFromView} />
            </Card>
          ) : (
            <div className={cn("grid gap-3", view === "both" && "xl:grid-cols-2")}>
              {floors.map((floor) => (
                <Card key={`${view}-${floor}`} className="overflow-hidden p-2">
                  {view === "both" && <div className="px-2 pt-1 pb-2 text-xs font-medium text-muted">Floor {floor}</div>}
                  <canvas
                    ref={(el) => registerCanvas(`${floor}:${view}`, el)}
                    onClick={(e) => onCanvasClick(floor, e)}
                    className="block w-full cursor-pointer rounded-xl"
                    style={{ aspectRatio: ASPECT }}
                    aria-label={`Floor ${floor} plan`}
                  />
                </Card>
              ))}
            </div>
          )}
          <Legend mode={mode} />
          <Card>
            <CardHeader title="Who's where" />
            <ul className="grid gap-x-4 gap-y-1.5 px-5 pb-4 sm:grid-cols-2">
              {ui.people.map((p) => (
                <li key={p.id} className="flex items-center gap-2 text-sm">
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: p.color }} />
                  <span className="font-medium text-fg">{p.name}</span>
                  <span className="truncate text-subtle">
                    {ROOM_BY_ID[p.room]?.name ?? "Outside"}, floor {p.floor}
                  </span>
                  {p.visible ? <Camera className="ml-auto size-3.5 text-accent" /> : <EyeOff className="ml-auto size-3.5 text-subtle" />}
                </li>
              ))}
            </ul>
          </Card>
        </div>

        {/* Answer + memories */}
        <div className="min-w-0 space-y-6">
          {result && <Answer result={result} ui={ui} snapRef={snapRef} onPick={(id) => showItem(id, ITEM_BY_ID[id].name)} />}
          <MemoryFeed memory={ui.memory} onPick={(id) => showItem(id, ITEM_BY_ID[id].name)} />
          <Coverage />
        </div>
      </div>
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

function describe(k: Knowledge): { title: string; detail: string } {
  const room = ROOM_BY_ID[k.room];
  const where = room?.phrase ?? "the house";
  const when = formatClock(k.t);
  if (k.kind === "resting") {
    const surface = k.surface ? FURNITURE_BY_ID[k.surface].surface : `in ${where}`;
    return {
      title: `${capitalize(surface ?? "")}, in ${where}`,
      detail: `${cameraName(k.cameraId)} saw it there at ${when}.`,
    };
  }
  return {
    title: `Last seen in ${where} at ${when}`,
    detail: `${personName(k.personId)} was carrying it${k.after ? `, ${k.after}` : " (still in view)"}. No camera saw where it ended up.`,
  };
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function Answer({
  result,
  ui,
  snapRef,
  onPick,
}: {
  result: Result;
  ui: UiSnapshot;
  snapRef: React.RefObject<HTMLCanvasElement | null>;
  onPick: (id: string) => void;
}) {
  if (!result.itemId) {
    return (
      <Card className="p-5 animate-fade-in">
        <p className="text-sm font-semibold text-fg">No match for “{result.query}”</p>
        <p className="mt-1 text-xs text-subtle">Try one of: {ITEMS.slice(0, 8).map((i) => i.name.toLowerCase()).join(", ")}…</p>
      </Card>
    );
  }
  const item = ITEM_BY_ID[result.itemId];
  const k = ui.knowledge[item.id];
  const history = ui.memory.filter((m) => m.itemId === item.id);
  const d = k ? describe(k) : null;

  return (
    <Card className="overflow-hidden animate-fade-in">
      <div className="px-5 pt-4 pb-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-subtle">{item.name}</p>
          {k && <Badge tone={k.kind === "resting" ? "success" : "warning"}>{k.kind === "resting" ? "Seen there" : "Moved out of view"}</Badge>}
        </div>
        {d ? (
          <>
            <p className="mt-1 text-base font-semibold text-fg">{d.title}</p>
            <p className="mt-1 text-sm text-muted">{d.detail}</p>
          </>
        ) : (
          <>
            <p className="mt-1 text-base font-semibold text-fg">No camera has seen it today</p>
            <p className="mt-1 text-sm text-muted">It&apos;s probably somewhere unwatched: a bedroom, a bathroom, the mudroom or the garage.</p>
          </>
        )}
      </div>
      {k && (
        <div className="always-dark relative mx-5 mb-4 overflow-hidden rounded-xl bg-black">
          <canvas ref={snapRef} className="block aspect-video w-full" aria-label="Camera snapshot" />
          <div className="absolute top-2 left-2 rounded bg-black/60 px-1.5 py-0.5 font-mono text-[11px] text-white">
            {cameraName(k.cameraId)} · {formatClock(k.t)}
          </div>
          <div className="absolute right-2 bottom-2 rounded bg-black/60 px-1.5 py-0.5 text-[11px] text-white">
            {ROOM_BY_ID[k.room]?.name} · floor {k.floor}
          </div>
        </div>
      )}
      {history.length > 0 && (
        <div className="border-t border-border px-5 py-3">
          <p className="mb-2 text-xs font-medium text-muted">Today</p>
          <ol className="space-y-1.5">
            {history.slice(-8).map((m) => (
              <li key={m.id} className="flex gap-3 text-xs">
                <span className="w-16 shrink-0 font-mono tabular-nums text-subtle">{formatClock(m.t)}</span>
                <span className="text-fg">
                  {m.text} <span className="text-subtle">· {ROOM_BY_ID[m.room]?.name}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {result.alternatives.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3 text-xs text-subtle">
          Or did you mean
          {result.alternatives.map((id) => (
            <button key={id} onClick={() => onPick(id)} className="rounded-full bg-fill px-2.5 py-1 text-fg pressable">
              {ITEM_BY_ID[id].name}
            </button>
          ))}
        </div>
      )}
    </Card>
  );
}

function MemoryFeed({ memory, onPick }: { memory: MemoryEntry[]; onPick: (id: string) => void }) {
  const recent = memory.slice(-25).reverse();
  return (
    <Card>
      <CardHeader title="Memories" description="Only what a camera saw. Out of view, Recall keeps the last sighting." />
      {recent.length === 0 ? (
        <p className="px-5 pb-4 text-sm text-subtle">Nothing yet. Speed up time.</p>
      ) : (
        <ul className="max-h-96 divide-y divide-border overflow-y-auto px-5 pb-2">
          {recent.map((m) => (
            <li key={m.id}>
              <button onClick={() => onPick(m.itemId)} className="flex w-full gap-3 py-2 text-left text-xs">
                <span className="w-16 shrink-0 font-mono tabular-nums text-subtle">{formatClock(m.t)}</span>
                <span className="min-w-0">
                  <span className="font-medium text-fg">{ITEM_BY_ID[m.itemId].name}</span>
                  <span className="text-muted"> · {m.text}</span>
                  <span className="block text-subtle">
                    {cameraName(m.cameraId)} · {ROOM_BY_ID[m.room]?.name}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Legend({ mode }: { mode: Mode }) {
  if (mode === "3d") {
    return (
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-1 text-[12px] text-subtle">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-accent" /> Camera and its view cone
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full bg-danger" /> Pin: Recall&apos;s last-known spot
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-full border-2 border-warning" /> Ring: where it really is
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 border border-fg" /> Box and name: a camera sees them
        </span>
        <span>Striped rooms: no camera (purple: private on purpose).</span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5 px-1 text-[12px] text-subtle">
      <span className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-sm bg-accent" /> Camera and what it sees
      </span>
      <span className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-full bg-warning" /> A thing (true spot)
      </span>
      <span className="flex items-center gap-1.5">
        <span className="size-2.5 rounded-full bg-danger" /> Recall&apos;s last-known spot
      </span>
      <span className="flex items-center gap-1.5">
        <span className="size-2.5 border border-fg" /> Person box: a camera sees them
      </span>
      <span>Hatched rooms: no camera. Tap a dot to look it up.</span>
    </div>
  );
}

function Coverage() {
  return (
    <Card>
      <CardHeader title="What the cameras cover" description="4 cameras. Bedrooms and bathrooms are never watched." />
      <ul className="space-y-1 px-5 pb-4">
        {ROOMS.filter((r) => !r.id.startsWith("stairs")).map((r) => {
          const watched = CAMERAS.some((c) => c.rooms.includes(r.id));
          return (
            <li key={r.id} className="flex items-start gap-2 text-xs">
              {watched ? <Camera className="mt-0.5 size-3.5 shrink-0 text-accent" /> : <EyeOff className="mt-0.5 size-3.5 shrink-0 text-subtle" />}
              <span>
                <span className="font-medium text-fg">{r.name}</span> <span className="text-subtle">· floor {r.floor}</span>
                <span className="block text-subtle">{coverageNote(r)}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
