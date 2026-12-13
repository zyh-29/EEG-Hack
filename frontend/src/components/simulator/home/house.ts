/**
 * The simulated house: a typical two-story, ~2,000 sq ft US home.
 * Coordinates are in feet. Both floors share the same plan bounds
 * (x 0..56, y 0..30); y grows toward the street.
 */

export type FloorId = 1 | 2;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Room {
  id: string;
  floor: FloorId;
  name: string;
  /** Used in sentences: "in the kitchen". */
  phrase: string;
  rects: Rect[];
  /** Why there is no camera here, if it's on purpose. */
  privacy?: "bedroom" | "bathroom";
  /** Not part of the living space (garage). */
  outside?: boolean;
  /** L-shaped rooms: walk via here between the two parts, not through a wall. */
  joint?: { x: number; y: number };
}

export interface Furniture {
  id: string;
  floor: FloorId;
  room: string;
  kind: "counter" | "table" | "sofa" | "bed" | "desk" | "chair" | "appliance" | "car" | "tub" | "toilet" | "shelf";
  rect: Rect;
  /** If things can be put on it: "on the kitchen counter". */
  surface?: string;
}

export interface Door {
  floor: FloorId;
  a: string;
  b: string;
  x: number;
  y: number;
  /** Wall orientation at the door, for drawing the gap. */
  wall: "h" | "v";
  width: number;
  exterior?: boolean;
  /** A wide opening with no door leaf or header (stair side, landing). */
  open?: boolean;
  /** Where people walk through, if not the middle of the gap. */
  via?: { x: number; y: number };
}

export interface Camera {
  id: string;
  name: string;
  floor: FloorId;
  x: number;
  y: number;
  /** Radians, 0 = +x (east), PI/2 = +y (toward the street). */
  dir: number;
  fov: number;
  range: number;
  /** Walls block the view: only these rooms are covered. */
  rooms: string[];
}

export const PLAN_W = 56;
export const PLAN_H = 30;

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const deg = (d: number) => (d * Math.PI) / 180;

export const ROOMS: Room[] = [
  // Floor 1
  { id: "garage", floor: 1, name: "Garage", phrase: "the garage", rects: [r(0, 0, 12, 24)], outside: true },
  { id: "mudroom", floor: 1, name: "Mudroom & laundry", phrase: "the mudroom", rects: [r(12, 0, 8, 13)] },
  { id: "kitchen", floor: 1, name: "Kitchen", phrase: "the kitchen", rects: [r(20, 0, 18, 15)] },
  { id: "dining", floor: 1, name: "Dining", phrase: "the dining room", rects: [r(38, 0, 18, 15)] },
  { id: "halfbath", floor: 1, name: "Half bath", phrase: "the half bath", rects: [r(12, 13, 8, 8)], privacy: "bathroom" },
  { id: "stairs1", floor: 1, name: "Stairs", phrase: "the stairs", rects: [r(23.5, 15, 3.5, 15)] },
  // Centre-hall entry: the front hall runs past the stairs to the kitchen.
  { id: "foyer", floor: 1, name: "Entry", phrase: "the entry", rects: [r(12, 21, 8, 9), r(20, 15, 3.5, 15)], joint: { x: 21.2, y: 25.5 } },
  { id: "living", floor: 1, name: "Living room", phrase: "the living room", rects: [r(27, 15, 29, 15)] },
  // Floor 2
  { id: "maya", floor: 2, name: "Maya's room", phrase: "Maya's room", rects: [r(12, 0, 14, 12)], privacy: "bedroom" },
  { id: "leo", floor: 2, name: "Leo's room", phrase: "Leo's room", rects: [r(26, 0, 14, 12)], privacy: "bedroom" },
  { id: "primary", floor: 2, name: "Primary bedroom", phrase: "the primary bedroom", rects: [r(40, 0, 16, 18)], privacy: "bedroom" },
  { id: "primarybath", floor: 2, name: "Primary bath", phrase: "the primary bath", rects: [r(40, 18, 16, 12)], privacy: "bathroom" },
  { id: "hall", floor: 2, name: "Hallway", phrase: "the upstairs hallway", rects: [r(12, 12, 28, 4)] },
  { id: "kidsbath", floor: 2, name: "Shared bath", phrase: "the shared bath", rects: [r(12, 16, 8, 14)], privacy: "bathroom" },
  { id: "stairs2", floor: 2, name: "Stairs", phrase: "the stairs", rects: [r(20, 16, 7, 14)] },
  { id: "playroom", floor: 2, name: "Playroom", phrase: "the playroom", rects: [r(27, 16, 13, 14)] },
];

