/**
 * Home simulator logic. Pure and deterministic: no DOM, no Date, no
 * Math.random. Same seed + same tick() calls = same day.
 */
import {
  DOORS,
  FURNITURE,
  FURNITURE_BY_ID,
  ROOM_BY_ID,
  STAIR_LINK,
  SURFACES,
  accessPoint,
  cameraSeeing,
  inRect,
  roomAt,
  type FloorId,
  type Furniture,
} from "./house";

// ---------- RNG ----------

export interface Rng {
  s: number;
}

export function next(rng: Rng): number {
  // mulberry32
  rng.s = (rng.s + 0x6d2b79f5) | 0;
  let t = rng.s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function pick<T>(rng: Rng, list: T[]): T {
  return list[Math.floor(next(rng) * list.length)];
}

function weighted<T>(rng: Rng, list: T[], weight: (v: T) => number): T {
  const total = list.reduce((s, v) => s + weight(v), 0);
  let n = next(rng) * total;
  for (const v of list) {
    n -= weight(v);
    if (n <= 0) return v;
  }
  return list[list.length - 1];
}

// ---------- Types ----------

export interface ItemDef {
  id: string;
  name: string;
  synonyms: string[];
  /** Furniture id where it starts the day. */
  start: string;
  owner?: string;
}

export const ITEMS: ItemDef[] = [
  { id: "keys", name: "Keys", synonyms: ["car keys", "house keys", "keychain", "key", "fob"], start: "counter", owner: "dan" },
  { id: "wallet", name: "Wallet", synonyms: ["billfold", "purse", "cards"], start: "console", owner: "dan" },
  { id: "phone", name: "Phone", synonyms: ["iphone", "cell", "cellphone", "mobile", "smartphone"], start: "island", owner: "priya" },
  { id: "glasses", name: "Glasses", synonyms: ["specs", "spectacles", "eyeglasses", "reading glasses"], start: "nightr", owner: "priya" },
  { id: "remote", name: "TV remote", synonyms: ["remote", "clicker", "remote control"], start: "coffeetable" },
  { id: "earbuds", name: "Earbuds", synonyms: ["airpods", "headphones", "earphones", "buds"], start: "mayadesk", owner: "maya" },
  { id: "backpack", name: "Leo's backpack", synonyms: ["backpack", "school bag", "bag", "bookbag"], start: "shoebench", owner: "leo" },
  { id: "laptop", name: "Laptop", synonyms: ["macbook", "computer", "notebook computer"], start: "dtable", owner: "priya" },
  { id: "bottle", name: "Water bottle", synonyms: ["bottle", "flask", "hydro flask", "tumbler"], start: "island", owner: "maya" },
  { id: "shoes", name: "Leo's shoes", synonyms: ["shoes", "sneakers", "kids shoes", "trainers"], start: "shoebench", owner: "leo" },
  { id: "leash", name: "Dog leash", synonyms: ["leash", "lead", "dog lead"], start: "mudbench" },
  { id: "charger", name: "Phone charger", synonyms: ["charger", "charging cable", "cable", "usb cable"], start: "nightl" },
  { id: "passport", name: "Passport", synonyms: ["travel documents", "id"], start: "sideboard", owner: "dan" },
  { id: "sunglasses", name: "Sunglasses", synonyms: ["shades", "sunnies"], start: "console", owner: "priya" },
  { id: "watch", name: "Watch", synonyms: ["wristwatch", "apple watch", "smartwatch"], start: "pvanity", owner: "dan" },
  { id: "tablet", name: "Tablet", synonyms: ["ipad"], start: "sofa", owner: "leo" },
  { id: "book", name: "Library book", synonyms: ["book", "novel"], start: "armchair", owner: "maya" },
  { id: "folder", name: "Homework folder", synonyms: ["homework", "folder", "school folder"], start: "leodesk", owner: "leo" },
  { id: "lunchbox", name: "Lunchbox", synonyms: ["lunch box", "lunch bag", "lunch"], start: "counter", owner: "leo" },
  { id: "mug", name: "Coffee mug", synonyms: ["mug", "coffee", "cup", "coffee cup"], start: "island", owner: "dan" },
  { id: "umbrella", name: "Umbrella", synonyms: ["brolly"], start: "mudbench" },
  { id: "cap", name: "Baseball cap", synonyms: ["cap", "hat"], start: "halltable", owner: "leo" },
  { id: "controller", name: "Game controller", synonyms: ["controller", "gamepad", "joystick", "switch controller"], start: "ptable", owner: "leo" },
  { id: "ball", name: "Soccer ball", synonyms: ["ball", "football"], start: "workbench", owner: "maya" },
  { id: "hairbrush", name: "Hairbrush", synonyms: ["brush", "comb"], start: "kbvanity", owner: "maya" },
];

export const ITEM_BY_ID: Record<string, ItemDef> = Object.fromEntries(ITEMS.map((i) => [i.id, i]));

export interface PersonDef {
  id: string;
  name: string;
  kind: "adult" | "child" | "dog";
  color: string;
  startRoom: string;
  /** Rooms they like to put things down in. */
  likes: string[];
}

export const PEOPLE: PersonDef[] = [
  { id: "dan", name: "Dan", kind: "adult", color: "#0a84ff", startRoom: "kitchen", likes: ["kitchen", "foyer", "mudroom", "garage", "primary", "dining"] },
  { id: "priya", name: "Priya", kind: "adult", color: "#bf5af2", startRoom: "primary", likes: ["kitchen", "dining", "living", "primary", "primarybath"] },
  { id: "maya", name: "Maya", kind: "child", color: "#ff9f0a", startRoom: "maya", likes: ["maya", "living", "kidsbath", "playroom", "kitchen"] },
  { id: "leo", name: "Leo", kind: "child", color: "#30b158", startRoom: "leo", likes: ["leo", "playroom", "living", "foyer", "hall"] },
  { id: "biscuit", name: "Biscuit", kind: "dog", color: "#a2845e", startRoom: "living", likes: [] },
];

export interface Point {
  floor: FloorId;
  x: number;
  y: number;
}

interface Waypoint extends Point {
  /** Room you're in once you reach this point. */
  room: string;
}

type Task =
  | { type: "wander" }
  | { type: "fetch"; itemId: string; dest: string; hide?: boolean }
  | { type: "deliver"; itemId: string; dest: string; hide?: boolean };

export interface Person extends Point {
  def: PersonDef;
  room: string;
  path: Waypoint[];
  task: Task | null;
  waitUntil: number;
  carrying: string[];
  visible: boolean;
  cameraId: string | null;
}

export interface Item extends Point {
  def: ItemDef;
  surface: string | null;
  carriedBy: string | null;
  reservedBy: string | null;
}

/** What Recall knows about an item: only what a camera saw. */
export interface Knowledge extends Point {
  t: number;
  kind: "resting" | "carried";
  room: string;
  cameraId: string;
  surface: string | null;
  personId: string | null;
  /** "then went upstairs", filled in when the camera loses sight. */
  after?: string;
}

export interface MemoryEntry {
  id: number;
  t: number;
  itemId: string;
  kind: "seen" | "picked_up" | "put_down" | "carried" | "lost_sight";
  cameraId: string;
  room: string;
  floor: FloorId;
  x: number;
  y: number;
  personId: string | null;
  text: string;
}

export interface SimState {
  rng: Rng;
  /** Seconds since midnight. */
  t: number;
  people: Person[];
  items: Item[];
  knowledge: Record<string, Knowledge | null>;
  memory: MemoryEntry[];
  nextId: number;
  hide: { itemId: string; personId: string; done: boolean; dest: string } | null;
}

export const START_TIME = 7 * 3600;
const WALK_FT_PER_S = 4.0; // an easy walk indoors, about 1.2 m/s
const DOG_FT_PER_S = 4.5;

// ---------- Setup ----------

function spotOn(rng: Rng, f: Furniture): { x: number; y: number } {
  const inset = Math.min(0.5, f.rect.w / 4, f.rect.h / 4);
  return {
    x: f.rect.x + inset + next(rng) * (f.rect.w - inset * 2),
    y: f.rect.y + inset + next(rng) * (f.rect.h - inset * 2),
  };
}

export function createSim(seed = 42): SimState {
  const rng: Rng = { s: seed };
  const state: SimState = {
    rng,
    t: START_TIME,
    people: [],
    items: [],
    knowledge: {},
    memory: [],
    nextId: 1,
    hide: null,
  };
  for (const def of ITEMS) {
    const f = FURNITURE_BY_ID[def.start];
    const p = spotOn(rng, f);
    state.items.push({ def, floor: f.floor, ...p, surface: f.id, carriedBy: null, reservedBy: null });
  }
  for (const def of PEOPLE) {
    const room = ROOM_BY_ID[def.startRoom];
    const rect = room.rects[0];
    state.people.push({
      def,
      floor: room.floor,
      x: rect.x + rect.w / 2,
      y: rect.y + rect.h / 2,
      room: room.id,
      path: [],
      task: null,
      waitUntil: START_TIME + 2 + next(rng) * 20,
      carrying: [],
      visible: false,
      cameraId: null,
    });
  }
  // The cameras' first look of the day: whatever sits in view is known.
  for (const item of state.items) {
    const cam = cameraSeeing(item.floor, item.x, item.y);
    if (cam) {
      const f = FURNITURE_BY_ID[item.surface!];
      remember(state, item, "seen", cam.id, null, `Seen ${f.surface}`);
    } else {
      state.knowledge[item.def.id] = null;
    }
  }
  return state;
}

// ---------- Pathfinding ----------

interface Link {
  to: string;
  points: Waypoint[];
}

const GRAPH: Record<string, Link[]> = (() => {
  const g: Record<string, Link[]> = {};
  const add = (from: string, link: Link) => (g[from] ??= []).push(link);
  for (const d of DOORS) {
    if (d.exterior) continue;
    const { x, y } = d.via ?? d;
    add(d.a, { to: d.b, points: [{ floor: d.floor, x, y, room: d.b }] });
    add(d.b, { to: d.a, points: [{ floor: d.floor, x, y, room: d.a }] });
  }
  // Up the flight from its foot to the top, then step onto the upstairs floor
  // (and the reverse). The 3D view lifts people by stairHeight(y) on the way.
  const { a, b, x, foot, top } = STAIR_LINK;
  add(a, {
    to: b,
    points: [
      { floor: 1, x, y: foot, room: a },
      { floor: 1, x, y: top, room: a },
      { floor: 2, x, y: top, room: b },
    ],
  });
  add(b, {
    to: a,
    points: [
      { floor: 2, x, y: top, room: b },
      { floor: 1, x, y: top, room: a },
      { floor: 1, x, y: foot, room: a },
    ],
  });
  return g;
})();

function roomRoute(from: string, to: string): Link[] {
  if (from === to) return [];
  const prev: Record<string, { room: string; link: Link }> = {};
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const link of GRAPH[cur] ?? []) {
      if (seen.has(link.to)) continue;
      seen.add(link.to);
      prev[link.to] = { room: cur, link };
      if (link.to === to) {
        const out: Link[] = [];
        let r = to;
        while (r !== from) {
          out.unshift(prev[r].link);
          r = prev[r].room;
        }
        return out;
      }
      queue.push(link.to);
    }
  }
  return [];
}

