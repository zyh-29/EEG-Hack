/**
 * Warehouse simulation. Pure TypeScript: no DOM, no clocks, no Math.random.
 * The same seed, layout and sequence of tick(dt) calls always give the same result.
 *
 * World units are metres; one grid cell is one metre, cell (x, y) spans
 * [x, x+1) × [y, y+1). y grows downwards: receiving docks on the top wall,
 * shipping docks on the bottom wall.
 */

import {
  BAY_W,
  DOCKS,
  FURNITURE,
  FLOOR_H,
  FLOOR_W,
  CHARGERS,
  PACK_Y,
  SKUS,
  ZONE_INFO,
  bayLetter,
  rackLabel,
  type Camera,
  type Dock,
  type Layout,
  type Rack,
  type Sku,
} from "./catalog";

export interface Pt {
  x: number;
  y: number;
}

/* ---------- Geometry derived from a layout ---------- */

export interface Bin {
  id: string;
  rack: number;
  bay: number;
  level: number;
}

export interface Bay {
  rack: number;
  bay: number;
  /** World rectangle. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Floor cell a worker stands in to reach it; null if boxed in. */
  access: Pt | null;
  /** Point just in front of the shelf face, what a camera has to see. */
  face: Pt;
  /** Number of the first camera that sees its face, or null. */
  seenBy: number | null;
  binIds: string[];
}

export interface Geometry {
  /** 1 where a rack stands: blocks the view and the way. */
  blocked: Uint8Array;
  /** 1 where nobody can walk: racks, and low things like pack tables that cameras see over. */
  solid: Uint8Array;
  bays: Bay[];
  /** bin id -> index into bays */
  bayOfBin: Map<string, number>;
  /** All bin ids in a stable order. */
  binIds: string[];
  /** camera id -> polygon [x0, y0, x1, y1, ...] of what it can see. */
  cones: Map<string, number[]>;
  coverage: number;
  pathCache: Map<string, Pt[] | null>;
}

export function rackCells(r: Rack): Pt[] {
  const out: Pt[] = [];
  const len = r.bays * BAY_W;
  for (let i = 0; i < len; i++) out.push(r.dir === "h" ? { x: r.x + i, y: r.y } : { x: r.x, y: r.y + i });
  return out;
}

export function rackRect(r: Rack) {
  const len = r.bays * BAY_W;
  return r.dir === "h" ? { x: r.x, y: r.y, w: len, h: 1 } : { x: r.x, y: r.y, w: 1, h: len };
}

/** Racks must stay inside the walls, clear of the dock staging rows, and not overlap. */
export function canPlaceRack(layout: Layout, rack: Rack, ignoreId?: string): boolean {
  const rr = rackRect(rack);
  if (rack.bays < 1 || rr.x < 1 || rr.y < 2 || rr.x + rr.w > FLOOR_W - 1 || rr.y + rr.h > FLOOR_H - 3) return false;
  for (const o of layout.racks) {
    if (o.id === ignoreId) continue;
    const q = rackRect(o);
    if (rr.x < q.x + q.w && rr.x + rr.w > q.x && rr.y < q.y + q.h && rr.y + rr.h > q.y) return false;
  }
  return true;
}

export function canPlaceCamera(c: Pt): boolean {
  return c.x >= 0 && c.y >= 0 && c.x < FLOOR_W && c.y < FLOOR_H;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
/** Zone-aisle-bay-level, e.g. R-07-B-3. */
export const binId = (r: Rack, bay: number, level: number) => `${rackLabel(r)}-${bayLetter(bay)}-${level}`;

function isBlocked(blocked: Uint8Array, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= FLOOR_W || y >= FLOOR_H) return true;
  return blocked[y * FLOOR_W + x] === 1;
}

/** Can a camera at `cam` see world point p? Racks block the view; the camera's own cell doesn't. */
export function cameraSees(blocked: Uint8Array, cam: Camera, px: number, py: number): boolean {
  const cx = cam.x + 0.5;
  const cy = cam.y + 0.5;
  const dx = px - cx;
  const dy = py - cy;
  const dist = Math.hypot(dx, dy);
  if (dist > cam.range) return false;
  if (dist > 0.3) {
    let diff = (Math.atan2(dy, dx) * 180) / Math.PI - cam.angle;
    diff = ((((diff + 180) % 360) + 360) % 360) - 180;
    if (Math.abs(diff) > cam.fov / 2) return false;
  }
  const steps = Math.ceil(dist / 0.2);
  for (let i = 1; i < steps; i++) {
    const x = cx + (dx * i) / steps;
    const y = cy + (dy * i) / steps;
    const gx = Math.floor(x);
    const gy = Math.floor(y);
    if (gx === cam.x && gy === cam.y) continue;
    if (isBlocked(blocked, gx, gy)) return false;
  }
  return true;
}