export const ROOM_BY_ID: Record<string, Room> = Object.fromEntries(ROOMS.map((room) => [room.id, room]));

export const DOORS: Door[] = [
  // Floor 1
  { floor: 1, a: "foyer", b: "outside", x: 16, y: 30, wall: "h", width: 3, exterior: true },
  { floor: 1, a: "garage", b: "outside", x: 6, y: 24, wall: "h", width: 9, exterior: true },
  { floor: 1, a: "garage", b: "mudroom", x: 12, y: 5, wall: "v", width: 3 },
  { floor: 1, a: "mudroom", b: "kitchen", x: 20, y: 7, wall: "v", width: 3 },
  { floor: 1, a: "kitchen", b: "dining", x: 38, y: 8, wall: "v", width: 8 },
  { floor: 1, a: "kitchen", b: "living", x: 32, y: 15, wall: "h", width: 8 },
  { floor: 1, a: "dining", b: "living", x: 47, y: 15, wall: "h", width: 6 },
  { floor: 1, a: "foyer", b: "kitchen", x: 21.75, y: 15, wall: "h", width: 3 },
  { floor: 1, a: "foyer", b: "halfbath", x: 16, y: 21, wall: "h", width: 2.6 },
  // The stair's open side (a balustrade); you step on at the foot.
  { floor: 1, a: "foyer", b: "stairs1", x: 23.5, y: 22.5, wall: "v", width: 15, open: true, via: { x: 23.2, y: 29.2 } },
  // Floor 2
  { floor: 2, a: "hall", b: "maya", x: 20, y: 12, wall: "h", width: 2.8 },
  { floor: 2, a: "hall", b: "leo", x: 33, y: 12, wall: "h", width: 2.8 },
  { floor: 2, a: "hall", b: "primary", x: 40, y: 14, wall: "v", width: 2.8 },
  { floor: 2, a: "hall", b: "kidsbath", x: 16, y: 16, wall: "h", width: 2.6 },
  { floor: 2, a: "hall", b: "stairs2", x: 23.5, y: 16, wall: "h", width: 7, open: true, via: { x: 25.25, y: 15.6 } },
  { floor: 2, a: "hall", b: "playroom", x: 33.5, y: 16, wall: "h", width: 4 },
  { floor: 2, a: "primary", b: "primarybath", x: 48, y: 18, wall: "h", width: 2.8 },
];

/** Storey heights in feet: 9 ft (2.7 m) ceilings and a 1 ft floor structure. */
export const CEILING = 9;
export const FLOOR2_Y = 10;

/**
 * One straight flight from the front hall up to the upstairs hall:
 * 16 risers of 7.5 in (19 cm) and 15 treads of 10 in (25 cm). It climbs
 * north, from its foot near the front door to the top at the hall.
 */
export const STAIR = {
  x: 23.5,
  w: 3.5,
  /** Plan y of the top nosing (meets the upstairs hall). */
  top: 16,
  risers: 16,
  tread: 0.83,
  /** Plan y of the first riser. */
  get foot() {
    return this.top + (this.risers - 1) * this.tread;
  },
  get rise() {
    return FLOOR2_Y / this.risers;
  },
  /** Middle of the flight, where people walk. */
  get cx() {
    return this.x + this.w / 2;
  },
};

/** Upstairs, the floor is open above the flight wherever you'd hit your head. */
export const STAIRWELL: Rect = { x: STAIR.x, y: STAIR.top, w: STAIR.w, h: 9.6 };