function planPath(p: Person, room: string, target: { x: number; y: number }): Waypoint[] {
  const pts: Waypoint[] = [];
  for (const link of roomRoute(p.room, room)) pts.push(...link.points);
  pts.push({ floor: ROOM_BY_ID[room].floor, x: target.x, y: target.y, room });
  // Crossing an L-shaped room goes round its corner.
  const out: Waypoint[] = [];
  let prev: Waypoint = { floor: p.floor, x: p.x, y: p.y, room: p.room };
  for (const wp of pts) {
    const r = ROOM_BY_ID[prev.room];
    if (r?.joint && wp.floor === prev.floor) {
      const a = r.rects.findIndex((rect) => inRect(rect, prev.x, prev.y));
      const b = r.rects.findIndex((rect) => inRect(rect, wp.x, wp.y));
      if (a >= 0 && b >= 0 && a !== b) out.push({ floor: wp.floor, ...r.joint, room: prev.room });
    }
    out.push(wp);
    prev = wp;
  }
  return out;
}

// ---------- Memory ----------

function remember(
  state: SimState,
  item: Item,
  kind: MemoryEntry["kind"],
  cameraId: string,
  personId: string | null,
  text: string,
  pos: Point = item,
) {
  const room = roomIdAt(pos);
  state.memory.push({
    id: state.nextId++,
    t: state.t,
    itemId: item.def.id,
    kind,
    cameraId,
    room,
    floor: pos.floor,
    x: pos.x,
    y: pos.y,
    personId,
    text,
  });
  if (state.memory.length > 400) state.memory.splice(0, state.memory.length - 400);
  state.knowledge[item.def.id] = {
    t: state.t,
    kind: kind === "picked_up" || kind === "carried" || kind === "lost_sight" ? "carried" : "resting",
    floor: pos.floor,
    x: pos.x,
    y: pos.y,
    room,
    cameraId,
    surface: kind === "seen" || kind === "put_down" ? item.surface : null,
    personId,
  };
}

