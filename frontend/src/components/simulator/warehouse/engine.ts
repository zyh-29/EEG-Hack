/**
 * Runs the warehouse sim in the browser: animation loop, canvas, pointer
 * editing, saving the floor plan. React reads it through subscribe/getSnapshot.
 */

import { DOCKS, FLOOR_H, FLOOR_W, PRESET_LAYOUT, rackLabel, SKUS, YARD_H, ZONE_INFO, type Camera, type Layout, type Rack, type Zone } from "./catalog";
import { Warehouse3D, type Preset } from "./scene3d";
import { cameraHandle, drawScene, PAD, readPalette, WORLD_H, WORLD_W, type Palette, type View } from "./render";
import {
  applyLayout,
  canPlaceCamera,
  canPlaceRack,
  createRestockOrder,
  createSim,
  onOrder,
  rackRect,
  routeToSku,
  stockStatus,
  suggestedQty,
  tick,
  type LogEntry,
  type SimState,
} from "./sim";
import { darkQuery } from "@/lib/theme";

const STORAGE_KEY = "recall.simulator.warehouse.layout.v2";
const SNAPSHOT_MS = 250;

export type Mode = "run" | "draw";
export type ViewKind = "3d" | "2d";
export type Tool = "select" | "rack" | "shelf" | "camera";
export type Selection = { kind: "rack" | "camera"; id: string } | null;

export interface ItemView {
  sku: number;
  code: string;
  name: string;
  unit: string;
  bin: string | null;
  qty: number;
  max: number;
  reorder: number;
  status: "ok" | "low" | "out";
  onOrder: number;
  suggested: number;
  lastSeen: { cam: number; t: number; transit: boolean } | null;
  /** A camera currently sees its bin. */
  watched: boolean;
}

export interface TruckView {
  id: string;
  status: "enroute" | "waiting" | "docked" | "leaving";
  eta: number;
  dock: string | null;
  lines: number;
  units: number;
  left: number;
  restock: boolean;
}

export interface Snapshot {
  t: number;
  paused: boolean;
  speed: number;
  mode: Mode;
  tool: Tool;
  selection: Selection;
  selectionInfo: { kind: "rack"; label: string; zoneName: string; bays: number; dir: "h" | "v" } | { kind: "camera"; n: number; angle: number; fov: number; range: number } | null;
  items: ItemView[];
  trucks: TruckView[];
  log: LogEntry[];
  coverage: number;
  cameras: number;
  /** Every camera in the plan, for picking an angle. */
  cameraList: { id: string; n: number }[];
  racks: number;
  openOrders: number;
  busy: number;
  agents: number;
  selectedSku: number | null;
  route: { dock: string; meters: number } | null;
  showCones: boolean;
  showHidden: boolean;
  customLayout: boolean;
  /** 3D or 2D, as picked; Draw mode always shows 2D. */
  view: ViewKind;
  /** False if this browser can't do WebGL; then only 2D is offered. */
  webgl: boolean;
}

function isLayout(v: unknown): v is Layout {
  if (!v || typeof v !== "object") return false;
  const l = v as Layout;
  return (
    l.version === 2 &&
    Array.isArray(l.racks) &&
    Array.isArray(l.cameras) &&
    l.racks.every((r) => typeof r.id === "string" && (r.zone === "R" || r.zone === "P") && Number.isInteger(r.aisle) && Number.isInteger(r.x) && Number.isInteger(r.y) && Number.isInteger(r.bays) && (r.dir === "h" || r.dir === "v")) &&
    l.cameras.every((c) => typeof c.id === "string" && Number.isInteger(c.x) && Number.isInteger(c.y) && typeof c.angle === "number" && typeof c.n === "number")
  );
}

const clone = (l: Layout): Layout => JSON.parse(JSON.stringify(l)) as Layout;

function nextAisle(layout: Layout, zone: Zone): number {
  return Math.max(0, ...layout.racks.filter((r) => r.zone === zone).map((r) => r.aisle)) + 1;
}

export class WarehouseEngine {
  private sim: SimState | null = null;
  private layout: Layout = clone(PRESET_LAYOUT);
  private paused = false;
  private speed = 1; // real time; faster from the toolbar
  private mode: Mode = "run";
  private tool: Tool = "select";
  private selection: Selection = null;
  private selectedSku: number | null = null;
  private showCones = true;
  private showHidden = true;
  private invalid = false;
  private customLayout = false;
  private viewKind: ViewKind = "3d";
  private webgl = true;
  private r3d: Warehouse3D | null = null;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private view: View = { scale: 10, width: WORLD_W * 10, height: WORLD_H * 10 };
  private palette: Palette | null = null;
  private raf = 0;
  private last = 0;
  private lastEmit = 0;
  private snapshot: Snapshot | null = null;
  private listeners = new Set<() => void>();
  private drag: { kind: "rack" | "camera" | "turn"; id: string; dx: number; dy: number; orig: { x: number; y: number }; moved: boolean } | null = null;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = () => this.snapshot;