function conePolygon(blocked: Uint8Array, cam: Camera): number[] {
  const cx = cam.x + 0.5;
  const cy = cam.y + 0.5;
  const pts = [cx, cy];
  const n = Math.max(8, Math.round(cam.fov / 1.5));
  for (let i = 0; i <= n; i++) {
    const a = ((cam.angle - cam.fov / 2 + (cam.fov * i) / n) * Math.PI) / 180;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    let d = 0;
    while (d < cam.range) {
      const nd = Math.min(cam.range, d + 0.1);
      const x = cx + ux * nd;
      const y = cy + uy * nd;
      const gx = Math.floor(x);
      const gy = Math.floor(y);
      if (!(gx === cam.x && gy === cam.y) && isBlocked(blocked, gx, gy)) break;
      d = nd;
    }
    pts.push(cx + ux * d, cy + uy * d);
  }
  return pts;
}

export function buildGeometry(layout: Layout): Geometry {
  const blocked = new Uint8Array(FLOOR_W * FLOOR_H);
  for (const r of layout.racks) {
    for (const c of rackCells(r)) {
      if (c.x >= 0 && c.y >= 0 && c.x < FLOOR_W && c.y < FLOOR_H) blocked[c.y * FLOOR_W + c.x] = 1;
    }
  }
  const solid = blocked.slice();
  for (const f of FURNITURE) {
    for (let y = Math.floor(f.y); y < f.y + f.h; y++) for (let x = Math.floor(f.x); x < f.x + f.w; x++) solid[y * FLOOR_W + x] = 1;
  }
  const bays: Bay[] = [];
  const bayOfBin = new Map<string, number>();
  const binIds: string[] = [];
  layout.racks.forEach((r, ri) => {
    for (let b = 0; b < r.bays; b++) {
      const x = r.dir === "h" ? r.x + b * BAY_W : r.x;
      const y = r.dir === "h" ? r.y : r.y + b * BAY_W;
      const w = r.dir === "h" ? BAY_W : 1;
      const h = r.dir === "h" ? 1 : BAY_W;
      // Stand in front of the bay: above/below a horizontal rack, left/right of a vertical one.
      const candidates: Pt[] =
        r.dir === "h"
          ? [{ x: x + 1, y: y - 1 }, { x: x + 1, y: y + 1 }, { x, y: y - 1 }, { x, y: y + 1 }]
          : [{ x: x - 1, y: y + 1 }, { x: x + 1, y: y + 1 }, { x: x - 1, y }, { x: x + 1, y }];
      const access = candidates.find((c) => !isBlocked(solid, c.x, c.y)) ?? null;
      const cx = x + w / 2;
      const cy = y + h / 2;
      let face: Pt = { x: cx, y: cy };
      if (access) {
        const ax = access.x + 0.5;
        const ay = access.y + 0.5;
        face = r.dir === "h" ? { x: cx, y: ay < cy ? y - 0.08 : y + h + 0.08 } : { x: ax < cx ? x - 0.08 : x + w + 0.08, y: cy };
      }
      const ids: string[] = [];
      for (let l = 1; l <= ZONE_INFO[r.zone].levels; l++) {
        const id = binId(r, b, l);
        ids.push(id);
        binIds.push(id);
        bayOfBin.set(id, bays.length);
      }
      bays.push({ rack: ri, bay: b, x, y, w, h, access, face, seenBy: null, binIds: ids });
    }
  });
  let seen = 0;
  for (const bay of bays) {
    if (!bay.access) continue;
    const cam = layout.cameras.find((c) => cameraSees(blocked, c, bay.face.x, bay.face.y));
    bay.seenBy = cam ? cam.n : null;
    if (cam) seen++;
  }
  const cones = new Map<string, number[]>();
  for (const c of layout.cameras) cones.set(c.id, conePolygon(blocked, c));
  return {
    blocked,
    solid,
    bays,
    bayOfBin,
    binIds,
    cones,
    coverage: bays.length ? seen / bays.length : 0,
    pathCache: new Map(),
  };
}

/** Number of the first camera that sees world point p, or null. */
export function seenByCamera(layout: Layout, geo: Geometry, x: number, y: number): number | null {
  for (const c of layout.cameras) if (cameraSees(geo.blocked, c, x, y)) return c.n;
  return null;
}

/* ---------- Path finding (A* on the grid, 8 directions, no corner cutting) ---------- */

function lineWalkable(blocked: Uint8Array, a: Pt, b: Pt): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const steps = Math.ceil(Math.hypot(dx, dy) / 0.2);
  for (let i = 1; i < steps; i++) {
    const x = a.x + (dx * i) / steps;
    const y = a.y + (dy * i) / steps;
    // Keep a little clearance from racks and tables.
    for (const [ox, oy] of [[0.3, 0.3], [-0.3, 0.3], [0.3, -0.3], [-0.3, -0.3]]) {
      if (isBlocked(blocked, Math.floor(x + ox), Math.floor(y + oy))) return false;
    }
  }
  return true;
}

/** Shortest walkable route between two floor cells, as world points through cell centres.
 * `avoid`: more cells to go around (where others stand); such routes aren't cached. */