function grow(r: { x: number; y: number; w: number; h: number }, m: number) {
  return { x: r.x - m, y: r.y - m, w: r.w + m * 2, h: r.h + m * 2 };
}

function roomIdAt(pos: Point): string {
  return roomAt(pos.floor, pos.x, pos.y)?.id ?? "outside";
}

// ---------- Behaviour ----------

function chooseDest(state: SimState, p: Person, exclude: string | null, anywhere: boolean): Furniture {
  const options = SURFACES.filter((f) => f.id !== exclude);
  return weighted(state.rng, options, (f) => (anywhere ? 1 : p.def.likes.includes(f.room) ? 4 : 0.6));
}

function startTask(state: SimState, p: Person, task: Task) {
  p.task = task;
  if (task.type === "wander") {
    const rooms = Object.values(ROOM_BY_ID).filter(
      (r) => !r.outside && !r.id.startsWith("stairs") && (p.def.kind !== "dog" || !r.privacy || r.id === "leo"),
    );
    const room = p.def.kind === "dog" ? pick(state.rng, rooms) : weighted(state.rng, rooms, (r) => (p.def.likes.includes(r.id) ? 4 : 1));
    const rect = pick(state.rng, room.rects);
    const spot = () => ({ x: rect.x + 1 + next(state.rng) * (rect.w - 2), y: rect.y + 1 + next(state.rng) * (rect.h - 2) });
    // Somewhere clear of furniture, so nobody stands inside the sofa.
    let target = spot();
    for (let i = 0; i < 8 && FURNITURE.some((f) => f.floor === room.floor && inRect(grow(f.rect, 0.9), target.x, target.y)); i++) target = spot();
    p.path = planPath(p, room.id, target);
  } else if (task.type === "fetch") {
    const item = state.items.find((i) => i.def.id === task.itemId)!;
    item.reservedBy = p.def.id;
    const f = FURNITURE_BY_ID[item.surface!];
    p.path = planPath(p, f.room, accessPoint(f));
  } else {
    const f = FURNITURE_BY_ID[task.dest];
    p.path = planPath(p, f.room, accessPoint(f));
  }
}