  /** Load the saved plan, start the sim and the animation loop. Returns a stop function. */
  start(): () => void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (isLayout(parsed)) {
        this.layout = parsed;
        this.customLayout = true;
      }
    } catch {
      // Unreadable saved plan: use the default one.
    }
    this.sim = createSim(clone(this.layout));
    // Dev only: lets headless screenshot scripts drive the camera.
    if (process.env.NODE_ENV === "development") (window as unknown as { __whEngine?: unknown }).__whEngine = this;
    this.emit();
    const onVisible = () => {
      this.last = 0; // don't jump ahead for the time the tab was hidden
      if (document.hidden) cancelAnimationFrame(this.raf);
      else this.loop();
    };
    document.addEventListener("visibilitychange", onVisible);
    const mq = darkQuery();
    const onScheme = () => {
      this.palette = null;
    };
    mq.addEventListener("change", onScheme);
    this.loop();
    return () => {
      cancelAnimationFrame(this.raf);
      document.removeEventListener("visibilitychange", onVisible);
      mq.removeEventListener("change", onScheme);
    };
  }

  /** Draw into this canvas and take pointer input from it. */
  attach(canvas: HTMLCanvasElement): () => void {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    const parent = canvas.parentElement!;
    const resize = () => {
      const width = parent.clientWidth;
      const scale = width / WORLD_W;
      const height = Math.round(scale * WORLD_H);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.height = `${height}px`;
      this.view = { scale, width, height };
      this.ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.draw();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(parent);
    resize();
    const down = (e: PointerEvent) => this.pointerDown(e);
    const move = (e: PointerEvent) => this.pointerMove(e);
    const up = (e: PointerEvent) => this.pointerUp(e);
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    return () => {
      ro.disconnect();
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      this.canvas = null;
      this.ctx = null;
    };
  }

  /** Render the 3D view into this element. Falls back to 2D if WebGL fails. */
  attach3d(host: HTMLElement): () => void {
    try {
      this.r3d = new Warehouse3D(host, (bay) => this.pickBay(bay));
    } catch {
      this.r3d = null;
      this.webgl = false;
      this.viewKind = "2d";
      this.emit();
      return () => {};
    }
    return () => {
      this.r3d?.dispose();
      this.r3d = null;
    };
  }

  /** The 3D scene's extra angles, once there is a scene. */
  extraViews = () => this.r3d?.views ?? null;
  freeMove = () => this.r3d?.free ?? null;

  private shows3d() {
    return this.viewKind === "3d" && this.mode === "run" && this.r3d != null;
  }

  private loop = () => {
    this.raf = requestAnimationFrame((now) => {
      const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
      this.last = now;
      if (this.sim && !this.paused && this.mode === "run") tick(this.sim, dt * this.speed);
      if (this.shows3d()) this.draw3d(dt);
      else this.draw();
      if (now - this.lastEmit > SNAPSHOT_MS) {
        this.lastEmit = now;
        if (!this.paused && this.mode === "run") this.emit();
      }
      this.loop();
    });
  };

  private draw3d(dt: number) {
    if (!this.sim || !this.r3d) return;
    const route = this.selectedSku != null ? routeToSku(this.sim, this.selectedSku) : null;
    try {
      this.r3d.frame(
        this.sim,
        { selectedSku: this.selectedSku, route: route?.path ?? null, showCones: this.showCones, showHidden: this.showHidden },
        dt,
      );
    } catch (err) {
      // Never let the 3D view take the whole simulator down: fall back to 2D.
      console.error("Warehouse 3D view failed; switching to 2D", err);
      this.r3d.dispose();
      this.r3d = null;
      this.webgl = false;
      this.viewKind = "2d";
      this.emit();
    }
  }

  private draw() {
    if (!this.ctx || !this.sim || !this.canvas) return;
    // Hidden (e.g. while the 3D view is showing): nothing to draw into.
    if (this.view.width <= 0 || this.view.height <= 0 || this.canvas.width === 0 || this.canvas.height === 0) return;
    if (!this.palette) this.palette = readPalette(this.canvas);
    const route = this.mode === "run" && this.selectedSku != null ? routeToSku(this.sim, this.selectedSku) : null;
    drawScene(this.ctx, this.sim, this.view, this.palette, {
      mode: this.mode,
      selectedSku: this.mode === "run" ? this.selectedSku : null,
      route: route?.path ?? null,
      selection: this.mode === "draw" ? this.selection : null,
      invalid: this.invalid,
      showCones: this.showCones,
      showHidden: this.showHidden,
      now: performance.now() / 1000,
    });
  }

  private emit() {
    const s = this.sim;
    if (!s) return;
    const items: ItemView[] = s.stock.map((st) => {
      const sku = SKUS[st.sku];
      const bay = st.bin ? s.geo.bays[s.geo.bayOfBin.get(st.bin) ?? -1] : undefined;
      return {
        sku: st.sku,
        code: sku.code,
        name: sku.name,
        unit: sku.unit,
        bin: st.bin,
        qty: st.qty,
        max: sku.max,
        reorder: sku.reorder,
        status: stockStatus(st),
        onOrder: onOrder(s, st.sku),
        suggested: suggestedQty(s, st),
        lastSeen: st.lastSeen ? { ...st.lastSeen } : null,
        watched: bay?.seenBy != null,
      };
    });
    const route = this.selectedSku != null ? routeToSku(s, this.selectedSku) : null;
    const sel = this.selection;
    let selectionInfo: Snapshot["selectionInfo"] = null;
    if (sel?.kind === "rack") {
      const r = this.layout.racks.find((x) => x.id === sel.id);
      if (r) selectionInfo = { kind: "rack", label: rackLabel(r), zoneName: ZONE_INFO[r.zone].name, bays: r.bays, dir: r.dir };
    } else if (sel?.kind === "camera") {
      const c = this.layout.cameras.find((x) => x.id === sel.id);
      if (c) selectionInfo = { kind: "camera", n: c.n, angle: c.angle, fov: c.fov, range: c.range };
    }
    this.snapshot = {
      t: s.t,
      paused: this.paused,
      speed: this.speed,
      mode: this.mode,
      tool: this.tool,
      selection: sel,
      selectionInfo,
      items,
      trucks: s.trucks.map((tr) => ({
        id: tr.id,
        status: tr.status,
        eta: tr.eta,
        dock: tr.dock != null ? DOCKS[tr.dock].label : null,
        lines: tr.lines.length,
        units: tr.lines.reduce((n, l) => n + l.qty, 0),
        left: tr.lines.reduce((n, l) => n + l.remaining, 0),
        restock: tr.restock,
      })),
      log: s.log.slice(0, 40),
      coverage: s.geo.coverage,
      cameras: this.layout.cameras.length,
      cameraList: this.layout.cameras.map((c) => ({ id: c.id, n: c.n })),
      racks: this.layout.racks.length,
      openOrders: s.orders.size,
      busy: s.agents.filter((a) => a.task).length,
      agents: s.agents.length,
      selectedSku: this.selectedSku,
      route: route ? { dock: route.dock.label, meters: route.meters } : null,
      showCones: this.showCones,
      showHidden: this.showHidden,
      customLayout: this.customLayout,
      view: this.webgl ? this.viewKind : "2d",
      webgl: this.webgl,
    };
    for (const fn of this.listeners) fn();
  }

  /* ---------- Controls ---------- */

  setPaused(p: boolean) {
    this.paused = p;
    this.emit();
  }

  setSpeed(x: number) {
    this.speed = x;
    this.emit();
  }

  setMode(m: Mode) {
    this.mode = m;
    this.selection = null;
    this.drag = null;
    this.invalid = false;
    this.emit();
  }

  setView(v: ViewKind) {
    this.viewKind = this.webgl ? v : "2d";
    this.emit();
  }

  /** Move the 3D camera to a preset view. */
  preset(p: Preset) {
    this.r3d?.preset(p);
  }

  /** A shelf bay was tapped in 3D: show what's in it. */
  private pickBay(index: number) {
    const bay = this.sim?.geo.bays[index];
    if (!this.sim || !bay) return;
    const st = this.sim.stock.find((x) => x.bin && bay.binIds.includes(x.bin));
    this.selectSku(st ? st.sku : null);
  }

  setTool(t: Tool) {
    this.tool = t;
    this.emit();
  }

  setShowCones(v: boolean) {
    this.showCones = v;
    this.emit();
  }

  setShowHidden(v: boolean) {
    this.showHidden = v;
    this.emit();
  }

  selectSku(sku: number | null) {
    this.selectedSku = sku;
    this.emit();
  }

  restock(lines: { sku: number; qty: number }[]) {
    if (!this.sim) return;
    createRestockOrder(this.sim, lines);
    this.emit();
  }

  /** Restart the clock and stock with the current plan. */
  restart() {
    this.sim = createSim(clone(this.layout));
    this.emit();
  }

  resetLayout() {
    this.layout = clone(PRESET_LAYOUT);
    this.customLayout = false;
    this.selection = null;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    if (this.sim) applyLayout(this.sim, clone(this.layout));
    this.emit();
  }

  deleteSelection() {
    const sel = this.selection;
    if (!sel) return;
    if (sel.kind === "rack") this.layout.racks = this.layout.racks.filter((r) => r.id !== sel.id);
    else this.layout.cameras = this.layout.cameras.filter((c) => c.id !== sel.id);
    this.selection = null;
    this.commit();
  }

  /** Turn the selected rack 90° or the selected camera by `deg`. */
  rotateSelection(deg = 45) {
    const sel = this.selection;
    if (!sel) return;
    if (sel.kind === "rack") {
      const r = this.layout.racks.find((x) => x.id === sel.id);
      if (!r) return;
      const turned: Rack = { ...r, dir: r.dir === "h" ? "v" : "h" };
      if (canPlaceRack(this.layout, turned, r.id)) Object.assign(r, turned);
    } else {
      const c = this.layout.cameras.find((x) => x.id === sel.id);
      if (!c) return;
      c.angle = (((c.angle + deg) % 360) + 360) % 360;
    }
    this.commit();
  }

  resizeRack(delta: number) {
    const sel = this.selection;
    if (sel?.kind !== "rack") return;
    const r = this.layout.racks.find((x) => x.id === sel.id);
    if (!r) return;
    const bigger: Rack = { ...r, bays: Math.max(1, Math.min(18, r.bays + delta)) };
    if (canPlaceRack(this.layout, bigger, r.id)) Object.assign(r, bigger);
    this.commit();
  }

  setCameraField(field: "fov" | "range", value: number) {
    const sel = this.selection;
    if (sel?.kind !== "camera") return;
    const c = this.layout.cameras.find((x) => x.id === sel.id);
    if (!c) return;
    c[field] = value;
    this.commit();
  }

  /** Plan changed: rebuild the sim's map and save. */
  private commit() {
    if (this.sim) applyLayout(this.sim, clone(this.layout));
    this.customLayout = true;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.layout));
    } catch {
      // storage full or blocked: the plan still works for this visit
    }
    this.emit();
  }

  /* ---------- Pointer ---------- */

  private toWorld(e: PointerEvent) {
    const rect = this.canvas!.getBoundingClientRect();
    return { x: (e.clientX - rect.left) / this.view.scale - PAD, y: (e.clientY - rect.top) / this.view.scale - PAD - YARD_H };
  }

  private hitCamera(x: number, y: number): Camera | undefined {
    let best: Camera | undefined;
    let bd = 1.1;
    for (const c of this.layout.cameras) {
      const d = Math.hypot(c.x + 0.5 - x, c.y + 0.5 - y);
      if (d < bd) {
        bd = d;
        best = c;
      }
    }
    return best;
  }

  private hitRack(x: number, y: number): Rack | undefined {
    return this.layout.racks.find((r) => {
      const rr = rackRect(r);
      return x >= rr.x - 0.2 && x <= rr.x + rr.w + 0.2 && y >= rr.y - 0.2 && y <= rr.y + rr.h + 0.2;
    });
  }

  private pointerDown(e: PointerEvent) {
    if (!this.sim || !this.canvas) return;
    const p = this.toWorld(e);
    if (this.mode === "run") {
      // Tap a shelf to see what's in it.
      const bay = this.sim.geo.bays.find((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y - 0.3 && p.y <= b.y + b.h + 0.3);
      if (!bay) return;
      const st = this.sim.stock.find((x) => x.bin && bay.binIds.includes(x.bin));
      this.selectSku(st ? st.sku : null);
      return;
    }
    // Turn handle of the selected camera
    if (this.selection?.kind === "camera") {
      const c = this.layout.cameras.find((x) => x.id === this.selection!.id);
      if (c) {
        const h = cameraHandle(c);
        if (Math.hypot(h.x - p.x, h.y - p.y) < 0.9) {
          this.drag = { kind: "turn", id: c.id, dx: 0, dy: 0, orig: { x: c.x, y: c.y }, moved: false };
          this.canvas.setPointerCapture(e.pointerId);
          return;
        }
      }
    }
    if (this.tool === "rack" || this.tool === "shelf") {
      const zone: Zone = this.tool === "rack" ? "R" : "P";
      const r: Rack = {
        id: `${zone.toLowerCase()}${Date.now().toString(36)}`,
        zone,
        aisle: nextAisle(this.layout, zone),
        x: Math.floor(p.x),
        y: Math.floor(p.y),
        bays: zone === "R" ? 6 : 4,
        dir: zone === "R" ? "h" : "v",
      };
      if (canPlaceRack(this.layout, r)) {
        this.layout.racks.push(r);
        this.selection = { kind: "rack", id: r.id };
        this.tool = "select";
        this.commit();
      }
      return;
    }
    if (this.tool === "camera") {
      const c: Camera = {
        id: `c${Date.now().toString(36)}`,
        n: Math.max(0, ...this.layout.cameras.map((x) => x.n)) + 1,
        x: Math.floor(p.x),
        y: Math.floor(p.y),
        angle: 0,
        fov: 70,
        range: 16,
      };
      if (canPlaceCamera(c)) {
        this.layout.cameras.push(c);
        this.selection = { kind: "camera", id: c.id };
        this.tool = "select";
        this.commit();
      }
      return;
    }
    const cam = this.hitCamera(p.x, p.y);
    if (cam) {
      this.selection = { kind: "camera", id: cam.id };
      this.drag = { kind: "camera", id: cam.id, dx: p.x - cam.x, dy: p.y - cam.y, orig: { x: cam.x, y: cam.y }, moved: false };
    } else {
      const rack = this.hitRack(p.x, p.y);
      if (rack) {
        this.selection = { kind: "rack", id: rack.id };
        this.drag = { kind: "rack", id: rack.id, dx: p.x - rack.x, dy: p.y - rack.y, orig: { x: rack.x, y: rack.y }, moved: false };
      } else {
        this.selection = null;
      }
    }
    if (this.drag) this.canvas.setPointerCapture(e.pointerId);
    this.emit();
  }

  private pointerMove(e: PointerEvent) {
    const d = this.drag;
    if (!d || !this.sim) return;
    const p = this.toWorld(e);
    if (d.kind === "turn") {
      const c = this.layout.cameras.find((x) => x.id === d.id);
      if (!c) return;
      const deg = (Math.atan2(p.y - (c.y + 0.5), p.x - (c.x + 0.5)) * 180) / Math.PI;
      const snapped = ((Math.round(deg / 15) * 15) % 360 + 360) % 360;
      if (snapped !== c.angle) {
        c.angle = snapped;
        d.moved = true;
        applyLayout(this.sim, clone(this.layout));
      }
      return;
    }
    const nx = Math.round(p.x - d.dx);
    const ny = Math.round(p.y - d.dy);
    if (d.kind === "camera") {
      const c = this.layout.cameras.find((x) => x.id === d.id);
      if (!c || (c.x === nx && c.y === ny)) return;
      if (!canPlaceCamera({ x: nx, y: ny })) return;
      c.x = nx;
      c.y = ny;
      d.moved = true;
      applyLayout(this.sim, clone(this.layout));
      return;
    }
    const r = this.layout.racks.find((x) => x.id === d.id);
    if (!r || (r.x === nx && r.y === ny)) return;
    const moved = { ...r, x: nx, y: ny };
    const rr = rackRect(moved);
    // Keep it on the floor even while it's in a bad spot.
    moved.x = Math.max(0, Math.min(FLOOR_W - rr.w, moved.x));
    moved.y = Math.max(0, Math.min(FLOOR_H - rr.h, moved.y));
    r.x = moved.x;
    r.y = moved.y;
    d.moved = true;
    this.invalid = !canPlaceRack(this.layout, r, r.id);
    // Only rebuild the map for spots it could really go, so stock doesn't shuffle mid-drag.
    if (!this.invalid) applyLayout(this.sim, clone(this.layout));
  }

  private pointerUp(e: PointerEvent) {
    const d = this.drag;
    this.drag = null;
    if (this.canvas?.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (!d) return;
    if (d.kind === "rack" && this.invalid) {
      const r = this.layout.racks.find((x) => x.id === d.id);
      if (r) {
        r.x = d.orig.x;
        r.y = d.orig.y;
      }
    }
    this.invalid = false;
    if (d.moved) this.commit();
    else this.emit();
  }
}