export function findPath(geo: Geometry, from: Pt, to: Pt, avoid?: Uint8Array): Pt[] | null {
  const key = `${from.x},${from.y}>${to.x},${to.y}`;
  const cache = avoid ? new Map<string, Pt[] | null>() : geo.pathCache;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  if (isBlocked(geo.solid, from.x, from.y) || isBlocked(geo.solid, to.x, to.y)) {
    cache.set(key, null);
    return null;
  }
  let blocked = geo.solid;
  if (avoid) {
    blocked = geo.solid.map((v, i) => v | avoid[i]);
    blocked[from.y * FLOOR_W + from.x] = 0;
    blocked[to.y * FLOOR_W + to.x] = 0;
  }
  const N = FLOOR_W * FLOOR_H;
  const g = new Float32Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const start = from.y * FLOOR_W + from.x;
  const goal = to.y * FLOOR_W + to.x;
  const h = (i: number) => {
    const dx = Math.abs((i % FLOOR_W) - to.x);
    const dy = Math.abs(Math.floor(i / FLOOR_W) - to.y);
    return Math.max(dx, dy) + 0.4142 * Math.min(dx, dy);
  };
  // Small binary heap of [f, index].
  const heap: number[][] = [];
  const push = (f: number, i: number) => {
    heap.push([f, i]);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heap[p][0] <= heap[k][0]) break;
      [heap[p], heap[k]] = [heap[k], heap[p]];
      k = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        const r = l + 1;
        let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]];
        k = m;
      }
    }
    return top;
  };
  g[start] = 0;
  push(h(start), start);
  let found = false;
  while (heap.length) {
    const [, i] = pop();
    if (closed[i]) continue;
    closed[i] = 1;
    if (i === goal) {
      found = true;
      break;
    }
    const x = i % FLOOR_W;
    const y = Math.floor(i / FLOOR_W);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (isBlocked(blocked, nx, ny)) continue;
        if (dx && dy && (isBlocked(blocked, x + dx, y) || isBlocked(blocked, x, y + dy))) continue;
        const j = ny * FLOOR_W + nx;
        if (closed[j]) continue;
        const ng = g[i] + (dx && dy ? 1.4142 : 1);
        if (ng < g[j]) {
          g[j] = ng;
          prev[j] = i;
          push(ng + h(j), j);
        }
      }
    }
  }
  if (!found) {
    cache.set(key, null);
    return null;
  }
  const cells: Pt[] = [];
  for (let i = goal; i !== -1; i = prev[i]) cells.push({ x: (i % FLOOR_W) + 0.5, y: Math.floor(i / FLOOR_W) + 0.5 });
  cells.reverse();
  // Pull the string tight so routes don't zig-zag along the grid.
  const out: Pt[] = [cells[0]];
  let i = 0;
  while (i < cells.length - 1) {
    let j = cells.length - 1;
    while (j > i + 1 && !lineWalkable(blocked, cells[i], cells[j])) j--;
    out.push(cells[j]);
    i = j;
  }
  cache.set(key, out);
  return out;
}

export function pathLength(p: Pt[]): number {
  let d = 0;
  for (let i = 1; i < p.length; i++) d += Math.hypot(p[i].x - p[i - 1].x, p[i].y - p[i - 1].y);
  return d;
}

/** The floor cell in front of a dock door. */
export function dockAccess(d: Dock): Pt {
  return { x: d.x + Math.floor(d.width / 2), y: d.kind === "in" ? 1 : FLOOR_H - 2 };
}

/** Where a picker drops an order at the pack-and-ship station, in line with its shipping dock. */
export function packAccess(d: Dock): Pt {
  return { x: d.x + Math.floor(d.width / 2), y: PACK_Y };
}

/* ---------- Simulation state ---------- */

export interface Stock {
  sku: number;
  bin: string | null;
  qty: number;
  /** When a camera last saw it, and which one; null if never. */
  lastSeen: { cam: number; t: number; transit: boolean } | null;
}

export interface Task {
  id: number;
  kind: "pick" | "putaway";
  sku: number;
  qty: number;
  heavy: boolean;
  orderId?: number;
  truckId?: string;
  dock: number;
}

export type Phase = "idle" | "toSource" | "load" | "toDest" | "unload" | "home";

export interface Agent {
  id: number;
  kind: "person" | "forklift";
  x: number;
  y: number;
  heading: number;
  home: Pt;
  speed: number;
  task: Task | null;
  phase: Phase;
  timer: number;
  path: Pt[];
  pathI: number;
  carrying: number;
  /** Seconds spent waiting for someone in the way. */
  waited: number;
}

export interface TruckLine {
  sku: number;
  qty: number;
  /** Not yet put away. */
  remaining: number;
}

export interface Truck {
  id: string;
  lines: TruckLine[];
  eta: number;
  status: "enroute" | "waiting" | "docked" | "leaving";
  dock: number | null;
  tripsLeft: number;
  leaveAt: number;
  restock: boolean;
}

