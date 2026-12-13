/**
 * Store simulation. Pure TypeScript, no DOM: the same seed and the same
 * sequence of tick() calls always give the same result.
 */
import { aislePlace, type Camera, type Product, type Shelf, type StoreLayout } from "./layout";

export interface Cell {
  x: number;
  y: number;
}

/* ------------------------------------------------------------------ */
/* Random numbers                                                      */
/* ------------------------------------------------------------------ */

/** Small seeded generator (mulberry32). Returns numbers in [0, 1). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* Grid and path finding                                               */
/* ------------------------------------------------------------------ */

export interface Grid {
  w: number;
  h: number;
  /** 1 where nobody can walk: walls, shelves, counters, kiosks. */
  blocked: Uint8Array;
}

export function buildGrid(layout: StoreLayout): Grid {
  const { w, h } = layout;
  const blocked = new Uint8Array(w * h);
  const mark = (x: number, y: number) => {
    if (x >= 0 && y >= 0 && x < w && y < h) blocked[y * w + x] = 1;
  };
  for (let x = 0; x < w; x++) {
    mark(x, 0);
    mark(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    mark(0, y);
    mark(w - 1, y);
  }
  for (const d of layout.doors) for (let x = d.x; x < d.x + d.w; x++) if (x > 0 && x < w - 1) blocked[(h - 1) * w + x] = 0;
  for (const r of [...layout.shelves, ...layout.counters, ...(layout.fixtures ?? [])])
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) mark(x, y);
  for (const k of layout.kiosks) mark(k.x, k.y);
  return { w, h, blocked };
}

export function isFree(g: Grid, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < g.w && y < g.h && g.blocked[y * g.w + x] === 0;
}

/** Nearest walkable cell to (x, y), searching outwards. */
export function nearestFree(g: Grid, x: number, y: number): Cell | null {
  x = Math.max(0, Math.min(g.w - 1, x));
  y = Math.max(0, Math.min(g.h - 1, y));
  if (isFree(g, x, y)) return { x, y };
  for (let r = 1; r < Math.max(g.w, g.h); r++) {
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        if (isFree(g, x + dx, y + dy)) return { x: x + dx, y: y + dy };
      }
  }
  return null;
}

const DIRS = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
] as const;

/** A* over the grid, 8 directions, never cutting a corner. Returns cells from start to goal, or null. */
export function findPath(g: Grid, from: Cell, to: Cell): Cell[] | null {
  if (!isFree(g, to.x, to.y) || !isFree(g, from.x, from.y)) return null;
  const n = g.w * g.h;
  const start = from.y * g.w + from.x;
  const goal = to.y * g.w + to.x;
  if (start === goal) return [{ ...to }];
  const gScore = new Float32Array(n).fill(Infinity);
  const came = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  // Binary heap of [f, index].
  const heapF: number[] = [];
  const heapI: number[] = [];
  const push = (f: number, i: number) => {
    heapF.push(f);
    heapI.push(i);
    let c = heapF.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (heapF[p] <= heapF[c]) break;
      [heapF[p], heapF[c]] = [heapF[c], heapF[p]];
      [heapI[p], heapI[c]] = [heapI[c], heapI[p]];
      c = p;
    }
  };
  const pop = (): number => {
    const top = heapI[0];
    const lf = heapF.pop()!;
    const li = heapI.pop()!;
    if (heapF.length > 0) {
      heapF[0] = lf;
      heapI[0] = li;
      let c = 0;
      for (;;) {
        const l = 2 * c + 1;
        const r = l + 1;
        let m = c;
        if (l < heapF.length && heapF[l] < heapF[m]) m = l;
        if (r < heapF.length && heapF[r] < heapF[m]) m = r;
        if (m === c) break;
        [heapF[m], heapF[c]] = [heapF[c], heapF[m]];
        [heapI[m], heapI[c]] = [heapI[c], heapI[m]];
        c = m;
      }
    }
    return top;
  };
  const hfun = (i: number) => {
    const dx = Math.abs((i % g.w) - to.x);
    const dy = Math.abs(Math.floor(i / g.w) - to.y);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };
  gScore[start] = 0;
  push(hfun(start), start);
  while (heapI.length > 0) {
    const cur = pop();
    if (cur === goal) break;
    if (closed[cur]) continue;
    closed[cur] = 1;
    const cx = cur % g.w;
    const cy = Math.floor(cur / g.w);
    for (const [dx, dy, cost] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!isFree(g, nx, ny)) continue;
      if (dx !== 0 && dy !== 0 && (!isFree(g, cx + dx, cy) || !isFree(g, cx, cy + dy))) continue;
      const ni = ny * g.w + nx;
      if (closed[ni]) continue;
      const ng = gScore[cur] + cost;
      if (ng < gScore[ni]) {
        gScore[ni] = ng;
        came[ni] = cur;
        push(ng + hfun(ni), ni);
      }
    }
  }
  if (came[goal] === -1) return null;
  const out: Cell[] = [];
  for (let i = goal; i !== -1; i = came[i]) out.push({ x: i % g.w, y: Math.floor(i / g.w) });
  return out.reverse();
}

