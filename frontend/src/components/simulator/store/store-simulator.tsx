"use client";

import { use, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { browser } from "react-dom";
import Link from "next/link";
import {
  Box,
  Cctv,
  Footprints,
  Map as MapIcon,
  Mountain,
  MousePointer2,
  Pause,
  PenLine,
  Play,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  Tablet,
} from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/cn";
import { buildGrid, clockLabel, productIndex, StoreSim, type AlertLevel, type AlertUpdate, type ConcealmentEvent } from "./engine";
import {
  aisleCode,
  aisleName,
  aislePlace,
  deptName,
  clearSavedLayout,
  defaultLayout,
  loadLayout,
  loadStock,
  newId,
  productSlug,
  saveLayout,
  saveStock,
  type Camera,
  type Kiosk,
  type Shelf,
  type StoreLayout,
} from "./layout";
import {
  ALERT_COLOR,
  alertSnapshot,
  drawAlertMarker,
  drawFloor,
  drawRoute,
  drawShoppers,
  paintHeat,
  readTheme,
  sectionRect,
  type Flagged,
  type Theme,
} from "./render";
import {
  AislesCard,
  AlarmBanner,
  topAlert,
  AlertLog,
  CameraEditor,
  KioskCard,
  KioskEditor,
  LowStockCard,
  NowCard,
  ShelfCard,
  ShelfEditor,
  type Alert,
  type Stats,
} from "./panels";
import { AngleCountPicker, AngleGrid, type AngleCount, type AngleOption } from "../shared/angles";
import { FitBox, FullscreenButton, SimFrame } from "../shared/sim-frame";
import { FreeMoveKeys, FreeMoveOverlay } from "../shared/free-move-overlay";
import { ColourKey, OptionRow, OptionsMenu, OptionSwitch } from "../shared/options-menu";
import { useFullscreen } from "../shared/use-fullscreen";
import { StoreScene3D, type Preset } from "./render3d";
import { searchProducts } from "./search";
import { Siren } from "./siren";
import { routeFrom, startPoint } from "./wayfinding";
import { darkQuery } from "@/lib/theme";

type Mode = "run" | "draw";
type Tool = "select" | "shelf" | "camera" | "kiosk";
type Speed = "1" | "4" | "16" | "60";
type ViewKind = "3d" | "2d";

interface Hover {
  /** Pointer position in the canvas box, and the box width (to keep the tooltip inside). */
  px: number;
  boxW?: number;
  py: number;
  shelfId?: string;
  section?: number;
  cameraId?: string;
  kioskId?: string;
}

type Drag =
  | { kind: "move-shelf"; id: string; dx: number; dy: number }
  | { kind: "move-kiosk"; id: string }
  | { kind: "move-camera"; id: string; dx: number; dy: number }
  | { kind: "new-shelf"; x0: number; y0: number; x1: number; y1: number };

/** What the animation loop needs from React, kept in a ref so the loop never restarts. */
interface View {
  layout: StoreLayout;
  mode: Mode;
  view3d: boolean;
  paused: boolean;
  speed: number;
  heat: boolean;
  detections: boolean;
  cones: boolean;
  selected: string | null;
  flagged: Flagged;
  focus: ConcealmentEvent | null;
  flaggedInPane: boolean;
  found: { shelfId: string; section: number; route: { x: number; y: number }[] | null } | null;
}

const SEED = 20261212;

/** Whether a shelf or kiosk can go here: inside the walls, not on anything else. */
function fits(layout: StoreLayout, r: { x: number; y: number; w: number; h: number }, ignore?: string): boolean {
  if (r.w < 1 || r.h < 1 || r.x < 1 || r.y < 1 || r.x + r.w > layout.w - 1 || r.y + r.h > layout.h - 2) return false;
  const hit = (o: { x: number; y: number; w: number; h: number }) =>
    r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y;
  return !layout.shelves.some((s) => s.id !== ignore && hit(s)) && !layout.counters.some(hit) && !layout.fixtures.some(hit) && !layout.kiosks.some((k) => k.id !== ignore && hit({ ...k, w: 1, h: 1 }));
}

function normRect(d: { x0: number; y0: number; x1: number; y1: number }) {
  const x = Math.min(d.x0, d.x1);
  const y = Math.min(d.y0, d.y1);
  return { x, y, w: Math.abs(d.x1 - d.x0) + 1, h: Math.abs(d.y1 - d.y0) + 1 };
}

/** The aisle someone is in, or the nearest one when they're out in the open. */
function whereIs(layout: StoreLayout, p: { x: number; y: number; aisle: number }): string | null {
  if (p.aisle >= 0) return `Aisle ${aisleCode(layout, p.aisle)}`;
  let best: number | null = null;
  let bd = Infinity;
  for (const sh of layout.shelves) {
    const d = Math.hypot(Math.max(sh.x - p.x, 0, p.x - sh.x - sh.w), Math.max(sh.y - p.y, 0, p.y - sh.y - sh.h));
    if (d < bd) {
      bd = d;
      best = sh.aisle;
    }
  }
  return best === null ? null : `near Aisle ${aisleCode(layout, best)}`;
}

export function StoreSimulator() {
  use(browser("The store layout is saved in this browser."));

  const [layout, setLayout] = useState<StoreLayout>(() => loadLayout());
  const [mode, setMode] = useState<Mode>("run");
  const [viewKind, setViewKind] = useState<ViewKind>("3d");
  const [no3d, setNo3d] = useState(false);
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState<Speed>("1");
  const [target, setTarget] = useState(14);
  const [heat, setHeat] = useState(false);
  const [detections, setDetections] = useState(true);
  const [free, setFree] = useState(false);
  const [cones, setCones] = useState(true);
  const [incidents, setIncidents] = useState(true);
  const [muted, setMuted] = useState(false);
  const [soundReady, setSoundReady] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [hover, setHover] = useState<Hover | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [foundId, setFoundId] = useState<string | null>(null);
  /** Kiosk the route starts at; null for the entrance doors. */
  const [fromId, setFromId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<number | null>(null);
  /** How many cameras have turned to follow the flagged person. */
  const [tracking, setTracking] = useState(0);

  const { full, enter, exit } = useFullscreen();
  const [angleCount, setAngleCount] = useState<AngleCount>("1");
  // Other angles on the store; nobody is followed until a camera flags them.
  const [angles, setAngles] = useState<string[]>(["iso", "cam:c3", "front"]);
  /** Flagged shopper still in the store, or null. Only a camera detection flags anyone. */
  const [flaggedId, setFlaggedId] = useState<number | null>(null);
  /** Where the flagged shopper is now, e.g. "Aisle B1". */
  const [flaggedAisle, setFlaggedAisle] = useState<string | null>(null);
  /**
   * An alert took the views over: a replay of what happened, at real-life speed,
   * next to a live follow, then more follow angles. The views go back when the
   * alert closes, or, watching an old one again, when the replay ends.
   */
  const [incident, setIncident] = useState<{
    phase: "replay" | "follow";
    place: string;
    camera: string;
    /** Views, how many, and plan or 3D before the takeover. */
    saved: string[];
    count: AngleCount;
    kind: ViewKind;
    /** Started by an open alarm: follows after the replay and ends with the alarm. */
    alarm: boolean;
  } | null>(null);
  /** Alerts whose replay can be watched (again). */
  const [replayable, setReplayable] = useState<number[]>([]);
  /** Seconds into the replay playing now, and its length. */
  const [replayClock, setReplayClock] = useState<{ at: number; of: number } | null>(null);
  /** The most serious open alert, or null. */
  const alarm = topAlert(alerts)?.level ?? null;
  const alarmOpen = alarm !== null;
  const where = flaggedAisle ? ` · ${flaggedAisle}` : "";
  const angleOptions = useMemo<AngleOption[]>(
    () => [
      { value: "flagged", label: flaggedId !== null ? `Following #${flaggedId}${where}` : alarmOpen ? "Flagged shopper left · overview" : "No one flagged · overview" },
      ...(flaggedId !== null
        ? [
            { value: "flagged:side", label: `Following #${flaggedId} · side${where}` },
            { value: "flagged:front", label: `Following #${flaggedId} · ahead${where}` },
          ]
        : []),
      ...(incident?.phase === "replay"
        ? [
            { value: "replay:cam", label: `Replay · ${incident.place} · ${incident.camera} camera` },
            { value: "replay:near", label: `Replay up close · ${incident.place}` },
          ]
        : []),
      { value: "overview", label: "Overview" },
      { value: "iso", label: "Isometric" },
      { value: "back", label: "From the back" },
      { value: "front", label: "Entrance and checkouts" },
      { value: "follow", label: "Follow a shopper" },
      ...layout.cameras.map((c) => ({ value: `cam:${c.id}`, label: `${c.name} camera`, group: "Cameras" })),
    ],
    [layout.cameras, flaggedId, alarmOpen, where, incident],
  );
  // A camera that was deleted can't be looked through any more.
  const shownAngles = angles.map((a) => (angleOptions.some((o) => o.value === a) ? a : layout.cameras[0] ? `cam:${layout.cameras[0].id}` : "overview"));

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const host3dRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<StoreScene3D | null>(null);
  const simRef = useRef<StoreSim | null>(null);
  const sirenRef = useRef<Siren | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const cellRef = useRef(20);
  const onAlertRef = useRef<(e: ConcealmentEvent, snap: HTMLCanvasElement | null) => void>(() => undefined);
  const onUpdateRef = useRef<(e: AlertUpdate) => void>(() => undefined);

  const flagged = useMemo(
    () => new Map(alerts.filter((a) => a.status === "active").map((a) => [a.ev.shopperId, a.level])),
    [alerts],
  );
  const focus = useMemo(() => {
    return (alerts.find((a) => a.ev.id === focusId) ?? topAlert(alerts))?.ev ?? null;
  }, [alerts, focusId]);

  const index = useMemo(() => {
    const grid = buildGrid(layout);
    return { grid, products: productIndex(layout, grid) };
  }, [layout]);
  const from = layout.kiosks.find((k) => k.id === fromId) ?? null;
  const found = useMemo(() => {
    const info = foundId ? index.products.get(foundId) : null;
    if (!info) return null;
    return { info, shelfId: info.shelf.id, section: info.section - 1, route: routeFrom(index.grid, startPoint(layout, index.grid, from), info) };
  }, [foundId, index, layout, from]);
  const results = useMemo(
    () =>
      searchProducts(
        query,
        layout.shelves.flatMap((s) => s.products.map((product) => ({ product, aisleName: `${deptName(layout, s.aisle)} ${aisleName(layout, s.aisle)}` }))),
        6,
      ),
    [query, layout],
  );

  const show3d = viewKind === "3d" && mode === "run" && !no3d;
  const flaggedInPane = shownAngles.slice(0, Number(angleCount) - 1).some((a) => a.startsWith("flagged"));
  const multiRef = useRef({ count: angleCount, show3d: false, angles, incident, alarmOpen, viewKind, no3d, mode, alerts });
  useEffect(() => {
    multiRef.current = { count: angleCount, show3d, angles, incident, alarmOpen, viewKind, no3d, mode, alerts };
  });

  /**
   * Show what happened: the replay takes the views over (one view becomes two, the
   * plan becomes 3D, both only until it's over). With two views the main one
   * follows the person live and the other replays; with more, two replay.
   */
  const playReplay = useCallback(
    (ev: ConcealmentEvent, alarm: boolean) => {
      const m = multiRef.current;
      const scene = sceneRef.current;
      // A new alarm starts its recording; an old one plays only while it is kept.
      if (!scene || m.no3d || m.mode !== "run" || (!alarm && !scene.canReplay(ev.id))) return;
      scene.startReplay(ev);
      const saved = m.incident?.saved ?? m.angles;
      const savedCount = m.incident?.count ?? m.count;
      const count: AngleCount = savedCount === "1" ? "2" : savedCount;
      setIncident({ phase: "replay", place: `Aisle ${aisleCode(layout, ev.aisle)}`, camera: ev.cameraName, saved, count: savedCount, kind: m.incident?.kind ?? m.viewKind, alarm });
      setViewKind("3d");
      setAngleCount(count);
      setAngles(count === "2" ? ["replay:cam", ...saved.slice(1)] : ["flagged", "replay:cam", "replay:near"]);
    },
    [layout],
  );
  /** The views as they were before a replay took them over. */
  const restoreViews = useCallback((was: NonNullable<typeof incident>) => {
    sceneRef.current?.stopReplay();
    setIncident(null);
    setAngles(was.saved);
    setAngleCount(was.count);
    setViewKind(was.kind);
  }, []);
  const viewRef = useRef<View>({
    layout,
    mode,
    view3d: show3d,
    paused,
    speed: 1,
    heat,
    detections,
    cones,
    selected,
    flagged,
    focus,
    flaggedInPane: false,
    found: null,
  });
  useEffect(() => {
    viewRef.current = {
      layout,
      mode,
      view3d: show3d,
      paused,
      speed: Number(speed),
      heat,
      detections,
      cones,
      selected,
      flagged,
      focus,
      flaggedInPane,
      found,
    };
  });

  // A fresh simulation whenever the floor plan changes (carrying the stock over).
  useEffect(() => {
    if (mode !== "run") return;
    const prev = simRef.current;
    if (prev && prev.layout === layout) return;
    const stock = prev ? prev.stockRecord() : (loadStock() ?? undefined);
    const sim = new StoreSim(layout, { seed: SEED, shoppers: target, randomIncidents: incidents, stock });
    simRef.current = sim;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- target and incidents are applied below without a rebuild
  }, [layout, mode]);
  useEffect(() => {
    if (simRef.current) simRef.current.target = target;
  }, [target]);
  useEffect(() => {
    if (simRef.current) simRef.current.randomIncidents = incidents;
  }, [incidents]);

  // Save the layout so it survives a reload and the kiosk can read it.
  useEffect(() => saveLayout(layout), [layout]);

  // New alerts from the simulation.
  useEffect(() => {
    onAlertRef.current = (ev, snap) => {
      let url: string | undefined;
      try {
        url = snap?.toDataURL("image/png");
      } catch {
        url = undefined;
      }
      setAlerts((list) => [...list, { ev, aisleCode: aisleCode(layout, ev.aisle), place: aislePlace(layout, ev.aisle), level: ev.level, status: "active", snapshot: url, trail: [...ev.trail] }]);
      // Replay it on screen, and follow the person live beside it.
      playReplay(ev, true);
      setNotice(null);
      setFocusId(null);
      if (!muted) sirenRef.current?.chime();
    };
    onUpdateRef.current = ({ type, alert: ev }) => {
      const was = alerts.find((a) => a.ev === ev)?.status;
      if (was === "dismissed") {
        // Staff already said it was nothing: the cameras stay at their posts.
        const sim = simRef.current;
        if (sim?.trackedId === ev.shopperId) sim.track(null);
        return;
      }
      setAlerts((list) => list.map((a) => (a.ev === ev ? { ...a, level: ev.level, status: type === "paid" ? "paid" : "active", trail: [...ev.trail] } : a)));
      setFocusId(null);
      // The warning was put away: bring the views back to this person.
      if (type === "severe" && !multiRef.current.incident) playReplay(ev, true);
    };
  }, [layout, playReplay, alerts, muted]);

  // Sound: browsers need a tap or key press first.
  useEffect(() => {
    const siren = new Siren();
    sirenRef.current = siren;
    const unlock = () => {
      void siren.unlock().then((ok) => {
        if (ok) {
          setSoundReady(true);
          window.removeEventListener("pointerdown", unlock);
          window.removeEventListener("keydown", unlock);
        }
      });
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      siren.dispose();
      sirenRef.current = null;
    };
  }, []);
  useEffect(() => {
    const siren = sirenRef.current;
    if (!siren) return;
    if (alarm === "severe" && !muted && soundReady) siren.start();
    else siren.stop();
  }, [alarm, muted, soundReady]);

  // Numbers for the side panel, a few times a second; stock for the kiosk every couple of seconds.
  useEffect(() => {
    let n = 0;
    const t = setInterval(() => {
      const sim = simRef.current;
      if (!sim || document.hidden) return;
      // The sim adds to an event's trail while the person is in the store.
      setAlerts((list) => (list.some((a) => a.trail.length !== a.ev.trail.length) ? list.map((a) => (a.trail.length !== a.ev.trail.length ? { ...a, trail: [...a.ev.trail] } : a)) : list));
      const stock = sim.stockRecord();
      const fid = sceneRef.current?.flaggedId ?? null;
      setFlaggedId(fid);
      const fs = fid !== null ? sim.shoppers.find((x) => x.id === fid) : undefined;
      setFlaggedAisle(fs ? whereIs(sim.layout, fs) : null);
      const m = multiRef.current;
      const scene = sceneRef.current;
      if (m.incident?.alarm && !m.alarmOpen) {
        // Acknowledged or dismissed: the views go back to how they were.
        restoreViews(m.incident);
      } else if (m.incident?.phase === "replay" && (scene?.replayProgress ?? 1) >= 1) {
        if (m.incident.alarm) {
          // Replay over: follow from other sides instead.
          scene?.stopReplay();
          setIncident({ ...m.incident, phase: "follow" });
          setAngles(m.count === "2" ? ["flagged:side", ...m.incident.saved.slice(1)] : ["flagged", "flagged:side", "flagged:front"]);
        } else restoreViews(m.incident); // watched again: back to how it was
      }
      const clock = scene?.replayClock ?? null;
      setReplayClock((was) => (was?.at === clock?.at && was?.of === clock?.of ? was : clock));
      const ids = scene ? m.alerts.filter((a) => scene.canReplay(a.ev.id)).map((a) => a.ev.id) : [];
      setReplayable((was) => (was.length === ids.length && was.every((x, i) => x === ids[i]) ? was : ids));
      setTracking(sim.trackingCameras().length);
      setStats({
        time: sim.time,
        inStore: sim.shoppers.length,
        seen: sim.shoppers.filter((s) => s.seenBy).length,
        served: sim.served,
        aisles: sim.aisleStats(),
        low: sim.lowStock().map(({ info, stock: left }) => ({
          id: info.product.id,
          name: info.product.name,
          aisle: info.aisle,
          stock: left,
          max: info.product.max,
        })),
        stock,
      });
      if (++n % 8 === 0) saveStock(stock);
    }, 250);
    return () => clearInterval(t);
  }, [restoreViews]);

  // The 3D view: made once, fed by the same loop and simulation as the plan.
  useEffect(() => {
    const host = host3dRef.current;
    if (!host) return;
    let scene: StoreScene3D | null = null;
    try {
      scene = new StoreScene3D(host);
    } catch {
      // No WebGL here: the 2D plan still works.
      queueMicrotask(() => setNo3d(true));
      return;
    }
    scene.onPick = (id) => setSelected(id);
    sceneRef.current = scene;
    return () => {
      sceneRef.current = null;
      scene?.dispose();
    };
  }, []);

  // The animation loop.
  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let theme: Theme = readTheme(wrap);
    const mq = darkQuery();
    const onScheme = () => (theme = readTheme(wrap));
    mq.addEventListener("change", onScheme);
    const heatCanvas = document.createElement("canvas");
    let heatAt = 0;
    let raf = 0;
    let last = performance.now();
    let cssW = 0;
    let dpr = 1;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const v = viewRef.current;
      const sim = simRef.current;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const running = v.mode === "run" && sim && sim.layout === v.layout;
      if (running && !v.paused) sim.tick(dt * v.speed);
      const events = running ? sim.drainEvents() : [];
      const L = v.layout;

      // Alert snapshots: a close-up of the plan at that moment, whichever view is on.
      for (const e of events) {
        if (e.type === "severe" || e.type === "paid") onUpdateRef.current(e);
        if (e.type !== "concealment") continue;
        const snap = alertSnapshot(L, sim ? sim.shoppers : [], theme, { x: e.x, y: e.y, cameraName: e.cameraName, label: clockLabel(e.time) }, v.flagged);
        onAlertRef.current(e, snap);
      }

      const scene3d = sceneRef.current;
      if (v.view3d && scene3d) {
        scene3d.frame({
          layout: L,
          sim: running ? sim : null,
          theme,
          now,
          dt,
          heat: v.heat,
          cones: v.cones,
          detections: v.detections,
          flagged: v.flagged,
          focus: v.mode === "run" ? v.focus : null,
          flaggedInPane: v.flaggedInPane,
          selected: v.selected,
          found: v.found,
        });
        return;
      }

      // Size the canvas to its box (nothing to draw while it's hidden).
      const w = wrap.clientWidth;
      if (w === 0) return;
      if (w !== cssW || window.devicePixelRatio !== dpr) {
        cssW = w;
        dpr = window.devicePixelRatio || 1;
        const h = Math.round((w * L.h) / L.w);
        canvas.style.height = `${h}px`;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const cell = cssW / L.w;
      cellRef.current = cell;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const stock = running ? (id: string) => sim.stock.get(id) ?? 0 : undefined;
      drawFloor(ctx, L, {
        cell,
        theme,
        stock,
        showGrid: v.mode === "draw",
        showCones: v.cones || v.mode === "draw",
        selected: v.selected,
        highlight: v.found ? { shelfId: v.found.shelfId, section: v.found.section } : null,
        cameras: running ? sim.liveCameras : undefined,
        tracking: running ? new Set(sim.trackingCameras()) : undefined,
        trackingColor: ALERT_COLOR[sim?.trackedLevel ?? "severe"],
      });

      if (running && v.heat) {
        if (now - heatAt > 300) {
          paintHeat(heatCanvas, sim);
          heatAt = now;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(heatCanvas, 0, 0, L.w * cell, L.h * cell);
      }

      if (v.found?.route) drawRoute(ctx, v.found.route, cell, theme, now / 1000);

      if (running) {
        drawShoppers(ctx, sim.shoppers, { cell, theme, detections: v.detections, flagged: v.flagged, time: sim.time });
      }

      // Draw-mode preview of a new shelf.
      const d = dragRef.current;
      if (v.mode === "draw" && d?.kind === "new-shelf") {
        const r = normRect(d);
        const ok = fits(L, r);
        ctx.fillStyle = ok ? "rgba(41,151,255,0.25)" : "rgba(255,59,48,0.25)";
        ctx.strokeStyle = ok ? theme.accent : theme.danger;
        ctx.lineWidth = 2;
        ctx.fillRect(r.x * cell, r.y * cell, r.w * cell, r.h * cell);
        ctx.strokeRect(r.x * cell, r.y * cell, r.w * cell, r.h * cell);
      }

      // The open (or chosen) alert: a pulsing marker and the snapshot inset.
      const f = v.focus;
      if (f && v.mode === "run") {
        drawAlertMarker(ctx, f.x, f.y, cell, ALERT_COLOR[f.level], now / 1000);
      }
    };

    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      mq.removeEventListener("change", onScheme);
    };
  }, []);

  /* ---------------- Layout editing ---------------- */

  const updateShelf = useCallback((id: string, patch: Partial<Shelf>) => {
    setLayout((l) => {
      const aisles =
        patch.aisle !== undefined && !l.aisles.some((a) => a.id === patch.aisle)
          ? [...l.aisles, { id: patch.aisle, code: String(patch.aisle), name: `Aisle ${patch.aisle}`, dept: "" }]
          : l.aisles;
      return { ...l, aisles, shelves: l.shelves.map((s) => (s.id === id ? { ...s, ...patch } : s)) };
    });
  }, []);
  const updateCamera = useCallback((id: string, patch: Partial<Camera>) => {
    setLayout((l) => ({ ...l, cameras: l.cameras.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
  }, []);
  const updateKiosk = useCallback((id: string, patch: Partial<Kiosk>) => {
    setLayout((l) => ({ ...l, kiosks: l.kiosks.map((k) => (k.id === id ? { ...k, ...patch } : k)) }));
  }, []);
  const deleteSelected = useCallback(() => {
    if (!selected) return;
    setLayout((l) => ({
      ...l,
      shelves: l.shelves.filter((s) => s.id !== selected),
      cameras: l.cameras.filter((c) => c.id !== selected),
      kiosks: l.kiosks.filter((k) => k.id !== selected),
    }));
    setSelected(null);
  }, [selected]);

  useEffect(() => {
    if (mode !== "draw") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
      if (e.key === "Delete" || e.key === "Backspace") deleteSelected();
      if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, deleteSelected]);

  const resetLayout = () => {
    if (!window.confirm("Replace this floor plan with the default store? Your changes will be lost.")) return;
    clearSavedLayout();
    simRef.current = null;
    setSelected(null);
    setFoundId(null);
    setLayout(defaultLayout());
  };

  /* ---------------- Canvas pointer ---------------- */

  const toCell = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const cell = cellRef.current;
    return { fx: (e.clientX - r.left) / cell, fy: (e.clientY - r.top) / cell, px: e.clientX - r.left, py: e.clientY - r.top };
  };
  const hitTest = (fx: number, fy: number): Hover => {
    const cam = layout.cameras.find((c) => Math.hypot(c.x - fx, c.y - fy) < 0.9);
    if (cam) return { px: 0, py: 0, cameraId: cam.id };
    const kiosk = layout.kiosks.find((k) => Math.hypot(k.x + 0.5 - fx, k.y + 0.5 - fy) < 0.9);
    if (kiosk) return { px: 0, py: 0, kioskId: kiosk.id };
    const shelf = layout.shelves.find((s) => fx >= s.x && fx < s.x + s.w && fy >= s.y && fy < s.y + s.h);
    if (shelf) {
      const n = shelf.products.length;
      let section = -1;
      for (let i = 0; i < n; i++) {
        const r = sectionRect(shelf, i, n);
        if (fx >= r.x && fx < r.x + r.w && fy >= r.y && fy < r.y + r.h) section = i;
      }
      return { px: 0, py: 0, shelfId: shelf.id, section };
    }
    return { px: 0, py: 0 };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const { fx, fy } = toCell(e);
    const hit = hitTest(fx, fy);
    if (mode === "run") {
      setSelected(hit.shelfId ?? hit.cameraId ?? hit.kioskId ?? null);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === "shelf") {
      const x = Math.floor(fx);
      const y = Math.floor(fy);
      dragRef.current = { kind: "new-shelf", x0: x, y0: y, x1: x, y1: y };
      return;
    }
    if (tool === "camera") {
      const x = Math.round(fx * 2) / 2;
      const y = Math.round(fy * 2) / 2;
      if (x < 0.5 || y < 0.5 || x > layout.w - 0.5 || y > layout.h - 0.5) return;
      const cam: Camera = { id: newId("c", layout.cameras), name: `Camera ${layout.cameras.length + 1}`, x, y, angle: 90, fov: 60, range: 10 };
      setLayout((l) => ({ ...l, cameras: [...l.cameras, cam] }));
      setSelected(cam.id);
      setTool("select");
      return;
    }
    if (tool === "kiosk") {
      const x = Math.floor(fx);
      const y = Math.floor(fy);
      if (!fits(layout, { x, y, w: 1, h: 1 })) return;
      const kiosk: Kiosk = { id: newId("kiosk-", layout.kiosks), name: `Kiosk ${layout.kiosks.length + 1}`, x, y, facing: 90 };
      setLayout((l) => ({ ...l, kiosks: [...l.kiosks, kiosk] }));
      setSelected(kiosk.id);
      setTool("select");
      return;
    }
    if (hit.kioskId) {
      setSelected(hit.kioskId);
      dragRef.current = { kind: "move-kiosk", id: hit.kioskId };
    } else if (hit.cameraId) {
      const c = layout.cameras.find((x) => x.id === hit.cameraId)!;
      setSelected(c.id);
      dragRef.current = { kind: "move-camera", id: c.id, dx: fx - c.x, dy: fy - c.y };
    } else if (hit.shelfId) {
      const s = layout.shelves.find((x) => x.id === hit.shelfId)!;
      setSelected(s.id);
      dragRef.current = { kind: "move-shelf", id: s.id, dx: Math.floor(fx) - s.x, dy: Math.floor(fy) - s.y };
    } else {
      setSelected(null);
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const { fx, fy, px, py } = toCell(e);
    const d = dragRef.current;
    if (mode === "draw" && d) {
      if (d.kind === "new-shelf") {
        d.x1 = Math.floor(fx);
        d.y1 = Math.floor(fy);
      } else if (d.kind === "move-shelf") {
        const s = layout.shelves.find((x) => x.id === d.id);
        const nx = Math.floor(fx) - d.dx;
        const ny = Math.floor(fy) - d.dy;
        if (s && (nx !== s.x || ny !== s.y) && fits(layout, { x: nx, y: ny, w: s.w, h: s.h }, s.id)) updateShelf(s.id, { x: nx, y: ny });
      } else if (d.kind === "move-kiosk") {
        const x = Math.floor(fx);
        const y = Math.floor(fy);
        const k = layout.kiosks.find((o) => o.id === d.id);
        if (k && (k.x !== x || k.y !== y) && fits(layout, { x, y, w: 1, h: 1 }, k.id)) updateKiosk(k.id, { x, y });
      } else {
        const x = Math.round((fx - d.dx) * 2) / 2;
        const y = Math.round((fy - d.dy) * 2) / 2;
        if (x >= 0.5 && y >= 0.5 && x <= layout.w - 0.5 && y <= layout.h - 0.5) updateCamera(d.id, { x, y });
      }
      return;
    }
    if (e.pointerType === "touch") return; // a finger has no hover; tapping shows the shelf
    const hit = hitTest(fx, fy);
    setHover(hit.shelfId || hit.cameraId || hit.kioskId ? { ...hit, px, py, boxW: e.currentTarget.clientWidth } : null);
  };

  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (mode !== "draw" || d?.kind !== "new-shelf") return;
    const r = normRect(d);
    if (!fits(layout, r)) return;
    // Join the aisle of a shelf close by, or start a new aisle.
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    let aisle = 0;
    let best = 5;
    for (const s of layout.shelves) {
      const dist = Math.hypot(s.x + s.w / 2 - cx, (s.y + s.h / 2 - cy) / 3);
      if (dist < best) {
        best = dist;
        aisle = s.aisle;
      }
    }
    const isNew = aisle === 0;
    if (isNew) aisle = Math.max(0, ...layout.aisles.map((a) => a.id), ...layout.shelves.map((s) => s.aisle)) + 1;
    const count = layout.shelves.filter((s) => s.aisle === aisle).length;
    const shelf: Shelf = {
      id: newId("s", layout.shelves),
      ...r,
      aisle,
      label: `${aisle}${String.fromCharCode(65 + (count % 26))}`,
      products: [],
    };
    setLayout((l) => ({
      ...l,
      aisles: l.aisles.some((a) => a.id === aisle) ? l.aisles : [...l.aisles, { id: aisle, code: String(aisle), name: `Aisle ${aisle}`, dept: "" }],
      shelves: [...l.shelves, shelf],
    }));
    setSelected(shelf.id);
  };

  /* ---------------- Actions ---------------- */

  /** Someone puts an item in their bag; `pays` decides whether it was nothing after all. */
  const stage = (pays: boolean) => {
    void sirenRef.current?.unlock().then((ok) => ok && setSoundReady(true));
    const sim = simRef.current;
    if (mode !== "run" || !sim) return;
    if (paused) setPaused(false);
    const id = sim.spawnConcealer(true, pays);
    const s = sim.shoppers.find((x) => x.id === id);
    const t = s?.plan[0];
    const info = t && t.kind === "conceal" ? sim.products.get(t.productId) : null;
    // Who it is stays quiet until a camera sees something.
    setNotice(info ? null : "No camera covers a stocked shelf.");
  };
  const setStatus = (id: number, status: Alert["status"]) => {
    // A false alarm: the cameras go back to their posts. Otherwise they keep following.
    const shopper = alerts.find((a) => a.ev.id === id)?.ev.shopperId;
    const sim = simRef.current;
    if (status === "dismissed" && sim && sim.trackedId === shopper) sim.track(null);
    setAlerts((list) => list.map((a) => (a.ev.id === id ? { ...a, status } : a)));
    setFocusId(null);
  };

  const selShelf = layout.shelves.find((s) => s.id === selected) ?? null;
  const selCamera = layout.cameras.find((c) => c.id === selected) ?? null;
  const selKiosk = layout.kiosks.find((k) => k.id === selected) ?? null;
  const hoverKiosk = hover?.kioskId ? layout.kiosks.find((k) => k.id === hover.kioskId) : null;
  const hoverShelf = hover?.shelfId ? layout.shelves.find((s) => s.id === hover.shelfId) : null;
  const hoverCamera = hover?.cameraId ? layout.cameras.find((c) => c.id === hover.cameraId) : null;


  /** Watch an alert's replay again; while its alarm is open, following goes on after. */
  const rewatch = (ev: ConcealmentEvent) => playReplay(ev, alerts.some((a) => a.ev.id === ev.id && a.status === "active"));
  const lastReplay = [...alerts].reverse().find((a) => replayable.includes(a.ev.id));
  const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;
  const rewatchButton = lastReplay && mode === "run" && (
    <button
      type="button"
      onClick={() => rewatch(lastReplay.ev)}
      aria-label={incident?.phase === "replay" ? "Start the replay again" : "Watch the replay again"}
      className={cn(
        "pressable absolute top-2 right-2 z-30 inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold shadow-sm",
        incident?.phase === "replay" ? "bg-danger text-white" : "bg-elevated/90 text-fg ring-1 ring-border backdrop-blur",
      )}
    >
      <RotateCcw className="size-3.5" />
      {incident?.phase === "replay" && replayClock ? (
        <span className="tabular-nums">
          Replay {clock(replayClock.at)} / {clock(replayClock.of)}
        </span>
      ) : (
        <span>Rewatch replay</span>
      )}
    </button>
  );

  const showLog = () => {
    setPanelOpen(true);
    setTimeout(() => document.getElementById("alert-log")?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
  };

  const viewControls = (
    <>
      {mode === "run" && !no3d && (
        <Segmented
          label="View"
          value={viewKind}
          onChange={setViewKind}
          options={[
            { value: "3d", label: "3D", icon: <Box className="size-3.5" /> },
            { value: "2d", label: "2D", icon: <MapIcon className="size-3.5" /> },
          ]}
        />
      )}
      <Segmented
        label="Mode"
        value={mode}
        onChange={(m) => {
          setMode(m);
          setSelected(null);
          setHover(null);
          setTool("select");
        }}
        options={[
          { value: "run", label: "Simulate", icon: <Play className="size-3.5" /> },
          { value: "draw", label: "Draw", icon: <PenLine className="size-3.5" /> },
        ]}
      />
    </>
  );

  return (
    <>
      <PageHeader
        title="Store simulator"
        back={{ href: "/simulator", label: "Simulator" }}
        actions={
          <>
            <Link
              href="/simulator/store/kiosk"
              target="_blank"
              className="pressable inline-flex min-h-9 items-center gap-1.5 rounded-full bg-fill px-4 text-xs font-medium text-fg"
            >
              <Tablet className="size-3.5" /> Kiosk
            </Link>
            <Link
              href="/suggestions?source=simulator"
              className="pressable inline-flex min-h-9 items-center gap-1.5 rounded-full bg-accent/12 px-4 text-xs font-medium text-accent"
            >
              <Sparkles className="size-3.5" /> Suggestions
            </Link>
          </>
        }
      />

      <SimFrame
        banner={
          <AlarmBanner
            alerts={alerts}
            muted={muted}
            onAck={(id) => setStatus(id, "acknowledged")}
            onConfirm={(id) => setStatus(id, "confirmed")}
            onDismiss={(id) => setStatus(id, "dismissed")}
            onToggleMute={() => setMuted((m) => !m)}
            onDetails={showLog}
            replayable={replayable}
            onReplay={(a) => rewatch(a.ev)}
            inline={full}
          />
        }
        full={full}
        onExit={exit}
        title="Store simulator"
        panelOpen={panelOpen}
        onPanelOpen={setPanelOpen}
        gridClassName="grid-cols-1 gap-5 2xl:grid-cols-[minmax(0,1fr)_20rem]"
        toolbar={
          <Card className={full ? "p-1.5" : "p-3"}>
            {mode === "run" ? (
              <div className={cn("flex items-center gap-2", "[&>*]:shrink-0", full ? "flex-nowrap lg:flex-wrap" : "max-md:overflow-x-auto max-md:no-scrollbar md:flex-wrap")}>
                <Button
                  size="sm"
                  variant={paused ? "primary" : "secondary"}
                  icon={paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                  onClick={() => setPaused((p) => !p)}
                >
                  {paused ? "Play" : "Pause"}
                </Button>
                {!full && <FullscreenButton onClick={enter} className="max-md:-order-2" />}
                {viewControls}
                {show3d && <AngleCountPicker value={angleCount} onChange={setAngleCount} />}
                <Segmented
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
                <OptionsMenu>
                  <OptionRow label="Shoppers">
                    <input
                      type="range"
                      min={0}
                      max={40}
                      value={target}
                      onChange={(e) => setTarget(Number(e.target.value))}
                      className="w-28 accent-[var(--accent)]"
                      aria-label="Number of shoppers"
                    />
                    <span className="w-5 text-right text-subtle tabular-nums">{target}</span>
                  </OptionRow>
                  {show3d && <OptionSwitch label="Free move" on={free} onChange={setFree} />}
                  {show3d && free && <FreeMoveKeys />}
                  <OptionSwitch label="Heatmap" on={heat} onChange={setHeat} />
                  <OptionSwitch label="Detections" on={detections} onChange={setDetections} />
                  <OptionSwitch label="Camera views" on={cones} onChange={setCones} />
                  <OptionSwitch label="Random incidents" on={incidents} onChange={setIncidents} />
                  <OptionSwitch label="Alarm sound" on={!muted} onChange={(on) => setMuted(!on)} />
                  <ColourKey
                    items={[
                      { className: "bg-success/60", label: "In stock" },
                      { className: "bg-warning/70", label: "Low" },
                      { className: "bg-danger/70", label: "Out" },
                    ]}
                  />
                </OptionsMenu>
                <Button size="sm" onClick={() => stage(true)} title="Someone bags an item, then pays for it" className="max-md:-order-2 md:ml-auto">
                  Stage false alarm
                </Button>
                <Button size="sm" variant="danger" icon={<ShieldAlert className="size-3.5" />} onClick={() => stage(false)} title="Someone bags an item and leaves" className="max-md:-order-3">
                  Stage incident
                </Button>
              </div>
            ) : (
              <div className={cn("flex items-center gap-2", "[&>*]:shrink-0", full ? "flex-nowrap lg:flex-wrap" : "max-md:overflow-x-auto max-md:no-scrollbar md:flex-wrap")}>
                {!full && <FullscreenButton onClick={enter} className="max-md:-order-2" />}
                {viewControls}
                <Segmented
                  label="Tool"
                  value={tool}
                  onChange={setTool}
                  options={[
                    { value: "select", label: "Select & move", icon: <MousePointer2 className="size-3.5" /> },
                    { value: "shelf", label: "Add shelf", icon: <Square className="size-3.5" /> },
                    { value: "camera", label: "Add camera", icon: <Cctv className="size-3.5" /> },
                    { value: "kiosk", label: "Add kiosk", icon: <Tablet className="size-3.5" /> },
                  ]}
                />
                <p className={cn("text-xs text-subtle", !full && "max-md:order-1")}>
                  {tool === "shelf"
                    ? "Drag on the floor to draw a shelf."
                    : tool === "camera"
                      ? "Tap where the camera goes."
                      : tool === "kiosk"
                        ? "Tap an empty spot on the floor for the kiosk."
                        : ""}
                </p>
                <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={resetLayout} className="ml-auto">
                  Reset to default
                </Button>
              </div>
            )}
          </Card>
        }
        stage={
          <div className={cn(full ? "flex h-full flex-col gap-2" : "space-y-3")}>
          {notice && mode === "run" && (
            <p className="flex items-start justify-between gap-3 rounded-xl bg-accent/10 px-3 py-2 text-xs text-accent">
              {notice}
              <button type="button" onClick={() => setNotice(null)} className="-my-2 min-h-9 shrink-0 px-2 font-semibold">
                OK
              </button>
            </p>
          )}

          <div
            className={cn(
              "relative w-full overflow-hidden rounded-2xl bg-surface shadow-card",
              full ? "min-h-0 flex-1" : "h-[55svh] min-h-[300px] md:h-[min(64vh,680px)] md:min-h-[340px]",
              !show3d && "hidden",
            )}
          >
            <AngleGrid
              count={angleCount}
              options={angleOptions}
              angles={shownAngles}
              onAngle={(i, v) => {
                // Picked by hand: the views are the viewer's again.
                setAngles(shownAngles.map((a, n) => (n === i ? v : a)));
                sceneRef.current?.stopReplay();
                setIncident(null);
              }}
              views={() => sceneRef.current?.extra ?? null}
            >
            <div ref={host3dRef} className="absolute inset-0" role="img" aria-label="3D view of the simulated store with shoppers and camera views" />
            {alarm && mode === "run" && <AlertFrame cameras={tracking} level={alarm} />}
            <div className="absolute top-2 left-2 z-10 flex flex-wrap gap-1.5">
              {(
                [
                  { p: "overview", label: "Overview", icon: <MapIcon className="size-3.5" /> },
                  { p: "iso", label: "Isometric", icon: <Mountain className="size-3.5" /> },
                  { p: "follow", label: flaggedId === null ? "Follow a shopper" : "Follow flagged shopper", icon: <Footprints className="size-3.5" /> },
                ] as { p: Preset; label: string; icon: ReactNode }[]
              ).map((b) => (
                <button
                  key={b.p}
                  type="button"
                  onClick={() => sceneRef.current?.preset(b.p, simRef.current, flagged)}
                  aria-label={b.label}
                  className="pressable inline-flex min-h-9 items-center gap-1.5 rounded-full bg-elevated/90 px-3 text-xs font-medium text-fg shadow-sm ring-1 ring-border backdrop-blur"
                >
                  {b.icon}
                  <span className={cn(b.p === "follow" && "max-sm:hidden", angleCount !== "1" && "max-2xl:hidden")}>{b.label}</span>
                </button>
              ))}
            </div>
            {rewatchButton}
            {incident && angleCount === "2" && flaggedId !== null && (
              <p className={cn("pointer-events-none absolute bottom-12 left-2 z-30 rounded-full px-3 py-1.5 text-xs font-semibold shadow", alarm === "warning" ? "bg-[#ffb340] text-black" : "bg-danger text-white")}>
                Following #{flaggedId}
                {where}
              </p>
            )}
            {show3d && free && <FreeMoveOverlay get={() => sceneRef.current?.free ?? null} compact={angleCount !== "1"} />}
            </AngleGrid>
          </div>
          <FitBox full={full} ratio={layout.w / layout.h} className={cn(full && "min-h-0 flex-1", show3d && "hidden")}>
          <div ref={wrapRef} className="relative w-full overflow-hidden rounded-2xl bg-surface shadow-card">
            <canvas
              ref={canvasRef}
              className={cn("block w-full", mode === "draw" && "touch-none", mode === "draw" && (tool === "select" ? "cursor-default" : "cursor-crosshair"))}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => (dragRef.current = null)}
              onPointerLeave={() => setHover(null)}
              role="img"
              aria-label="Floor plan of the simulated store with shoppers and camera views"
            />
            {alarm && mode === "run" && <AlertFrame cameras={tracking} level={alarm} />}
            {rewatchButton}
            {hover && mode === "run" && (hoverShelf || hoverCamera || hoverKiosk) && (
              <div
                className="pointer-events-none absolute z-10 rounded-full bg-elevated px-3 py-1.5 text-xs font-medium whitespace-nowrap text-fg shadow-lg ring-1 ring-border"
                style={{ left: Math.max(4, Math.min(hover.px + 14, (hover.boxW ?? 400) - 180)), top: hover.py + 14 }}
              >
                {hoverKiosk
                  ? `${hoverKiosk.name} kiosk`
                  : hoverShelf
                    ? `${hoverShelf.label} · ${aisleName(layout, hoverShelf.aisle)}`
                    : `${hoverCamera?.name} camera`}
              </div>
            )}
          </div>
          </FitBox>
          {full && mode === "run" && selShelf && (
            <div className="flex shrink-0 items-center gap-2 rounded-2xl bg-surface px-3 py-1 text-xs shadow-card">
              <p className="min-w-0 flex-1 text-subtle max-sm:line-clamp-2 sm:truncate">
                <span className="font-semibold text-fg">
                  Shelf {selShelf.label} · {aislePlace(layout, selShelf.aisle)}
                </span>{" "}
                {selShelf.products.map((p) => `${p.name} ${(stats?.stock[p.id] ?? p.stock) || "out"}`).join(", ") || "Empty shelf"}
              </p>
              <button type="button" onClick={() => setSelected(null)} className="min-h-9 shrink-0 px-2 font-semibold text-accent">
                Close
              </button>
            </div>
          )}
          </div>
        }
        below={
          <>
          {heat && mode === "run" && (
            <div className="flex items-center gap-2 px-1 text-[12px] text-subtle">
              Less
              <span className="h-2 w-28 rounded-full" style={{ background: "linear-gradient(90deg, rgba(255,214,10,0.25), #ffae00, #ff1800)" }} />
              More
            </div>
          )}
          </>
        }
        panel={
        <aside className={cn("grid min-w-0 grid-cols-1 content-start items-start gap-4", !full && "md:grid-cols-2 2xl:grid-cols-1")}>
          {mode === "run" ? (
            <>
              <Card className="p-4">
                <label className="flex items-center gap-2 rounded-xl bg-fill px-3">
                  <Search className="size-4 shrink-0 text-subtle" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Find an item, e.g. batteries"
                    className="min-h-10 w-full bg-transparent text-sm text-fg outline-none placeholder:text-subtle"
                    aria-label="Find an item in the store"
                  />
                </label>
                {query.trim() && (
                  <ul className="mt-2">
                    {results.map(({ product }) => {
                      const info = index.products.get(product.id);
                      const n = stats?.stock[product.id] ?? product.stock;
                      return (
                        <li key={product.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setFoundId(product.id);
                              if (info) setSelected(info.shelf.id);
                            }}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 min-h-10 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-fill",
                              foundId === product.id && "bg-accent/10",
                            )}
                          >
                            <span className="truncate text-fg">{product.name}</span>
                            <span className={cn("shrink-0 text-xs", n === 0 ? "text-danger" : "text-subtle")}>
                              {info ? `${deptName(layout, info.aisle)} · ${aisleCode(layout, info.aisle)}` : ""}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                    {results.length === 0 && <li className="px-2 py-1.5 text-sm text-subtle">Nothing like that here.</li>}
                  </ul>
                )}
                {found && (
                  <div className="mt-2 flex items-center justify-between gap-2 text-xs text-subtle">
                    <label className="flex min-w-0 items-center gap-1.5">
                      <span className="shrink-0">{found.route ? "Route from" : "No way there from"}</span>
                      <select
                        value={from?.id ?? ""}
                        onChange={(e) => setFromId(e.target.value || null)}
                        className="min-h-8 min-w-0 rounded-lg bg-fill px-2 text-xs text-fg"
                      >
                        <option value="">the entrance doors</option>
                        {layout.kiosks.map((k) => (
                          <option key={k.id} value={k.id}>
                            the {k.name} kiosk
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="min-h-9 px-2 font-semibold text-accent"
                      onClick={() => {
                        setFoundId(null);
                        setQuery("");
                      }}
                    >
                      Clear
                    </button>
                  </div>
                )}
              </Card>
              {selKiosk && (
                <KioskCard kiosk={selKiosk} isStart={from?.id === selKiosk.id} onStart={() => setFromId(selKiosk.id)} onClose={() => setSelected(null)} />
              )}
              {selShelf && (
                <ShelfCard
                  shelf={selShelf}
                  layout={layout}
                  stock={stats?.stock}
                  highlight={foundId}
                  onClose={() => {
                    setSelected(null);
                    setFoundId(null);
                  }}
                />
              )}
              <div id="alert-log">
                <AlertLog
                  alerts={alerts}
                  onAck={(id) => setStatus(id, "acknowledged")}
                  onConfirm={(id) => setStatus(id, "confirmed")}
                  onDismiss={(id) => setStatus(id, "dismissed")}
                  onFocus={(a) => setFocusId(a.ev.id)}
                  replayable={replayable}
                  onReplay={(a) => rewatch(a.ev)}
                />
              </div>
              <NowCard stats={stats} layout={layout} />
              <AislesCard stats={stats} layout={layout} onClear={() => simRef.current?.clearHeat()} />
              <LowStockCard stats={stats} layout={layout} onRestock={() => simRef.current?.restockAll()} />
            </>
          ) : (
            <Card className="p-4">
              {selShelf ? (
                <ShelfEditor
                  key={selShelf.id}
                  shelf={selShelf}
                  layout={layout}
                  onChange={(patch) => updateShelf(selShelf.id, patch)}
                  onAisleRename={(aisle, name) =>
                    setLayout((l) => ({
                      ...l,
                      aisles: l.aisles.some((a) => a.id === aisle)
                        ? l.aisles.map((a) => (a.id === aisle ? { ...a, name } : a))
                        : [...l.aisles, { id: aisle, code: String(aisle), name, dept: "" }],
                    }))
                  }
                  onAddProduct={(name) => {
                    const taken = new Set(layout.shelves.flatMap((s) => s.products.map((p) => p.id)));
                    const p = { id: productSlug(name, taken), name, price: 0, max: 10, stock: 10 };
                    updateShelf(selShelf.id, { products: [...selShelf.products, p] });
                  }}
                  onRemoveProduct={(pid) => updateShelf(selShelf.id, { products: selShelf.products.filter((p) => p.id !== pid) })}
                  onDelete={deleteSelected}
                />
              ) : selKiosk ? (
                <KioskEditor key={selKiosk.id} kiosk={selKiosk} onChange={(patch) => updateKiosk(selKiosk.id, patch)} onDelete={deleteSelected} />
              ) : selCamera ? (
                <CameraEditor key={selCamera.id} camera={selCamera} onChange={(patch) => updateCamera(selCamera.id, patch)} onDelete={deleteSelected} />
              ) : (
                <div className="space-y-2 text-sm text-subtle">
                  <p className="font-semibold text-fg">Edit the floor plan</p>
                  <p>Select something to edit it, or drag to move it.</p>
                  <p>
                    {layout.shelves.length} shelves · {layout.cameras.length} cameras · {layout.kiosks.length} kiosks · {layout.aisles.length} aisles
                  </p>
                </div>
              )}
              <Button variant="primary" className="mt-4 w-full" onClick={() => setMode("run")} icon={<Play className="size-4" />}>
                Done, run it
              </Button>
            </Card>
          )}
        </aside>
        }
      />
    </>
  );
}

/** Over the store view during an open alert: an amber frame for a warning, a flashing red one when it is severe. */
function AlertFrame({ cameras, level }: { cameras: number; level: AlertLevel }) {
  if (level === "warning")
    return (
      <div className="pointer-events-none absolute inset-0 z-20" aria-hidden>
        <div className="absolute inset-0 rounded-2xl shadow-[inset_0_0_0_3px_#ffb340]" />
        <div className="absolute inset-x-0 bottom-3 flex justify-center px-3">
          <p className="rounded-full bg-[#ffb340] px-4 py-1.5 text-center text-xs font-semibold text-black shadow-lg sm:text-sm">
            Item put in a bag
            {cameras > 0 && <span className="font-normal max-sm:hidden"> · {cameras} cameras following</span>}
          </p>
        </div>
      </div>
    );
  return (
    <div className="pointer-events-none absolute inset-0 z-20" aria-hidden>
      <style>{`
        @keyframes alert-frame { 0%, 100% { box-shadow: inset 0 0 0 4px #ff1a1a, inset 0 0 60px rgba(255,26,26,0.55); } 50% { box-shadow: inset 0 0 0 2px #ff1a1a, inset 0 0 24px rgba(255,26,26,0.2); } }
        .alert-frame { animation: alert-frame 0.9s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .alert-frame { animation: none; box-shadow: inset 0 0 0 4px #ff1a1a; } }
      `}</style>
      <div className="alert-frame absolute inset-0 rounded-2xl" />
      <div className="absolute inset-x-0 bottom-3 flex justify-center px-3">
        <p className="rounded-full bg-[#d70015] px-4 py-1.5 text-center text-xs font-bold tracking-wide text-white shadow-lg sm:text-sm">
          LEAVING WITHOUT PAYING
          {cameras > 0 && <span className="font-medium text-white/85 max-sm:hidden"> · {cameras} cameras following</span>}
        </p>
      </div>
    </div>
  );
}