export interface Order {
  id: number;
  lines: number;
  done: number;
  short: boolean;
  dock: number;
}

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

export interface LogEntry {
  id: number;
  t: number;
  text: string;
  tone: Tone;
}

export interface SimState {
  /** Seconds since midnight of day 1. */
  t: number;
  rng: number;
  layout: Layout;
  geo: Geometry;
  stock: Stock[];
  agents: Agent[];
  tasks: Task[];
  trucks: Truck[];
  orders: Map<number, Order>;
  nextOrderAt: number;
  nextOrderId: number;
  nextTaskId: number;
  nextTruck: number;
  nextLog: number;
  seenClock: number;
  /** Real seconds of sim time not yet simulated (less than one step). */
  carry: number;
  log: LogEntry[];
}

const STEP = 0.1;
const START_T = 8 * 3600;
/** Sim seconds between outbound orders, on average. */
const ORDER_EVERY = 20;
/** Sim seconds from "create restock order" to the truck at the dock. */
export const LEAD_TIME = 150;
const LOG_MAX = 60;

function rand(s: SimState): number {
  s.rng = (s.rng + 0x6d2b79f5) | 0;
  let t = s.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const randInt = (s: SimState, a: number, b: number) => a + Math.floor(rand(s) * (b - a + 1));

function shuffled<T>(s: SimState, arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand(s) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function log(s: SimState, text: string, tone: Tone = "neutral") {
  s.log.unshift({ id: s.nextLog++, t: s.t, text, tone });
  if (s.log.length > LOG_MAX) s.log.length = LOG_MAX;
}

export function formatClock(t: number): string {
  const sec = Math.floor(t) % 86400;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${pad2(h)}:${pad2(m)}:${pad2(sec % 60)}`;
}

export function stockStatus(st: Stock): "ok" | "low" | "out" {
  if (st.qty <= 0) return "out";
  return st.qty <= SKUS[st.sku].reorder ? "low" : "ok";
}

export function onOrder(s: SimState, sku: number): number {
  let n = 0;
  for (const t of s.trucks) for (const l of t.lines) if (l.sku === sku) n += l.remaining;
  return n;
}

/** Fill the bin back to the top, in whole supplier packs. */
export function suggestedQty(s: SimState, st: Stock): number {
  const sku = SKUS[st.sku];
  const coming = onOrder(s, st.sku);
  // Already ordered enough to get back above the reorder point: nothing more to do.
  if (coming > 0 && st.qty + coming > sku.reorder) return 0;
  const need = sku.max - st.qty - coming;
  if (need <= 0) return 0;
  return Math.max(sku.pack, Math.floor(need / sku.pack) * sku.pack);
}

/** Give every product a bin; products keep theirs if it still exists. */
function assignBins(s: SimState) {
  const valid = new Set(s.geo.binIds.filter((id) => s.geo.bays[s.geo.bayOfBin.get(id)!].access));
  const taken = new Set<string>();
  for (const st of s.stock) {
    if (st.bin && valid.has(st.bin) && !taken.has(st.bin)) taken.add(st.bin);
    else st.bin = null;
  }
  // Pallets go on the bottom level of the reserve racks, fast movers on the
  // forward-pick shelving, everything else higher up in reserve.
  const free = shuffled(s, [...valid].filter((id) => !taken.has(id)));
  for (const st of s.stock) {
    if (st.bin) continue;
    const sku = SKUS[st.sku];
    const prefer = (id: string) =>
      sku.heavy ? id.startsWith("R-") && id.endsWith("-1") : sku.demand >= 3 ? id.startsWith("P-") : id.startsWith("R-") && !id.endsWith("-1");
    let k = free.findIndex(prefer);
    if (k < 0 && sku.heavy) k = free.findIndex((id) => id.endsWith("-1"));
    if (k < 0) k = free.findIndex(Boolean);
    if (k < 0) continue;
    st.bin = free[k];
    free.splice(k, 1);
  }
}

function nearestFree(geo: Geometry, x: number, y: number): Pt {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  if (!isBlocked(geo.solid, cx, cy)) return { x, y };
  for (let r = 1; r < 40; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (!isBlocked(geo.solid, cx + dx, cy + dy)) return { x: cx + dx + 0.5, y: cy + dy + 0.5 };
      }
    }
  }
  return { x: 1.5, y: 1.5 };
}

/** Swap in a new floor plan without restarting the clock or losing stock. */
export function applyLayout(s: SimState, layout: Layout) {
  s.layout = layout;
  s.geo = buildGeometry(layout);
  assignBins(s);
  for (const a of s.agents) {
    const p = nearestFree(s.geo, a.x, a.y);
    a.x = p.x;
    a.y = p.y;
    const h = nearestFree(s.geo, a.home.x, a.home.y);
    a.home = { x: h.x, y: h.y };
    a.path = [];
    a.pathI = 0;
  }
}

export function createSim(layout: Layout, seed = 20261212): SimState {
  const s: SimState = {
    t: START_T,
    rng: seed | 0,
    layout,
    geo: buildGeometry(layout),
    stock: SKUS.map((_, i) => ({ sku: i, bin: null, qty: 0, lastSeen: null })),
    agents: [],
    tasks: [],
    trucks: [],
    orders: new Map(),
    nextOrderAt: START_T + 2,
    nextOrderId: 1041,
    nextTaskId: 1,
    nextTruck: 101,
    nextLog: 1,
    seenClock: 0,
    carry: 0,
    log: [],
  };
  assignBins(s);
  for (const st of s.stock) {
    const sku = SKUS[st.sku];
    st.qty = Math.round(sku.max * (0.4 + rand(s) * 0.6));
  }
  // A few products start low or out, so there is something to restock straight away.
  const picks = shuffled(s, s.stock.map((_, i) => i)).slice(0, 7);
  picks.forEach((i, k) => {
    const sku = SKUS[i];
    s.stock[i].qty = k < 2 ? 0 : Math.max(1, Math.round(sku.reorder * (0.3 + rand(s) * 0.6)));
  });

  // Pickers wait beside pack and ship; forklifts park at their chargers, far enough
  // apart to drive in and out without touching.
  const homes: Pt[] = [
    ...[10.5, 11.5, 12.5, 13.5].map((x) => ({ x, y: 30.5 })),
    ...CHARGERS.map((x) => ({ x, y: 27.5 })),
  ];
  for (let k = 0; k < 7; k++) {
    const forklift = k >= 4;
    const h = nearestFree(s.geo, homes[k].x, homes[k].y);
    s.agents.push({
      id: k + 1,
      kind: forklift ? "forklift" : "person",
      x: h.x,
      y: h.y,
      heading: -Math.PI / 2,
      home: h,
      speed: forklift ? 2.4 : 1.4,
      task: null,
      phase: "idle",
      timer: 0,
      path: [],
      pathI: 0,
      carrying: 0,
      waited: 0,
    });
  }
  // The regular supplier truck is already on its way.
  const regular = shuffled(s, s.stock.map((_, i) => i)).slice(0, 3);
  scheduleTruck(
    s,
    regular.map((i) => ({ sku: i, qty: SKUS[i].pack * randInt(s, 1, 3) })),
    40,
    false,
  );
  // Everything a camera can see right now counts as seen at the start.
  markSeen(s);
  log(s, "Shift started. 4 pickers and 3 forklifts on the floor.", "accent");
  return s;
}

function scheduleTruck(s: SimState, lines: { sku: number; qty: number }[], inSeconds: number, restock: boolean): Truck {
  const truck: Truck = {
    id: `T-${s.nextTruck++}`,
    lines: lines.map((l) => ({ ...l, remaining: l.qty })),
    eta: s.t + inSeconds,
    status: "enroute",
    dock: null,
    tripsLeft: 0,
    leaveAt: 0,
    restock,
  };
  s.trucks.push(truck);
  return truck;
}

/** Order products from the supplier; a truck turns up LEAD_TIME sim seconds later. */
export function createRestockOrder(s: SimState, lines: { sku: number; qty: number }[]): Truck | null {
  const ok = lines.filter((l) => l.qty > 0);
  if (!ok.length) return null;
  const truck = scheduleTruck(s, ok, LEAD_TIME, true);
  log(
    s,
    `Restock order placed: ${ok.length} product${ok.length === 1 ? "" : "s"} on truck ${truck.id}, due ${formatClock(truck.eta)}.`,
    "accent",
  );
  return truck;
}

/* ---------- Ticking ---------- */

export function tick(s: SimState, dt: number) {
  s.carry += Math.max(0, dt);
  while (s.carry >= STEP) {
    s.carry -= STEP;
    step(s, STEP);
  }
}

function step(s: SimState, h: number) {
  s.t += h;
  generateOrders(s);
  updateTrucks(s);
  assignTasks(s);
  for (const a of s.agents) updateAgent(s, a, h);
  s.seenClock += h;
  if (s.seenClock >= 1) {
    s.seenClock = 0;
    markSeen(s);
  }
}

function weightedSku(s: SimState): number {
  let total = 0;
  for (const k of SKUS) total += k.demand;
  let r = rand(s) * total;
  for (let i = 0; i < SKUS.length; i++) {
    r -= SKUS[i].demand;
    if (r <= 0) return i;
  }
  return SKUS.length - 1;
}

function generateOrders(s: SimState) {
  if (s.t < s.nextOrderAt) return;
  s.nextOrderAt = s.t + ORDER_EVERY * (0.4 + rand(s) * 1.2);
  const n = rand(s) < 0.55 ? 1 : rand(s) < 0.7 ? 2 : 3;
  const id = s.nextOrderId++;
  const outDocks = DOCKS.map((d, i) => (d.kind === "out" ? i : -1)).filter((i) => i >= 0);
  const dock = outDocks[id % outDocks.length];
  const used = new Set<number>();
  let lines = 0;
  for (let k = 0; k < n; k++) {
    const sku = weightedSku(s);
    if (used.has(sku)) continue;
    used.add(sku);
    const st = s.stock[sku];
    const qty = randInt(s, SKUS[sku].pick[0], SKUS[sku].pick[1]);
    if (!st.bin) continue;
    if (st.qty <= 0) {
      log(s, `Order #${id}: ${SKUS[sku].name} is out of stock, backordered.`, "danger");
      continue;
    }
    s.tasks.push({ id: s.nextTaskId++, kind: "pick", sku, qty, heavy: SKUS[sku].heavy, orderId: id, dock });
    lines++;
  }
  if (lines) s.orders.set(id, { id, lines, done: 0, short: false, dock });
}