function decide(state: SimState, p: Person) {
  if (p.def.kind === "dog") {
    startTask(state, p, { type: "wander" });
    return;
  }
  if (p.carrying.length) {
    const itemId = p.carrying[0];
    startTask(state, p, { type: "deliver", itemId, dest: chooseDest(state, p, null, false).id });
    return;
  }
  const free = state.items.filter((i) => i.surface && !i.reservedBy);
  if (next(state.rng) < 0.6 && free.length) {
    const item = weighted(state.rng, free, (i) => (i.def.owner === p.def.id ? 5 : 1));
    startTask(state, p, { type: "fetch", itemId: item.def.id, dest: chooseDest(state, p, item.surface, false).id });
  } else {
    startTask(state, p, { type: "wander" });
  }
}

function arrive(state: SimState, p: Person) {
  const task = p.task;
  p.task = null;
  p.waitUntil = state.t + (p.def.kind === "dog" ? 15 + next(state.rng) * 90 : 20 + next(state.rng) * 140);
  if (!task || task.type === "wander") return;
  const item = state.items.find((i) => i.def.id === task.itemId)!;
  const cam = cameraSeeing(p.floor, p.x, p.y);
  if (task.type === "fetch") {
    if (item.reservedBy !== p.def.id || !item.surface) return;
    const from = FURNITURE_BY_ID[item.surface];
    item.surface = null;
    item.carriedBy = p.def.id;
    item.reservedBy = null;
    p.carrying.push(item.def.id);
    if (cam) remember(state, item, "picked_up", cam.id, p.def.id, `${p.def.name} picked it up ${from.surface!.replace(/^(on|in) /, "from ")}`, p);
    p.waitUntil = state.t + 2 + next(state.rng) * 4;
    // Head straight on to where it's going.
    startTask(state, p, { type: "deliver", itemId: item.def.id, dest: task.dest, hide: task.hide });
    return;
  }
  // deliver
  const f = FURNITURE_BY_ID[task.dest];
  p.carrying = p.carrying.filter((id) => id !== item.def.id);
  item.carriedBy = null;
  item.surface = f.id;
  item.floor = f.floor;
  Object.assign(item, spotOn(state.rng, f));
  const seen = cameraSeeing(item.floor, item.x, item.y);
  if (seen) remember(state, item, "put_down", seen.id, p.def.id, `${p.def.name} put it down ${f.surface}`);
  if (task.hide && state.hide?.itemId === item.def.id) state.hide.done = true;
}