/** Walking up: the foot, the top (still floor 1), then step onto floor 2. */
export const STAIR_LINK = { a: "stairs1", b: "stairs2", x: STAIR.cx, foot: STAIR.foot + 0.75, top: STAIR.top };

/** Height above floor 1 of someone standing at plan (x, y) on the stairs. */
export function stairHeight(y: number): number {
  const t = (STAIR.foot + STAIR.tread * 0.5 - y) / (STAIR.foot + STAIR.tread * 0.5 - STAIR.top);
  return Math.min(1, Math.max(0, t)) * FLOOR2_Y;
}

export const FURNITURE: Furniture[] = [
  // Garage
  { id: "car", floor: 1, room: "garage", kind: "car", rect: r(4, 3, 7, 16) },
  { id: "workbench", floor: 1, room: "garage", kind: "counter", rect: r(0.5, 2, 2.5, 12), surface: "on the garage workbench" },
  // Mudroom
  { id: "washer", floor: 1, room: "mudroom", kind: "appliance", rect: r(12.5, 0.5, 2.6, 2.6) },
  { id: "dryer", floor: 1, room: "mudroom", kind: "appliance", rect: r(15.3, 0.5, 2.6, 2.6) },
  { id: "mudbench", floor: 1, room: "mudroom", kind: "counter", rect: r(12.5, 7.5, 2.2, 5), surface: "on the mudroom bench" },
  // Kitchen
  { id: "counter", floor: 1, room: "kitchen", kind: "counter", rect: r(23.5, 0.5, 14, 2.2), surface: "on the kitchen counter" },
  { id: "fridge", floor: 1, room: "kitchen", kind: "appliance", rect: r(20.5, 0.5, 2.8, 2.8) },
  { id: "island", floor: 1, room: "kitchen", kind: "counter", rect: r(26, 6, 8, 3.5), surface: "on the kitchen island" },
  // Dining
  { id: "dtable", floor: 1, room: "dining", kind: "table", rect: r(42, 4.5, 10, 5), surface: "on the dining table" },
  { id: "sideboard", floor: 1, room: "dining", kind: "counter", rect: r(41, 0.5, 12, 1.6), surface: "on the sideboard" },
  // Half bath
  { id: "hbvanity", floor: 1, room: "halfbath", kind: "counter", rect: r(12.5, 13.5, 3.5, 2), surface: "on the half-bath sink" },
  { id: "hbtoilet", floor: 1, room: "halfbath", kind: "toilet", rect: r(17.5, 13.6, 2, 2.6) },
  // Entry
  { id: "console", floor: 1, room: "foyer", kind: "table", rect: r(12.5, 21.6, 1.4, 4.2), surface: "on the entry console" },
  { id: "shoebench", floor: 1, room: "foyer", kind: "counter", rect: r(12.5, 26.4, 1.5, 3.2), surface: "on the shoe bench" },
  // Living
  { id: "sofa", floor: 1, room: "living", kind: "sofa", rect: r(36, 26.5, 14, 3), surface: "on the sofa" },
  { id: "coffeetable", floor: 1, room: "living", kind: "table", rect: r(39, 21, 8, 3), surface: "on the coffee table" },
  { id: "tvstand", floor: 1, room: "living", kind: "counter", rect: r(37, 15.5, 11, 1.4), surface: "on the TV stand" },
  { id: "armchair", floor: 1, room: "living", kind: "chair", rect: r(29, 19, 3.5, 3.5), surface: "on the armchair" },
  { id: "sidetable", floor: 1, room: "living", kind: "table", rect: r(51, 27, 2, 2), surface: "on the side table" },
  // Maya
  { id: "mayabed", floor: 2, room: "maya", kind: "bed", rect: r(12.5, 0.5, 4.5, 7), surface: "on Maya's bed" },
  { id: "mayadesk", floor: 2, room: "maya", kind: "desk", rect: r(20, 0.5, 5.5, 2.2), surface: "on Maya's desk" },
  { id: "mayanight", floor: 2, room: "maya", kind: "table", rect: r(17.3, 0.5, 1.8, 1.8), surface: "on Maya's nightstand" },
  // Leo
  { id: "leobed", floor: 2, room: "leo", kind: "bed", rect: r(35, 0.5, 4.5, 7), surface: "on Leo's bed" },
  { id: "leodesk", floor: 2, room: "leo", kind: "desk", rect: r(27, 0.5, 5, 2.2), surface: "on Leo's desk" },
  { id: "toychest", floor: 2, room: "leo", kind: "shelf", rect: r(27, 8.5, 4, 2.6), surface: "in Leo's toy chest" },
  // Primary
  { id: "pbed", floor: 2, room: "primary", kind: "bed", rect: r(44, 1.5, 8, 8), surface: "on the primary bed" },
  { id: "nightl", floor: 2, room: "primary", kind: "table", rect: r(41.6, 1.5, 2, 2), surface: "on the left nightstand" },
  { id: "nightr", floor: 2, room: "primary", kind: "table", rect: r(52.4, 1.5, 2, 2), surface: "on the right nightstand" },
  { id: "dresser", floor: 2, room: "primary", kind: "counter", rect: r(44, 16, 8, 1.6), surface: "on the dresser" },
  // Primary bath
  { id: "pvanity", floor: 2, room: "primarybath", kind: "counter", rect: r(40.4, 20.5, 1.7, 7.5), surface: "on the primary bath vanity" },
  { id: "ptub", floor: 2, room: "primarybath", kind: "tub", rect: r(50, 20, 5.5, 9) },
  // Shared bath
  { id: "kbvanity", floor: 2, room: "kidsbath", kind: "counter", rect: r(18.2, 18.4, 1.7, 5.2), surface: "on the shared bath vanity" },
  { id: "kbtub", floor: 2, room: "kidsbath", kind: "tub", rect: r(12.5, 25, 7, 4.5) },
  // Hall
  { id: "halltable", floor: 2, room: "hall", kind: "table", rect: r(28, 12.3, 4, 1.1), surface: "on the hall table" },
  // Playroom
  { id: "ptable", floor: 2, room: "playroom", kind: "table", rect: r(30, 22, 6, 3.5), surface: "on the playroom table" },
  { id: "bookshelf", floor: 2, room: "playroom", kind: "shelf", rect: r(38.4, 18, 1.3, 10), surface: "on the playroom bookshelf" },
];