function updateTrucks(s: SimState) {
  for (const tr of s.trucks) {
    if (tr.status === "enroute" && s.t >= tr.eta) tr.status = "waiting";
    if (tr.status === "waiting") {
      const busy = new Set(s.trucks.filter((o) => o.dock !== null && o.status !== "enroute").map((o) => o.dock));
      const dock = DOCKS.findIndex((d, i) => d.kind === "in" && !busy.has(i));
      if (dock >= 0) {
        tr.status = "docked";
        tr.dock = dock;
        for (const l of tr.lines) {
          const sku = SKUS[l.sku];
          const chunk = Math.max(sku.heavy ? 1 : Math.ceil(sku.max / 4), Math.ceil(l.qty / 4));
          for (let left = l.qty; left > 0; left -= chunk) {
            s.tasks.push({
              id: s.nextTaskId++,
              kind: "putaway",
              sku: l.sku,
              qty: Math.min(chunk, left),
              heavy: sku.heavy,
              truckId: tr.id,
              dock,
            });
            tr.tripsLeft++;
          }
        }
        log(s, `Truck ${tr.id} docked at ${DOCKS[dock].label} with ${tr.lines.length} product${tr.lines.length === 1 ? "" : "s"}.`, "accent");
      }
    }
    if (tr.status === "docked" && tr.tripsLeft <= 0) {
      tr.status = "leaving";
      tr.leaveAt = s.t + 12;
      log(s, `Truck ${tr.id} unloaded and put away.`, "success");
    }
  }
  s.trucks = s.trucks.filter((tr) => !(tr.status === "leaving" && s.t >= tr.leaveAt));
}