/** True when a body of radius r can walk the straight line from a to b (cell-centre coordinates). */
function clearLine(g: Grid, ax: number, ay: number, bx: number, by: number, r = 0.3): boolean {
  const len = Math.hypot(bx - ax, by - ay);
  const steps = Math.max(1, Math.ceil(len / 0.2));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    if (
      !isFree(g, Math.floor(x - r), Math.floor(y - r)) ||
      !isFree(g, Math.floor(x + r), Math.floor(y - r)) ||
      !isFree(g, Math.floor(x - r), Math.floor(y + r)) ||
      !isFree(g, Math.floor(x + r), Math.floor(y + r))
    )
      return false;
  }
  return true;
}

/** Drops the zig-zag of a grid path: keeps only the turns a person would actually make. Points are cell centres. */
export function smoothPath(g: Grid, cells: Cell[], fromX?: number, fromY?: number): { x: number; y: number }[] {
  const pts = cells.map((c) => ({ x: c.x + 0.5, y: c.y + 0.5 }));
  if (fromX !== undefined && fromY !== undefined) pts.unshift({ x: fromX, y: fromY });
  if (pts.length <= 2) return pts.slice(1);
  const out: { x: number; y: number }[] = [];
  let i = 0;
  while (i < pts.length - 1) {
    let j = pts.length - 1;
    while (j > i + 1 && !clearLine(g, pts[i].x, pts[i].y, pts[j].x, pts[j].y)) j--;
    out.push(pts[j]);
    i = j;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Cameras                                                             */
/* ------------------------------------------------------------------ */

/** Whether the camera's view cone contains the point. Ceiling cameras see over shelves. */
export function cameraSees(cam: Camera, px: number, py: number): boolean {
  const dx = px - cam.x;
  const dy = py - cam.y;
  const d2 = dx * dx + dy * dy;
  if (d2 > cam.range * cam.range) return false;
  if (d2 < 0.01) return true;
  let diff = (Math.atan2(dy, dx) * 180) / Math.PI - cam.angle;
  diff = ((((diff + 180) % 360) + 360) % 360) - 180;
  return Math.abs(diff) <= cam.fov / 2;
}

/** Where a camera points right now; differs from the layout while it follows someone. */
export interface Aim {
  angle: number;
  fov: number;
  range: number;
}

export function coveringCamera(cams: Camera[], px: number, py: number): Camera | null {
  for (const c of cams) if (cameraSees(c, px, py)) return c;
  return null;
}

/* ------------------------------------------------------------------ */
/* Layout analysis shared with the kiosk                               */
/* ------------------------------------------------------------------ */

export interface ProductInfo {
  product: Product;
  shelf: Shelf;
  aisle: number;
  section: number;
  /** The walkway cell where a shopper stands to take it. */
  access: Cell | null;
}

/** The walkway cell beside a shelf, level with the n-th of `count` products. */
export function accessCell(g: Grid, layout: StoreLayout, shelf: Shelf, index: number, count: number): Cell | null {
  const vertical = shelf.h >= shelf.w;
  const len = vertical ? shelf.h : shelf.w;
  const along = Math.min(len - 1, Math.floor(((index + 0.5) / Math.max(1, count)) * len));
  // Face the rest of the aisle when there is one, else the side with more room.
  const mates = layout.shelves.filter((s) => s.aisle === shelf.aisle && s.id !== shelf.id);
  const own = vertical ? shelf.x + shelf.w / 2 : shelf.y + shelf.h / 2;
  let prefer = 0;
  if (mates.length > 0) {
    const centre = mates.reduce((a, s) => a + (vertical ? s.x + s.w / 2 : s.y + s.h / 2), 0) / mates.length;
    prefer = centre > own ? 1 : centre < own ? -1 : 0;
  }
  const sideCell = (side: -1 | 1, off: number): Cell => {
    const a = (vertical ? shelf.y : shelf.x) + off;
    const b = side < 0 ? (vertical ? shelf.x - 1 : shelf.y - 1) : vertical ? shelf.x + shelf.w : shelf.y + shelf.h;
    return vertical ? { x: b, y: a } : { x: a, y: b };
  };
  const sides: (-1 | 1)[] = prefer > 0 ? [1, -1] : prefer < 0 ? [-1, 1] : [1, -1];
  if (prefer === 0) {
    const room = (side: -1 | 1) => {
      let n = 0;
      for (let o = 0; o < len; o++) {
        const c = sideCell(side, o);
        if (isFree(g, c.x, c.y)) n++;
      }
      return n;
    };
    if (room(-1) > room(1)) sides.reverse();
  }
  for (let d = 0; d < len; d++) {
    for (const side of sides) {
      for (const off of d === 0 ? [along] : [along - d, along + d]) {
        if (off < 0 || off >= len) continue;
        const c = sideCell(side, off);
        if (isFree(g, c.x, c.y) && c.y < g.h - 1) return c;
      }
    }
  }
  return null;
}

export function productIndex(layout: StoreLayout, g: Grid = buildGrid(layout)): Map<string, ProductInfo> {
  const out = new Map<string, ProductInfo>();
  for (const shelf of layout.shelves) {
    shelf.products.forEach((product, i) => {
      out.set(product.id, {
        product,
        shelf,
        aisle: shelf.aisle,
        section: i + 1,
        access: accessCell(g, layout, shelf, i, shelf.products.length),
      });
    });
  }
  return out;
}

/** Which aisle each walkable cell belongs to (-1 for none): cells within two steps of a shelf's long side. */
export function aisleMap(layout: StoreLayout, g: Grid): Int16Array {
  const map = new Int16Array(g.w * g.h).fill(-1);
  for (let y = 0; y < g.h; y++)
    for (let x = 0; x < g.w; x++) {
      if (!isFree(g, x, y)) continue;
      let best = 3;
      for (const s of layout.shelves) {
        const dx = Math.max(0, s.x - x, x - (s.x + s.w - 1));
        const dy = Math.max(0, s.y - y, y - (s.y + s.h - 1));
        // Only beside a shelf's long side, not past its ends (that's the cross aisle).
        if (s.h >= s.w ? dy > 0 : dx > 0) continue;
        const d = dx + dy;
        if (d < best) {
          best = d;
          map[y * g.w + x] = s.aisle;
        }
      }
    }
  return map;
}

export function doorCells(layout: StoreLayout, kind: "entrance" | "exit"): Cell[] {
  const out: Cell[] = [];
  for (const d of layout.doors)
    if (d.kind === kind) for (let x = d.x; x < d.x + d.w; x++) if (x > 0 && x < layout.w - 1) out.push({ x, y: layout.h - 1 });
  return out;
}

/* ------------------------------------------------------------------ */
/* Shoppers                                                            */
/* ------------------------------------------------------------------ */

type Task = { kind: "pick" | "conceal"; productId: string } | { kind: "checkout" } | { kind: "exit" };

export type Action = "walk" | "browse" | "conceal" | "queue" | "pay";

export interface Shopper {
  id: number;
  x: number;
  y: number;
  /** Fixed offset so people at the same spot don't draw on top of each other. */
  ox: number;
  oy: number;
  speed: number;
  hue: number;
  backpack: boolean;
  /** Will put an item in their bag; some pay for it after all (simulation truth; not shown to security). */
  concealer: boolean;
  /** The alert a camera raised about them, while it can still change. */
  alert: ConcealmentEvent | null;
  action: Action;
  wait: number;
  plan: Task[];
  path: { x: number; y: number }[];
  basket: string[];
  concealed: string[];
  lane: number;
  queuePos: number;
  aisle: number;
  /** Camera that sees this person right now, if any. */
  seenBy: string | null;
  seenWhileConcealing: string | null;
  done: boolean;
  /** What the cameras saw this person do, oldest first. */
  trail: Sighting[];
  /** Camera (or none) last written to the trail, and a change still too short to write down. */
  trailCam: string | null;
  trailChange: { cam: string | null; since: number } | null;
}

/** One thing a camera saw. "lost" is the gap when no camera has the person. */
export interface Sighting {
  kind: "view" | "take" | "bag" | "exitward" | "passed" | "exit" | "paid" | "left" | "lost";
  time: number;
  text: string;
  cameraName: string | null;
}

/** warning: an item went into a bag. severe: that person is about to leave, and hasn't paid. */
export type AlertLevel = "warning" | "severe";

export interface ConcealmentEvent {
  type: "concealment";
  /** Goes up when they near the exit unpaid. */
  level: AlertLevel;
  id: number;
  time: number;
  shopperId: number;
  aisle: number;
  productId: string;
  productName: string;
  x: number;
  y: number;
  cameraId: string;
  cameraName: string;
  /** What cameras saw, before and since; the sim keeps adding while the person is in the store. */
  trail: Sighting[];
}

export interface RestockEvent {
  type: "restock";
  time: number;
  productId: string;
  productName: string;
}

/** An alert that changed: it became severe, or the person paid and it is settled. */
export interface AlertUpdate {
  type: "severe" | "paid";
  alert: ConcealmentEvent;
}

export type SimEvent = ConcealmentEvent | AlertUpdate | RestockEvent;

export interface AisleStat {
  aisle: number;
  visits: number;
  /** Seconds of shopper time spent in the aisle. */
  dwell: number;
  /** People in the aisle right now. */
  now: number;
}

interface Lane {
  pay: Cell;
  spots: Cell[];
  queue: number[];
}

const STEP = 0.05;
/** Pan-tilt-zoom cameras: how fast they turn (degrees per second) and how far they can zoom. */
const PAN_SPEED = 75;
const MAX_ZOOM = 1.8;
const MIN_FOV = 18;
const RESTOCK_AFTER = 75;
/** How close to an exit (in cells, about 4 seconds' walk) someone who hasn't paid is about to leave. */
const LEAVING = 10;
/** Alert ids go on counting when an edited floor plan starts a new simulation. */
let nextAlert = 1;

export interface SimOptions {
  seed?: number;
  shoppers?: number;
  randomIncidents?: boolean;
  /** Stock to start from (product id to units), e.g. carried over from before an edit. */
  stock?: Record<string, number>;
}

export class StoreSim {
  readonly layout: StoreLayout;
  readonly grid: Grid;
  readonly products: Map<string, ProductInfo>;
  readonly cellAisle: Int16Array;
  /** Seconds of shopper presence per cell. */
  readonly heat: Float32Array;
  readonly stock = new Map<string, number>();
  shoppers: Shopper[] = [];
  time = 0;
  target: number;
  randomIncidents: boolean;
  served = 0;
  private rng: () => number;
  private nextId = 1;
  private spawnTimer = 0;
  private incidentTimer: number;
  private emptyFor = new Map<string, number>();
  private visits = new Map<number, number>();
  private dwell = new Map<number, number>();
  private lanes: Lane[] = [];
  private entrances: Cell[];
  private exits: Cell[];
  private pending: SimEvent[] = [];
  /** Camera id to where it points now. */
  readonly aims = new Map<string, Aim>();
  /** The layout's cameras as they point now: what coverage is judged with. */
  liveCameras: Camera[];
  /** Cameras that keep watching their doors during an alert, so the way out stays covered. */
  private holders: Set<string>;
  /** Shopper the cameras are following (an open alert), or null. */
  trackedId: number | null = null;

  constructor(layout: StoreLayout, opts: SimOptions = {}) {
    this.layout = layout;
    this.grid = buildGrid(layout);
    this.products = productIndex(layout, this.grid);
    this.cellAisle = aisleMap(layout, this.grid);
    this.heat = new Float32Array(layout.w * layout.h);
    this.rng = makeRng(opts.seed ?? 42);
    this.target = opts.shoppers ?? 12;
    this.randomIncidents = opts.randomIncidents ?? true;
    this.incidentTimer = this.range(240, 420);
    for (const [id, info] of this.products) {
      const carried = opts.stock?.[id];
      this.stock.set(id, carried === undefined ? info.product.stock : Math.max(0, Math.min(info.product.max, carried)));
    }
    this.entrances = doorCells(layout, "entrance");
    this.exits = doorCells(layout, "exit");
    if (this.exits.length === 0) this.exits = this.entrances;
    for (const c of layout.cameras) this.aims.set(c.id, { angle: c.angle, fov: c.fov, range: c.range });
    this.liveCameras = layout.cameras.map((c) => ({ ...c }));
    this.holders = new Set(layout.cameras.filter((c) => this.exits.some((d) => cameraSees(c, d.x + 0.5, d.y - 1.5))).map((c) => c.id));
    for (const c of layout.counters) {
      const midY = c.y + Math.floor(c.h / 2);
      let px = c.x + c.w;
      if (!isFree(this.grid, px, midY)) px = c.x - 1;
      if (!isFree(this.grid, px, midY)) continue;
      const spots: Cell[] = [{ x: px, y: midY }];
      for (let y = midY - 1; y > 0 && spots.length < 6 && isFree(this.grid, px, y); y--) spots.push({ x: px, y });
      this.lanes.push({ pay: spots[0], spots, queue: [] });
    }
  }

  private range(a: number, b: number): number {
    return a + (b - a) * this.rng();
  }

  private pick<T>(list: T[]): T {
    return list[Math.floor(this.rng() * list.length)];
  }

  /** Point the cameras at a shopper (null: back to their posts). */
  track(shopperId: number | null): void {
    this.trackedId = shopperId;
  }

  /** How serious the alert about the tracked shopper is. */
  get trackedLevel(): AlertLevel | null {
    return this.shoppers.find((s) => s.id === this.trackedId)?.alert?.level ?? null;
  }

  /** Cameras turned toward the tracked shopper right now. */
  trackingCameras(): string[] {
    if (this.trackedId === null) return [];
    return this.layout.cameras.filter((c) => !this.holders.has(c.id)).map((c) => c.id);
  }

  /** Every camera but the ones guarding the exits turns toward the tracked person and zooms in. */
  private aimCameras(dt: number): void {
    const s = this.trackedId === null ? undefined : this.shoppers.find((x) => x.id === this.trackedId);
    if (this.trackedId !== null && !s) this.trackedId = null;
    this.layout.cameras.forEach((c, i) => {
      const aim = this.aims.get(c.id)!;
      let want: Aim = c;
      if (s && !this.holders.has(c.id)) {
        const dx = s.x + s.ox - c.x;
        const dy = s.y + s.oy - c.y;
        const d = Math.hypot(dx, dy);
        const range = Math.min(c.range * MAX_ZOOM, Math.max(c.range, d + 2));
        want = { angle: (Math.atan2(dy, dx) * 180) / Math.PI, range, fov: Math.max(MIN_FOV, (c.fov * c.range) / range) };
      }
      const diff = ((((want.angle - aim.angle + 180) % 360) + 360) % 360) - 180;
      const turn = PAN_SPEED * dt;
      aim.angle += Math.abs(diff) <= turn ? diff : Math.sign(diff) * turn;
      const k = Math.min(1, dt * 2);
      aim.range += (want.range - aim.range) * k;
      aim.fov += (want.fov - aim.fov) * k;
      const live = this.liveCameras[i];
      live.angle = aim.angle;
      live.range = aim.range;
      live.fov = aim.fov;
    });
  }

  /** Events since the last call (alerts, restocks). */
  drainEvents(): SimEvent[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  /** Advance the simulation by dt seconds of store time. */
  tick(dt: number): void {
    let left = Math.min(dt, 5);
    while (left > 1e-9) {
      const step = Math.min(STEP, left);
      this.step(step);
      left -= step;
    }
  }

  private step(dt: number): void {
    this.time += dt;
    // Arrivals.
    this.spawnTimer -= dt;
    if (this.shoppers.length < this.target && this.spawnTimer <= 0 && this.entrances.length > 0) {
      this.spawn(false);
      this.spawnTimer = this.range(0.6, 2.2);
    }
    if (this.randomIncidents) {
      this.incidentTimer -= dt;
      if (this.incidentTimer <= 0) {
        this.incidentTimer = this.range(160, 320);
        if (!this.shoppers.some((s) => s.concealer && !s.done)) this.spawnConcealer(false, this.rng() < 0.5);
      }
    }
    for (const s of this.shoppers) this.update(s, dt);
    this.aimCameras(dt);
    this.shoppers = this.shoppers.filter((s) => !s.done);
    // Restock shelves that have been empty a while (a member of staff would).
    for (const [id, n] of this.stock) {
      if (n > 0) continue;
      const t = (this.emptyFor.get(id) ?? 0) + dt;
      if (t >= RESTOCK_AFTER) {
        const info = this.products.get(id)!;
        this.stock.set(id, info.product.max);
        this.emptyFor.delete(id);
        this.pending.push({ type: "restock", time: this.time, productId: id, productName: info.product.name });
      } else this.emptyFor.set(id, t);
    }
  }

  private makeShopper(concealer: boolean): Shopper {
    const door = this.pick(this.entrances);
    return {
      id: this.nextId++,
      x: door.x + 0.5,
      y: door.y + 0.5,
      ox: this.range(-0.22, 0.22),
      oy: this.range(-0.22, 0.22),
      speed: this.range(1.9, 2.8),
      hue: Math.floor(this.rng() * 360),
      backpack: concealer || this.rng() < 0.18,
      concealer,
      alert: null,
      action: "walk",
      wait: 0,
      plan: [],
      path: [],
      basket: [],
      concealed: [],
      lane: -1,
      queuePos: -1,
      aisle: -1,
      seenBy: null,
      seenWhileConcealing: null,
      done: false,
      trail: [],
      trailCam: null,
      trailChange: null,
    };
  }

  private reachable(): ProductInfo[] {
    return [...this.products.values()].filter((p) => p.access);
  }

  private spawn(concealer: boolean): Shopper | null {
    const s = this.makeShopper(concealer);
    const options = this.reachable();
    if (options.length === 0) return null;
    const n = 1 + Math.floor(this.rng() * 4);
    const chosen: ProductInfo[] = [];
    for (let i = 0; i < n * 3 && chosen.length < n; i++) {
      const p = this.pick(options);
      if (!chosen.includes(p)) chosen.push(p);
    }
    // Visit in a sensible order: always the nearest next.
    let cx = s.x;
    let cy = s.y;
    const ordered: ProductInfo[] = [];
    while (chosen.length) {
      let bi = 0;
      let bd = Infinity;
      chosen.forEach((p, i) => {
        const d = Math.hypot(p.access!.x - cx, p.access!.y - cy);
        if (d < bd) {
          bd = d;
          bi = i;
        }
      });
      const [p] = chosen.splice(bi, 1);
      ordered.push(p);
      cx = p.access!.x;
      cy = p.access!.y;
    }
    s.plan = [...ordered.map((p) => ({ kind: "pick" as const, productId: p.product.id })), { kind: "checkout" }, { kind: "exit" }];
    this.shoppers.push(s);
    this.startTask(s);
    return s;
  }

  /**
   * Send in a shopper with a backpack who will put an item in it, then head for the
   * exit, or to a checkout first if they pay. When staged for a demo, the item is one
   * a camera can see. Returns the shopper id.
   */
  spawnConcealer(staged = true, pays = false): number | null {
    let options = this.reachable().filter((p) => (this.stock.get(p.product.id) ?? 0) > 0);
    if (staged) {
      const seen = options.filter((p) => coveringCamera(this.layout.cameras, p.access!.x + 0.5, p.access!.y + 0.5));
      if (seen.length > 0) options = seen;
    }
    const small = options.filter((p) => p.product.small);
    if (small.length > 0) options = small;
    if (options.length === 0 || this.entrances.length === 0) return null;
    const target = this.pick(options);
    const s = this.makeShopper(true);
    s.speed = this.range(2.4, 2.9);
    s.plan = [{ kind: "conceal", productId: target.product.id }, ...(pays ? [{ kind: "checkout" as const }] : []), { kind: "exit" }];
    this.shoppers.push(s);
    this.startTask(s);
    return s.id;
  }

  private goTo(s: Shopper, cell: Cell): void {
    const here = nearestFree(this.grid, Math.floor(s.x), Math.floor(s.y));
    const cells = here ? findPath(this.grid, here, cell) : null;
    if (!cells) {
      // Nowhere to go: skip this task.
      if (s.lane >= 0) {
        const lane = this.lanes[s.lane];
        lane.queue = lane.queue.filter((id) => id !== s.id);
        s.lane = -1;
        s.queuePos = -1;
      }
      s.plan.shift();
      s.path = [];
      if (s.plan.length === 0) s.done = true;
      else this.startTask(s);
      return;
    }
    s.path = smoothPath(this.grid, cells, s.x, s.y);
    s.action = "walk";
    if (s.path.length === 0) this.arrive(s);
  }

  private startTask(s: Shopper): void {
    const t = s.plan[0];
    if (!t) {
      s.done = true;
      return;
    }
    if (t.kind === "pick" || t.kind === "conceal") {
      const info = this.products.get(t.productId);
      if (!info?.access) {
        s.plan.shift();
        this.startTask(s);
        return;
      }
      this.goTo(s, info.access);
    } else if (t.kind === "checkout") {
      if (s.basket.length + s.concealed.length === 0 || this.lanes.length === 0) {
        s.plan.shift();
        this.startTask(s);
        return;
      }
      let best = 0;
      this.lanes.forEach((l, i) => {
        if (l.queue.length < this.lanes[best].queue.length) best = i;
      });
      const lane = this.lanes[best];
      lane.queue.push(s.id);
      s.lane = best;
      s.queuePos = lane.queue.length - 1;
      this.goTo(s, lane.spots[Math.min(s.queuePos, lane.spots.length - 1)]);
    } else {
      const door = this.exits.reduce((a, b) => (Math.abs(b.x + 0.5 - s.x) < Math.abs(a.x + 0.5 - s.x) ? b : a));
      this.goTo(s, door);
    }
  }

  private arrive(s: Shopper): void {
    const t = s.plan[0];
    if (!t) {
      s.done = true;
      return;
    }
    if (t.kind === "pick") {
      s.action = "browse";
      s.wait = this.range(5, 15); // finding and choosing a product
    } else if (t.kind === "conceal") {
      s.action = "browse";
      s.wait = this.range(4, 8);
    } else if (t.kind === "checkout") {
      if (s.queuePos === 0) {
        s.action = "pay";
        s.wait = 20 + 4 * (s.basket.length + s.concealed.length); // scanning each item, then paying
      } else {
        s.action = "queue";
        s.wait = 0;
      }
    } else {
      s.done = true;
      if (s.alert?.level === "warning" && s.seenBy) this.escalate(s); // nobody saw them come up to the door
      const unpaid = s.concealed.map((id) => this.products.get(id)?.product.name ?? "the item");
      this.note(s, "left", unpaid.length > 0 ? `Left through the exit without paying for ${unpaid.join(", ")}` : "Left through the exit");
      if (!s.seenBy && s.trail[s.trail.length - 1]?.kind !== "lost")
        s.trail.push({ kind: "lost", time: s.trailChange?.since ?? this.time, text: "Out of camera view", cameraName: null });
    }
  }

  /** Write down something the person just did, if a camera has them in view. */
  private note(s: Shopper, kind: Sighting["kind"], text: string): void {
    const cam = s.seenBy ? this.layout.cameras.find((c) => c.id === s.seenBy) : null;
    if (cam) s.trail.push({ kind, time: this.time, text, cameraName: cam.name });
  }

  /** Coming into and out of camera view, and where a flagged person goes next. */
  private watch(s: Shopper): void {
    if (s.seenBy === s.trailCam) s.trailChange = null;
    else if (s.trailChange?.cam !== s.seenBy) s.trailChange = { cam: s.seenBy, since: this.time };
    else if (this.time - s.trailChange.since >= 1) {
      // Held for a second, so not just a step across the edge of a view.
      const cam = this.layout.cameras.find((c) => c.id === s.seenBy);
      const time = s.trailChange.since;
      if (cam) s.trail.push({ kind: "view", time, text: s.aisle >= 0 ? `Seen at ${aislePlace(this.layout, s.aisle)}` : "Seen", cameraName: cam.name });
      else s.trail.push({ kind: "lost", time, text: "Out of camera view", cameraName: null });
      s.trailCam = s.seenBy;
      s.trailChange = null;
    }
    if (s.concealed.length === 0 || !s.seenBy || s.action !== "walk") return;
    const has = (kind: Sighting["kind"]) => s.trail.some((n) => n.kind === kind);
    const tills = Math.max(0, ...this.layout.counters.map((c) => c.y + c.h));
    if (tills > 0 && s.y > tills && s.lane < 0) {
      if (!has("passed")) this.note(s, "passed", "Went past the checkouts without stopping to pay");
    }
    if (s.alert?.level === "warning" && s.lane < 0 && s.aisle < 0 && this.exits.some((d) => Math.hypot(d.x + 0.5 - s.x, d.y + 0.5 - s.y) <= LEAVING)) this.escalate(s);
    else if (s.plan[0]?.kind === "exit" && !has("exitward") && !has("passed")) {
      // Only once they have walked a few steps, so there is a direction to see.
      const bag = s.trail.findLast((n) => n.kind === "bag");
      if (bag && this.time - bag.time > 1.5) this.note(s, "exitward", "Walking toward the front of the store");
    }
  }

  /** Nearly out of the door with something they haven't paid for. */
  private escalate(s: Shopper): void {
    if (!s.alert) return;
    this.note(s, "exit", "Close to the exit and hasn't paid");
    s.alert.level = "severe";
    this.trackedId = s.id;
    this.pending.push({ type: "severe", alert: s.alert });
  }

  /** They paid for what was in the bag: nothing to see after all. */
  private settle(s: Shopper): void {
    const names = s.concealed.map((id) => this.products.get(id)?.product.name ?? "the item").join(", ");
    s.basket.push(...s.concealed);
    s.concealed = [];
    if (!s.alert) return;
    // From here on they are any other shopper, so the account ends with the payment.
    s.alert.trail = [...s.trail, { kind: "paid", time: this.time, text: `Paid for ${names} at the checkout`, cameraName: null }];
    this.pending.push({ type: "paid", alert: s.alert });
    s.alert = null;
    if (this.trackedId === s.id) this.trackedId = null;
  }

  private waitDone(s: Shopper): void {
    const t = s.plan[0];
    if (!t) return;
    if (t.kind === "pick") {
      const n = this.stock.get(t.productId) ?? 0;
      if (n > 0) {
        this.stock.set(t.productId, n - 1);
        s.basket.push(t.productId);
      }
      s.plan.shift();
      this.startTask(s);
    } else if (t.kind === "conceal") {
      if (s.action === "browse") {
        // Takes the item and puts it in the bag.
        s.action = "conceal";
        s.wait = 3;
        s.seenWhileConcealing = null;
        const taken = this.products.get(t.productId)!;
        this.note(s, "take", `Picked up ${taken.product.name} from shelf ${taken.shelf.label}`);
        return;
      }
      const n = this.stock.get(t.productId) ?? 0;
      if (n > 0) this.stock.set(t.productId, n - 1);
      s.concealed.push(t.productId);
      const cam = s.seenWhileConcealing ? this.layout.cameras.find((c) => c.id === s.seenWhileConcealing) : null;
      if (cam) {
        const info = this.products.get(t.productId)!;
        s.trail.push({ kind: "bag", time: this.time, text: `Put ${info.product.name} in their backpack, not in a basket`, cameraName: cam.name });
        // Start the account where this camera picked the person up.
        s.trail = s.trail.slice(Math.max(0, s.trail.findLastIndex((n) => n.kind === "view")));
        s.alert = {
          type: "concealment",
          level: "warning",
          id: nextAlert++,
          time: this.time,
          shopperId: s.id,
          aisle: info.aisle,
          productId: t.productId,
          productName: info.product.name,
          x: s.x,
          y: s.y,
          cameraId: cam.id,
          cameraName: cam.name,
          trail: s.trail,
        };
        this.pending.push(s.alert);
        // Every camera that can turns to follow them, unless someone else is about to leave unpaid.
        if (this.trackedLevel !== "severe") this.trackedId = s.id;
      }
      s.plan.shift();
      this.startTask(s);
    } else if (t.kind === "checkout") {
      this.served++;
      if (s.concealed.length > 0) this.settle(s);
      const lane = this.lanes[s.lane];
      lane.queue = lane.queue.filter((id) => id !== s.id);
      s.lane = -1;
      s.queuePos = -1;
      s.plan.shift();
      this.startTask(s);
    }
  }

  private update(s: Shopper, dt: number): void {
    // Keep checkout queues moving up.
    if (s.lane >= 0 && s.plan[0]?.kind === "checkout" && s.action !== "pay") {
      const lane = this.lanes[s.lane];
      const pos = lane.queue.indexOf(s.id);
      if (pos !== s.queuePos) {
        s.queuePos = pos;
        this.goTo(s, lane.spots[Math.min(pos, lane.spots.length - 1)]);
      }
    }
    if (s.action === "walk") {
      let move = s.speed * dt;
      while (move > 0 && s.path.length > 0) {
        const p = s.path[0];
        const dx = p.x - s.x;
        const dy = p.y - s.y;
        const d = Math.hypot(dx, dy);
        if (d <= move) {
          s.x = p.x;
          s.y = p.y;
          s.path.shift();
          move -= d;
        } else {
          s.x += (dx / d) * move;
          s.y += (dy / d) * move;
          move = 0;
        }
      }
      if (s.path.length === 0) this.arrive(s);
    } else if (s.action !== "queue") {
      s.wait -= dt;
      if (s.wait <= 0) this.waitDone(s);
    }
    // Analytics and camera coverage.
    const cx = Math.floor(s.x);
    const cy = Math.floor(s.y);
    if (cx >= 0 && cy >= 0 && cx < this.grid.w && cy < this.grid.h) {
      const ci = cy * this.grid.w + cx;
      this.heat[ci] += dt;
      const a = this.cellAisle[ci];
      if (a !== s.aisle) {
        if (a >= 0) this.visits.set(a, (this.visits.get(a) ?? 0) + 1);
        s.aisle = a;
      }
      if (a >= 0) this.dwell.set(a, (this.dwell.get(a) ?? 0) + dt);
    }
    s.seenBy = coveringCamera(this.liveCameras, s.x + s.ox, s.y + s.oy)?.id ?? null;
    if (s.action === "conceal" && s.seenBy && !s.seenWhileConcealing) s.seenWhileConcealing = s.seenBy;
    this.watch(s);
  }

  aisleStats(): AisleStat[] {
    const now = new Map<number, number>();
    for (const s of this.shoppers) if (s.aisle >= 0) now.set(s.aisle, (now.get(s.aisle) ?? 0) + 1);
    const ids = new Set(this.layout.shelves.map((s) => s.aisle));
    return [...ids]
      .sort((a, b) => a - b)
      .map((aisle) => ({ aisle, visits: this.visits.get(aisle) ?? 0, dwell: this.dwell.get(aisle) ?? 0, now: now.get(aisle) ?? 0 }));
  }

  /** Products at or below a quarter of a full shelf. */
  lowStock(): { info: ProductInfo; stock: number }[] {
    const out: { info: ProductInfo; stock: number }[] = [];
    for (const [id, info] of this.products) {
      const n = this.stock.get(id) ?? 0;
      if (n <= Math.floor(info.product.max / 4)) out.push({ info, stock: n });
    }
    return out.sort((a, b) => a.stock / a.info.product.max - b.stock / b.info.product.max);
  }

  restockAll(): void {
    for (const [id, info] of this.products) this.stock.set(id, info.product.max);
    this.emptyFor.clear();
  }

  clearHeat(): void {
    this.heat.fill(0);
    this.visits.clear();
    this.dwell.clear();
  }

  stockRecord(): Record<string, number> {
    return Object.fromEntries(this.stock);
  }
}

/** Store clock for a simulation time: the store opens at 9:00. */
export function clockLabel(seconds: number): string {
  const total = Math.floor(9 * 3600 + seconds);
  const h = Math.floor(total / 3600) % 24;
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