function walk(p: Person, dist: number) {
  while (dist > 0 && p.path.length) {
    const wp = p.path[0];
    if (wp.floor !== p.floor) {
      p.floor = wp.floor;
      p.room = wp.room;
      p.path.shift();
      continue;
    }
    const dx = wp.x - p.x;
    const dy = wp.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d <= dist) {
      p.x = wp.x;
      p.y = wp.y;
      p.room = wp.room;
      p.path.shift();
      dist -= d;
    } else {
      p.x += (dx / d) * dist;
      p.y += (dy / d) * dist;
      dist = 0;
    }
  }
}

function describeExit(p: Person): string {
  const nextFloorChange = p.path.find((w) => w.floor !== p.floor);
  if (nextFloorChange || p.room.startsWith("stairs")) {
    const goingTo = nextFloorChange?.floor ?? (p.floor === 1 ? 2 : 1);
    return goingTo === 2 ? "then went upstairs" : "then went downstairs";
  }
  const room = ROOM_BY_ID[p.room];
  return room ? `then went into ${room.phrase}` : "then left the camera's view";
}

function step(state: SimState, dt: number) {
  state.t += dt;
  for (const p of state.people) {
    if (p.path.length) {
      walk(p, dt * (p.def.kind === "dog" ? DOG_FT_PER_S : WALK_FT_PER_S));
      if (!p.path.length) arrive(state, p);
    } else if (state.t >= p.waitUntil && !p.task) {
      decide(state, p);
    } else if (p.task && !p.path.length) {
      arrive(state, p);
    }

    for (const id of p.carrying) {
      const item = state.items.find((i) => i.def.id === id)!;
      item.floor = p.floor;
      item.x = p.x;
      item.y = p.y;
    }

    const cam = cameraSeeing(p.floor, p.x, p.y, p.room);
    const wasVisible = p.visible;
    p.visible = !!cam;
    p.cameraId = cam?.id ?? null;
    if (p.carrying.length) {
      for (const id of p.carrying) {
        const item = state.items.find((i) => i.def.id === id)!;
        const k = state.knowledge[id];
        if (cam) {
          if (!wasVisible || !k || k.kind !== "carried" || k.personId !== p.def.id) {
            remember(state, item, "carried", cam.id, p.def.id, `${p.def.name} carried it through ${ROOM_BY_ID[p.room].phrase}`, p);
          } else {
            // Keep following it while it's in view.
            Object.assign(k, { t: state.t, floor: p.floor, x: p.x, y: p.y, room: p.room, cameraId: cam.id });
          }
        } else if (wasVisible && k && k.kind === "carried" && k.personId === p.def.id && !k.after) {
          k.after = describeExit(p);
          state.memory.push({
            id: state.nextId++,
            t: state.t,
            itemId: id,
            kind: "lost_sight",
            cameraId: k.cameraId,
            room: k.room,
            floor: k.floor,
            x: k.x,
            y: k.y,
            personId: p.def.id,
            text: `Out of view: ${p.def.name} ${k.after}`,
          });
        }
      }
    }
  }
}

/** Advance the simulation by dt seconds of house time. */
export function tick(state: SimState, dt: number) {
  let left = Math.min(dt, 600);
  while (left > 0) {
    const d = Math.min(left, 0.5);
    step(state, d);
    left -= d;
  }
}

/** Demo button: someone in the family moves the item somewhere random. */
export function hideItem(state: SimState, itemId: string): string {
  const item = state.items.find((i) => i.def.id === itemId)!;
  const humans = state.people.filter((p) => p.def.kind !== "dog");
  let hider = item.carriedBy ? state.people.find((p) => p.def.id === item.carriedBy)! : null;
  if (!hider) {
    const idle = humans.filter((p) => !p.carrying.length && p.task?.type !== "fetch");
    hider = pick(state.rng, idle.length ? idle : humans);
  }
  // Whoever was about to fetch it changes their mind.
  if (item.reservedBy && item.reservedBy !== hider.def.id) {
    const other = state.people.find((p) => p.def.id === item.reservedBy)!;
    other.task = null;
    other.path = [];
    other.waitUntil = state.t + 5;
  }
  item.reservedBy = null;
  const dest = chooseDest(state, hider, item.surface, true);
  state.hide = { itemId, personId: hider.def.id, done: false, dest: dest.id };
  hider.path = [];
  if (item.carriedBy === hider.def.id) startTask(state, hider, { type: "deliver", itemId, dest: dest.id, hide: true });
  else startTask(state, hider, { type: "fetch", itemId, dest: dest.id, hide: true });
  return hider.def.name;
}

export function formatClock(t: number): string {
  const total = Math.floor(t / 60) % (24 * 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