function assignTasks(s: SimState) {
  if (!s.tasks.length) return;
  for (const a of s.agents) {
    if (a.task || (a.phase !== "idle" && a.phase !== "home")) continue;
    let k = -1;
    if (a.kind === "forklift") {
      k = s.tasks.findIndex((t) => t.heavy);
      if (k < 0) k = s.tasks.findIndex((t) => t.kind === "putaway");
      if (k < 0) k = s.tasks.findIndex(Boolean);
    } else {
      k = s.tasks.findIndex((t) => !t.heavy);
    }
    if (k < 0) continue;
    a.task = s.tasks.splice(k, 1)[0];
    a.phase = "toSource";
    a.path = [];
    a.pathI = 0;
    if (!s.tasks.length) return;
  }
}

function binAccess(s: SimState, sku: number): Pt | null {
  const bin = s.stock[sku].bin;
  if (!bin) return null;
  const bay = s.geo.bays[s.geo.bayOfBin.get(bin)!];
  return bay?.access ?? null;
}

function target(s: SimState, a: Agent): Pt | null {
  if (a.phase === "home") return { x: Math.floor(a.home.x), y: Math.floor(a.home.y) };
  const t = a.task;
  if (!t) return null;
  const atDock = (a.phase === "toSource") === (t.kind === "putaway");
  if (!atDock) return binAccess(s, t.sku);
  if (t.kind === "putaway") return dockAccess(DOCKS[t.dock]);
  const pack = packAccess(DOCKS[t.dock]);
  // Forks reach 2 m ahead: a forklift stops further back, short of the table.
  const back = { x: pack.x, y: pack.y - 2 };
  return a.kind === "forklift" && !isBlocked(s.geo.solid, back.x, back.y) ? back : pack;
}

/** Room each one takes on the floor: a forklift with its forks is about 2 m long. */
const RADIUS = { person: 0.35, forklift: 1.0 } as const;
const GAP = 0.15; // m kept between two of them
/** Seconds stuck behind someone else on the move before squeezing past (two meeting in a narrow aisle). */
const GIVE_UP = 4;
/** Seconds before walking past someone standing idle (they'd step aside). */
const STEP_ASIDE = 1.5;

/** People step aside for forklifts; otherwise the one who started first goes first. */
function outranks(b: Agent, a: Agent): boolean {
  if (b.kind !== a.kind) return b.kind === "forklift";
  return b.id < a.id;
}

/** Who is in the way of `a`'s next step, if anyone. Nobody drives into anyone:
 * they queue behind someone working, follow someone going the same way, and give
 * way when they meet. */
