"use client";

import { use, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { browser } from "react-dom";
import Link from "next/link";
import {
  Box,
  Cctv,
  Flame,
  Footprints,
  Map as MapIcon,
  Mountain,
  MousePointer2,
  Pause,
  PenLine,
  Play,
  RotateCcw,
  ScanSearch,
  Search,
  ShieldAlert,
  Square,
  Tablet,
  Volume2,
  VolumeX,
} from "lucide-react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/cn";
import { buildGrid, clockLabel, productIndex, StoreSim, type ConcealmentEvent } from "./engine";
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
  alertSnapshot,
  drawAlertMarker,
  drawFloor,
  drawRoute,
  drawShoppers,
  paintHeat,
  readTheme,
  sectionRect,
  type Theme,
} from "./render";
import {
  AislesCard,
  AccountNote,
  AlarmBanner,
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
import { useFullscreen } from "../shared/use-fullscreen";
import { StoreScene3D, type Preset } from "./render3d";
import { searchProducts } from "./search";
import { Siren } from "./siren";
import { routeFrom, startPoint } from "./wayfinding";
import { darkQuery } from "@/lib/theme";

type Mode = "run" | "draw";
type Tool = "select" | "shelf" | "camera" | "kiosk";
type Speed = "1" | "4" | "16";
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
  flagged: Set<number>;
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
  const [cones, setCones] = useState(true);
  const [incidents, setIncidents] = useState(true);
  const [muted, setMuted] = useState(false);
  const [soundReady, setSoundReady] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [hover, setHover] = useState<Hover | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [foundId, setFoundId] = useState<string | null>(null);
  /** Kiosk the route starts at; null for the entrance doors. */
  const [fromId, setFromId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<number | null>(null);

  const { full, enter, exit } = useFullscreen();
  const [angleCount, setAngleCount] = useState<AngleCount>("1");
  const [angles, setAngles] = useState<string[]>(["flagged", "cam:c3", "iso"]);
  /** Flagged shopper still in the store, or null. Only a camera detection flags anyone. */
  const [flaggedId, setFlaggedId] = useState<number | null>(null);
  const alarmOpen = alerts.some((a) => a.status === "active");
  const angleOptions = useMemo<AngleOption[]>(
    () => [
      { value: "flagged", label: flaggedId !== null ? `Flagged shopper #${flaggedId}` : alarmOpen ? "Flagged shopper gone · following another" : "No one flagged · following a shopper" },
      { value: "overview", label: "Overview" },
      { value: "iso", label: "Isometric" },
      { value: "back", label: "From the back" },
      { value: "front", label: "Entrance and checkouts" },
      { value: "follow", label: "Follow a shopper" },
      ...layout.cameras.map((c) => ({ value: `cam:${c.id}`, label: `${c.name} camera`, group: "Cameras" })),
    ],
    [layout.cameras, flaggedId, alarmOpen],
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
  const snapshotsRef = useRef(new Map<number, HTMLCanvasElement>());
  const onAlertRef = useRef<(e: ConcealmentEvent, snap: HTMLCanvasElement | null) => void>(() => undefined);

  const flagged = useMemo(
    () => new Set(alerts.filter((a) => a.status === "active").map((a) => a.ev.shopperId)),
    [alerts],
  );
  const focus = useMemo(() => {
    const active = alerts.filter((a) => a.status === "active");
    return (alerts.find((a) => a.ev.id === focusId) ?? active[active.length - 1])?.ev ?? null;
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
  const flaggedInPane = shownAngles.slice(0, Number(angleCount) - 1).includes("flagged");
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
      if (snap) snapshotsRef.current.set(ev.id, snap);
      let url: string | undefined;
      try {
        url = snap?.toDataURL("image/png");
      } catch {
        url = undefined;
      }
      setAlerts((list) => [...list, { ev, aisleCode: aisleCode(layout, ev.aisle), place: aislePlace(layout, ev.aisle), status: "active", snapshot: url, trail: [...ev.trail] }]);
      setNotice(null);
      setFocusId(null);
    };
  }, [layout]);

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
    if (alarmOpen && !muted && soundReady) siren.start();
    else siren.stop();
  }, [alarmOpen, muted, soundReady]);

  // Numbers for the side panel, a few times a second; stock for the kiosk every couple of seconds.
  useEffect(() => {
    let n = 0;
    const t = setInterval(() => {
      const sim = simRef.current;
      if (!sim || document.hidden) return;
      // The sim adds to an event's trail while the person is in the store.
      setAlerts((list) => (list.some((a) => a.trail.length !== a.ev.trail.length) ? list.map((a) => (a.trail.length !== a.ev.trail.length ? { ...a, trail: [...a.ev.trail] } : a)) : list));
      const stock = sim.stockRecord();
      setFlaggedId(sceneRef.current?.flaggedId ?? null);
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
  }, []);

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
        drawAlertMarker(ctx, f.x, f.y, cell, theme, now / 1000);
        const snap = snapshotsRef.current.get(f.id);
        if (snap) {
          const iw = Math.min(260, cssW * 0.36);
          const ih = (iw * 3) / 4;
          const ix = cssW - iw - 10;
          const iy = 10;
          ctx.save();
          ctx.strokeStyle = theme.danger;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(f.x * cell, f.y * cell);
          ctx.lineTo(ix + iw / 2, iy + ih);
          ctx.stroke();
          ctx.restore();
          ctx.fillStyle = theme.danger;
          ctx.fillRect(ix - 3, iy - 3, iw + 6, ih + 22);
          ctx.drawImage(snap, ix, iy, iw, ih);
          ctx.fillStyle = "#fff";
          ctx.font = "700 11px -apple-system, system-ui, sans-serif";
          ctx.textBaseline = "middle";
          ctx.textAlign = "left";
          ctx.fillText(`SNAPSHOT · person #${f.shopperId} · Aisle ${aisleCode(v.layout, f.aisle)}`, ix + 4, iy + ih + 9);
        }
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

  const stage = () => {
    void sirenRef.current?.unlock().then((ok) => ok && setSoundReady(true));
    const sim = simRef.current;
    if (mode !== "run" || !sim) return;
    if (paused) setPaused(false);
    const id = sim.spawnConcealer(true);
    const s = sim.shoppers.find((x) => x.id === id);
    const t = s?.plan[0];
    const info = t && t.kind === "conceal" ? sim.products.get(t.productId) : null;
    setNotice(
      info
        ? `Staged: person #${id} (backpack) is walking in and heading for ${aislePlace(layout, info.aisle)}. Watch the camera boxes.`
        : "Couldn't stage one: no camera covers a stocked shelf.",
    );
  };
  const setStatus = (id: number, status: Alert["status"]) => {
    setAlerts((list) => list.map((a) => (a.ev.id === id ? { ...a, status } : a)));
    setFocusId(null);
  };

  const selShelf = layout.shelves.find((s) => s.id === selected) ?? null;
  const selCamera = layout.cameras.find((c) => c.id === selected) ?? null;
  const selKiosk = layout.kiosks.find((k) => k.id === selected) ?? null;
  const hoverKiosk = hover?.kioskId ? layout.kiosks.find((k) => k.id === hover.kioskId) : null;
  const hoverShelf = hover?.shelfId ? layout.shelves.find((s) => s.id === hover.shelfId) : null;
  const hoverCamera = hover?.cameraId ? layout.cameras.find((c) => c.id === hover.cameraId) : null;

  const toggle = (on: boolean, set: (v: boolean) => void, label: string, icon: ReactNode) => (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => set(!on)}
      className={cn(
        "pressable inline-flex min-h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium",
        on ? "bg-accent/12 text-accent" : "bg-fill text-muted hover:text-fg",
      )}
    >
      {icon}
      {label}
    </button>
  );

  const noted = mode === "run" ? alerts.find((a) => a.status === "active" && a.ev === focus) : undefined;
  // The note sits at the bottom of the view that follows the person (or of the only view).
  const notePane = angleCount === "4" ? shownAngles.indexOf("flagged") + 1 : 3;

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
        description="Demo Superstore, a simulated big-box store running live in your browser: shoppers, CCTV coverage, aisle traffic, stock and concealment alerts. Nothing here is a real camera."
        back={{ href: "/simulator", label: "Simulator" }}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {viewControls}
            <Link
              href="/simulator/store/kiosk"
              target="_blank"
              className="pressable inline-flex min-h-9 items-center gap-1.5 rounded-full bg-fill px-4 text-xs font-medium text-fg"
            >
              <Tablet className="size-3.5" /> Kiosk
            </Link>
          </div>
        }
      />

      <SimFrame
        banner={
          <AlarmBanner
            alerts={alerts}
            muted={muted}
            soundBlocked={!soundReady}
            onAck={(id) => setStatus(id, "acknowledged")}
            onDismiss={(id) => setStatus(id, "dismissed")}
            onToggleMute={() => setMuted((m) => !m)}
            inline={full}
          />
        }
        full={full}
        onExit={exit}
        title="Store simulator"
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
                {full ? viewControls : <FullscreenButton onClick={enter} className="max-md:-order-2" />}
                {show3d && <AngleCountPicker value={angleCount} onChange={setAngleCount} />}
                <Segmented
                  label="Speed"
                  value={speed}
                  onChange={setSpeed}
                  options={[
                    { value: "1", label: "1×" },
                    { value: "4", label: "4×" },
                    { value: "16", label: "16×" },
                  ]}
                />
                <label className="flex min-h-9 items-center gap-2 rounded-full bg-fill px-3.5 text-xs text-muted">
                  Shoppers
                  <input
                    type="range"
                    min={0}
                    max={40}
                    value={target}
                    onChange={(e) => setTarget(Number(e.target.value))}
                    className="w-24 accent-[var(--accent)]"
                    aria-label="Number of shoppers"
                  />
                  <span className="w-5 text-fg tabular-nums">{target}</span>
                </label>
                {toggle(heat, setHeat, "Heatmap", <Flame className="size-3.5" />)}
                {toggle(detections, setDetections, "Detections", <ScanSearch className="size-3.5" />)}
                {toggle(cones, setCones, "Camera views", <Cctv className="size-3.5" />)}
                {toggle(incidents, setIncidents, "Random incidents", <ShieldAlert className="size-3.5" />)}
                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? "Unmute alarm" : "Mute alarm"}
                  aria-pressed={muted}
                  className="pressable inline-flex size-9 items-center justify-center rounded-full bg-fill text-muted hover:text-fg"
                >
                  {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
                </button>
                <Button size="sm" variant="danger" icon={<ShieldAlert className="size-3.5" />} onClick={stage} className="max-md:-order-1 md:ml-auto">
                  Stage a concealment
                </Button>
              </div>
            ) : (
              <div className={cn("flex items-center gap-2", "[&>*]:shrink-0", full ? "flex-nowrap lg:flex-wrap" : "max-md:overflow-x-auto max-md:no-scrollbar md:flex-wrap")}>
                {full ? viewControls : <FullscreenButton onClick={enter} className="max-md:-order-2" />}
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
                        : "Drag shelves, cameras and kiosks to move them. Delete key removes the selected one."}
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
              onAngle={(i, v) => setAngles(shownAngles.map((a, n) => (n === i ? v : a)))}
              views={() => sceneRef.current?.extra ?? null}
            >
            <div ref={host3dRef} className="absolute inset-0" role="img" aria-label="3D view of the simulated store with shoppers and camera views" />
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
                  <span className={cn(b.p === "follow" && "max-sm:hidden", angleCount !== "1" && "max-lg:hidden")}>{b.label}</span>
                </button>
              ))}
            </div>
            <p className={cn("pointer-events-none absolute bottom-2 left-3 z-10 text-[11px] text-subtle max-md:hidden", angleCount !== "1" && "hidden")}>
              Drag to turn · pinch or scroll to zoom · two fingers or right-drag to pan · tap a shelf or kiosk for details
            </p>
            </AngleGrid>
            {noted && (
              <div
                className={cn(
                  "pointer-events-none absolute z-10 p-2",
                  notePane % 2 === 1 ? "right-0" : "left-0",
                  notePane >= 2 ? "bottom-0" : "bottom-1/2",
                  angleCount === "1" ? "w-full sm:w-96" : angleCount === "2" ? "w-full landscape:w-1/2 md:w-1/2" : "w-1/2",
                )}
              >
                <AccountNote alert={noted} className="ml-auto max-w-96" />
              </div>
            )}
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
            {hover && mode === "run" && (hoverShelf || hoverCamera || hoverKiosk) && (
              <div
                className="pointer-events-none absolute z-10 w-56 rounded-xl bg-elevated p-3 text-xs shadow-lg ring-1 ring-border"
                style={{
                  left: Math.max(4, Math.min(hover.px + 14, (hover.boxW ?? 400) - 232)),
                  top: hover.py + 14,
                }}
              >
                {hoverKiosk ? (
                  <>
                    <p className="font-semibold text-fg">{hoverKiosk.name} kiosk</p>
                    <p className="text-subtle">Customers look up items here</p>
                  </>
                ) : hoverShelf ? (
                  <>
                    <p className="font-semibold text-fg">
                      Shelf {hoverShelf.label} · {aislePlace(layout, hoverShelf.aisle)}
                    </p>
                    <p className="text-subtle">{aisleName(layout, hoverShelf.aisle)}</p>
                    <ul className="mt-1.5 space-y-0.5">
                      {hoverShelf.products.map((p, i) => {
                        const n = stats?.stock[p.id] ?? p.stock;
                        return (
                          <li key={p.id} className={cn("flex justify-between gap-2", i === hover.section ? "font-semibold text-fg" : "text-muted")}>
                            <span className="truncate">{p.name}</span>
                            <span className={cn("tabular-nums", n === 0 && "text-danger")}>{n === 0 ? "out" : n}</span>
                          </li>
                        );
                      })}
                      {hoverShelf.products.length === 0 && <li className="text-subtle">Empty shelf</li>}
                    </ul>
                  </>
                ) : (
                  hoverCamera && (
                    <>
                      <p className="font-semibold text-fg">{hoverCamera.name} camera</p>
                      <p className="text-subtle">
                        {Math.round(hoverCamera.fov)}° view, sees {Math.round(hoverCamera.range / 2)} m
                      </p>
                    </>
                  )
                )}
              </div>
            )}
          </div>
          </FitBox>
          {noted && !show3d && <AccountNote alert={noted} className="shrink-0" />}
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
              Less time
              <span className="h-2 w-28 rounded-full" style={{ background: "linear-gradient(90deg, rgba(255,214,10,0.25), #ffae00, #ff1800)" }} />
              More time spent
            </div>
          )}
          <ul className="flex flex-wrap gap-x-4 gap-y-1.5 px-1 text-xs text-subtle">
            {[...layout.aisles]
              .filter((a) => layout.shelves.some((s) => s.aisle === a.id))
              .sort((a, b) => a.id - b.id)
              .map((a) => (
                <li key={a.id} className="flex items-center gap-1.5">
                  <span className="flex h-5 min-w-7 items-center justify-center rounded-full bg-accent px-1 text-[11px] font-bold text-white">{a.code}</span>
                  {a.name}
                </li>
              ))}
            <li className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-sm bg-success/40" /> stocked
              <span className="ml-1.5 size-2.5 rounded-sm bg-warning/50" /> low
              <span className="ml-1.5 size-2.5 rounded-sm bg-danger/60" /> out
            </li>
          </ul>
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
              <NowCard stats={stats} layout={layout} />
              <AlertLog
                alerts={alerts}
                onAck={(id) => setStatus(id, "acknowledged")}
                onDismiss={(id) => setStatus(id, "dismissed")}
                onFocus={(a) => setFocusId(a.ev.id)}
              />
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
                  <p>Select a shelf to name its aisle and products, a camera to aim it, or a kiosk to name and turn it. Everything snaps to the grid.</p>
                  <p>
                    {layout.shelves.length} shelves · {layout.cameras.length} cameras · {layout.kiosks.length} kiosks · {layout.aisles.length} aisles
                  </p>
                  <p>Changes save on this device. The kiosks use the same plan.</p>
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