export const FURNITURE_BY_ID: Record<string, Furniture> = Object.fromEntries(FURNITURE.map((f) => [f.id, f]));
export const SURFACES = FURNITURE.filter((f) => f.surface);

export const CAMERAS: Camera[] = [
  { id: "cam-entry", name: "Entry cam", floor: 1, x: 12.6, y: 29.4, dir: deg(-40), fov: deg(100), range: 16, rooms: ["foyer"] },
  { id: "cam-living", name: "Living room cam", floor: 1, x: 55.4, y: 29.4, dir: deg(-150), fov: deg(85), range: 32, rooms: ["living"] },
  { id: "cam-kitchen", name: "Kitchen cam", floor: 1, x: 20.6, y: 0.6, dir: deg(22), fov: deg(95), range: 34, rooms: ["kitchen", "dining"] },
  { id: "cam-hall", name: "Upstairs hall cam", floor: 2, x: 12.6, y: 14, dir: deg(8), fov: deg(70), range: 30, rooms: ["hall", "playroom"] },
];

export function inRect(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

export function roomAt(floor: FloorId, x: number, y: number): Room | undefined {
  return ROOMS.find((room) => room.floor === floor && room.rects.some((rect) => inRect(rect, x, y)));
}

/** The camera that sees this point, if any. */
export function cameraSeeing(floor: FloorId, x: number, y: number, roomId?: string): Camera | undefined {
  const room = roomId ?? roomAt(floor, x, y)?.id;
  if (!room) return undefined;
  return CAMERAS.find((cam) => {
    if (cam.floor !== floor || !cam.rooms.includes(room)) return false;
    const dx = x - cam.x;
    const dy = y - cam.y;
    if (Math.hypot(dx, dy) > cam.range) return false;
    let diff = Math.atan2(dy, dx) - cam.dir;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    return Math.abs(diff) <= cam.fov / 2;
  });
}

export function roomCenter(room: Room): { x: number; y: number } {
  const rect = room.rects[0];
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

/** A spot just in front of a piece of furniture, where someone stands to reach it. */
export function accessPoint(f: Furniture): { x: number; y: number } {
  const room = ROOM_BY_ID[f.room];
  const c = roomCenter(room);
  const rect = f.rect;
  const px = Math.min(Math.max(c.x, rect.x), rect.x + rect.w);
  const py = Math.min(Math.max(c.y, rect.y), rect.y + rect.h);
  let dx = px - (rect.x + rect.w / 2);
  let dy = py - (rect.y + rect.h / 2);
  // Step out from the edge that faces the room's middle.
  if (Math.abs(dx) / rect.w > Math.abs(dy) / rect.h) {
    dx = Math.sign(dx) || 1;
    dy = 0;
  } else {
    dy = Math.sign(dy) || 1;
    dx = 0;
  }
  const x = dx ? (dx > 0 ? rect.x + rect.w + 1.1 : rect.x - 1.1) : px;
  const y = dy ? (dy > 0 ? rect.y + rect.h + 1.1 : rect.y - 1.1) : py;
  return { x, y };
}

/** Rooms with no camera, and why. */
export function coverageNote(room: Room): string {
  if (CAMERAS.some((c) => c.rooms.includes(room.id))) {
    return `Watched by ${CAMERAS.filter((c) => c.rooms.includes(room.id)).map((c) => c.name).join(", ")}`;
  }
  if (room.privacy === "bedroom") return "Not watched: bedroom, private on purpose";
  if (room.privacy === "bathroom") return "Not watched: bathroom, private on purpose";
  return "Not watched: no camera here";
}

export interface WallSeg {
  horizontal: boolean;
  at: number;
  a: number;
  b: number;
  exterior: boolean;
}

/** Every wall on a floor: wherever two different rooms (or a room and outside)
 * meet, minus door openings. Shared walls come out once. */
export function wallSegments(floor: FloorId): WallSeg[] {
  const rooms = ROOMS.filter((r) => r.floor === floor);
  const doors = DOORS.filter((d) => d.floor === floor);
  const out: WallSeg[] = [];
  for (const horizontal of [true, false]) {
    const lines = new Set<number>();
    for (const room of rooms) for (const r of room.rects) for (const v of horizontal ? [r.y, r.y + r.h] : [r.x, r.x + r.w]) lines.add(v);
    for (const at of lines) {
      const cuts = new Set<number>();
      for (const room of rooms) {
        for (const r of room.rects) {
          const onLine = horizontal ? r.y === at || r.y + r.h === at : r.x === at || r.x + r.w === at;
          if (onLine) for (const v of horizontal ? [r.x, r.x + r.w] : [r.y, r.y + r.h]) cuts.add(v);
        }
      }
      const lineDoors = doors.filter((d) => (d.wall === "h") === horizontal && (horizontal ? d.y : d.x) === at);
      for (const d of lineDoors) {
        const c = horizontal ? d.x : d.y;
        cuts.add(c - d.width / 2);
        cuts.add(c + d.width / 2);
      }
      const sorted = [...cuts].sort((p, q) => p - q);
      let cur: WallSeg | null = null;
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (b - a < 1e-3) continue;
        const mid = (a + b) / 2;
        const A = horizontal ? roomAt(floor, mid, at - 0.05) : roomAt(floor, at - 0.05, mid);
        const B = horizontal ? roomAt(floor, mid, at + 0.05) : roomAt(floor, at + 0.05, mid);
        const door = lineDoors.some((d) => Math.abs(mid - (horizontal ? d.x : d.y)) < d.width / 2);
        const wall = A?.id !== B?.id && !door;
        if (!wall) {
          cur = null;
          continue;
        }
        const exterior = !A || !B || !!A.outside !== !!B.outside;
        if (cur && cur.b === a && cur.exterior === exterior) cur.b = b;
        else {
          cur = { horizontal, at, a, b, exterior };
          out.push(cur);
        }
      }
    }
  }
  return out;
}