function inTheWay(s: SimState, a: Agent): { who: Agent; moving: boolean } | null {
  const p = a.path[a.pathI];
  if (!p) return null;
  const len = Math.hypot(p.x - a.x, p.y - a.y);
  if (len < 1e-6) return null;
  const dx = (p.x - a.x) / len;
  const dy = (p.y - a.y) / len;
  for (const b of s.agents) {
    if (b === a) continue;
    const ox = b.x - a.x;
    const oy = b.y - a.y;
    const d = Math.hypot(ox, oy);
    if (d >= RADIUS[a.kind] + RADIUS[b.kind] + GAP) continue;
    if (ox * dx + oy * dy <= 0.1 * d) continue; // behind or beside: moving away from it
    const moving = b.path.length > 0 && (b.phase === "toSource" || b.phase === "toDest" || b.phase === "home");
    if (!moving) {
      if (b.phase === "idle" && a.waited > STEP_ASIDE) continue;
      return { who: b, moving: false }; // working there: wait in line
    }
    const sameWay = Math.cos(b.heading - Math.atan2(dy, dx)) > 0.3;
    if (sameWay || outranks(b, a)) return { who: b, moving: true };
  }
  return null;
}

/** Floor cells too close to others for `a` to pass: everyone standing still, or everyone. */
function crowded(s: SimState, a: Agent, everyone: boolean): Uint8Array {
  const out = new Uint8Array(FLOOR_W * FLOOR_H);
  for (const b of s.agents) {
    if (b === a || (!everyone && b.path.length > 0 && b.waited === 0)) continue;
    const r = RADIUS[a.kind] + RADIUS[b.kind];
    for (let y = Math.floor(b.y - r); y <= b.y + r; y++) {
      for (let x = Math.floor(b.x - r); x <= b.x + r; x++) {
        if (x >= 0 && y >= 0 && x < FLOOR_W && y < FLOOR_H && Math.hypot(x + 0.5 - b.x, y + 0.5 - b.y) < r) out[y * FLOOR_W + x] = 1;
      }
    }
  }
  return out;
}

/** A route to where `a` is going, around whoever is in the way (null: none). */
function plan(s: SimState, a: Agent, everyone: boolean): Pt[] | null {
  const goal = target(s, a);
  if (!goal) return null;
  const from = { x: Math.floor(a.x), y: Math.floor(a.y) };
  const path = findPath(s.geo, from, goal, crowded(s, a, everyone)) ?? findPath(s.geo, from, goal);
  if (!path) return null;
  const here = { x: a.x, y: a.y };
  // The route starts at the middle of this cell. Go straight to its next point
  // unless that would cut a corner of a rack or table.
  return path.length > 1 && lineWalkable(s.geo.solid, here, path[1]) ? [here, ...path.slice(1)] : [here, ...path];
}

/** Walk along the path; returns true on arrival. */
function moveAlong(s: SimState, a: Agent, h: number): boolean | null {
  if (!a.path.length) {
    const path = plan(s, a, false);
    if (!path) return null;
    a.path = path;
    a.pathI = 1;
  }
  let blocked = inTheWay(s, a);
  if (blocked) {
    // Held up: once a second, look for a way round.
    if (Math.floor(a.waited) !== Math.floor(a.waited + h)) {
      const around = plan(s, a, true);
      if (around) {
        const held = { path: a.path, pathI: a.pathI };
        a.path = around;
        a.pathI = 1;
        if (inTheWay(s, a)) Object.assign(a, held); // and where they were on it, or they'd cut back through things
        else blocked = null;
      }
    }
  }
  if (blocked && !(blocked.moving && a.waited > GIVE_UP)) {
    a.waited += h;
    return false;
  }
  a.waited = 0;
  let budget = a.speed * h;
  while (budget > 0 && a.pathI < a.path.length) {
    const p = a.path[a.pathI];
    const dx = p.x - a.x;
    const dy = p.y - a.y;
    const d = Math.hypot(dx, dy);
    if (d > 1e-6) a.heading = Math.atan2(dy, dx);
    if (d <= budget) {
      a.x = p.x;
      a.y = p.y;
      budget -= d;
      a.pathI++;
    } else {
      a.x += (dx / d) * budget;
      a.y += (dy / d) * budget;
      budget = 0;
    }
  }
  if (a.pathI >= a.path.length) {
    a.path = [];
    a.pathI = 0;
    return true;
  }
  return false;
}

function finishTask(s: SimState, a: Agent) {
  a.task = null;
  a.carrying = 0;
  a.phase = "idle";
  a.path = [];
}

function truckOf(s: SimState, id?: string) {
  return s.trucks.find((t) => t.id === id);
}

function updateAgent(s: SimState, a: Agent, h: number) {
  const t = a.task;
  const who = `${a.kind} #${a.id}`;
  switch (a.phase) {
    case "idle":
      if (Math.hypot(a.x - a.home.x, a.y - a.home.y) > 1.2) {
        a.phase = "home";
        a.path = [];
      }
      return;
    case "home": {
      const r = moveAlong(s, a, h);
      if (r !== false) a.phase = "idle";
      if (r === null) {
        a.home = { x: a.x, y: a.y };
      }
      return;
    }
    case "toSource":
    case "toDest": {
      if (!t) {
        finishTask(s, a);
        return;
      }
      const r = moveAlong(s, a, h);
      if (r === null) {
        // Nowhere to go: bin boxed in by racks, or the product has no bin.
        const name = SKUS[t.sku].name;
        if (t.kind === "putaway") {
          // The goods stay in staging but still count as received.
          s.stock[t.sku].qty += t.qty;
          const tr = truckOf(s, t.truckId);
          if (tr) {
            tr.tripsLeft--;
            const line = tr.lines.find((l) => l.sku === t.sku);
            if (line) line.remaining = Math.max(0, line.remaining - t.qty);
          }
          log(s, `${who} can't reach the bin for ${name}; left it in staging.`, "warning");
        } else {
          log(s, `${who} can't reach the bin for ${name}; order #${t.orderId} line skipped.`, "warning");
          completeLine(s, t, true);
        }
        finishTask(s, a);
        return;
      }
      if (r) {
        a.phase = a.phase === "toSource" ? "load" : "unload";
        a.timer = a.kind === "forklift" ? 6 : t.kind === "pick" ? 4 + Math.min(6, t.qty * 0.3) : 4;
      }
      return;
    }
    case "load":
      a.timer -= h;
      if (a.timer > 0 || !t) return;
      if (t.kind === "pick") {
        const st = s.stock[t.sku];
        const got = Math.min(t.qty, st.qty);
        st.qty -= got;
        a.carrying = got;
        const sku = SKUS[t.sku];
        if (got < t.qty) {
          log(s, `Short pick: ${sku.name} at ${st.bin} had ${got} of ${t.qty} ${sku.unit} (order #${t.orderId}).`, "danger");
          const o = s.orders.get(t.orderId ?? -1);
          if (o) o.short = true;
        }
        if (st.qty === 0) log(s, `${sku.name} is now out of stock (${st.bin}).`, "danger");
        else if (st.qty <= sku.reorder && st.qty + got > sku.reorder)
          log(s, `${sku.name} fell below its reorder point (${st.qty} ${sku.unit} left).`, "warning");
      } else {
        a.carrying = t.qty;
      }
      a.phase = "toDest";
      a.path = [];
      return;
    case "unload":
      a.timer -= h;
      if (a.timer > 0 || !t) return;
      if (t.kind === "pick") {
        completeLine(s, t, false);
      } else {
        const st = s.stock[t.sku];
        st.qty += t.qty;
        const tr = truckOf(s, t.truckId);
        if (tr) {
          tr.tripsLeft--;
          const line = tr.lines.find((l) => l.sku === t.sku);
          if (line) line.remaining = Math.max(0, line.remaining - t.qty);
        }
      }
      finishTask(s, a);
      return;
  }
}

function completeLine(s: SimState, t: Task, skipped: boolean) {
  const o = s.orders.get(t.orderId ?? -1);
  if (!o) return;
  o.done++;
  if (skipped) o.short = true;
  if (o.done >= o.lines) {
    s.orders.delete(o.id);
    log(
      s,
      o.short ? `Order #${o.id} packed and shipped incomplete from ${DOCKS[o.dock].label}.` : `Order #${o.id} packed and shipped from ${DOCKS[o.dock].label}.`,
      o.short ? "warning" : "success",
    );
  }
}

/** Cameras refresh "last seen" for every bin in view, and for goods carried through view. */
function markSeen(s: SimState) {
  for (const st of s.stock) {
    if (!st.bin) continue;
    const bay = s.geo.bays[s.geo.bayOfBin.get(st.bin)!];
    if (bay?.seenBy != null) st.lastSeen = { cam: bay.seenBy, t: s.t, transit: false };
  }
  for (const a of s.agents) {
    if (!a.task || a.carrying <= 0) continue;
    const cam = seenByCamera(s.layout, s.geo, a.x, a.y);
    if (cam != null) s.stock[a.task.sku].lastSeen = { cam, t: s.t, transit: true };
  }
}

/** Route from the nearest shipping dock (via pack and ship) to a product's bin. */
export function routeToSku(s: SimState, sku: number): { path: Pt[]; dock: Dock; meters: number } | null {
  const access = binAccess(s, sku);
  if (!access) return null;
  let best: { path: Pt[]; dock: Dock; meters: number } | null = null;
  for (const d of DOCKS) {
    if (d.kind !== "out") continue;
    const p = findPath(s.geo, dockAccess(d), access);
    if (!p) continue;
    const m = pathLength(p);
    if (!best || m < best.meters) best = { path: p, dock: d, meters: m };
  }
  return best;
}

export { SKUS, type Sku };
