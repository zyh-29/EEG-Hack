/**
 * The static 3D house: floors, walls with windows and doors, the stair,
 * the stairwell railing, roof and yard. Built from boxes in feet, then baked
 * into a handful of meshes per part.
 *
 * Plan x -> world X, plan y -> world Z (toward the street); the plan's centre
 * is the origin. Floor 1 sits at y = 0, floor 2 at FLOOR2_Y.
 */
import * as THREE from "three";
import {
  CAMERAS,
  CEILING,
  DOORS,
  FLOOR2_Y,
  PLAN_H,
  PLAN_W,
  ROOMS,
  STAIR,
  STAIRWELL,
  roomAt,
  wallSegments,
  type FloorId,
  type Rect,
} from "./house";
import { bake, type Kit } from "./kit3d";
import { buildFurniture } from "./furniture3d";
import {
  carpetTexture,
  concreteTexture,
  floorLabelTexture,
  grassTexture,
  hatchTexture,
  shingleTexture,
  sidingTexture,
  tileTexture,
  woodTexture,
} from "./textures3d";

export const wx = (x: number) => x - PLAN_W / 2;
export const wz = (y: number) => y - PLAN_H / 2;
export const GRADE = -1;

export type SideId = "n" | "s" | "e" | "w";
export const SIDES: SideId[] = ["n", "s", "e", "w"];
/** Outward direction of each side, in world x/z. */
export const SIDE_NORMAL: Record<SideId, [number, number]> = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };

export interface FloorBuild {
  /** Floor finishes (and, upstairs, the floor structure). */
  base: THREE.Group;
  /** Interior walls, doors, furniture. */
  interior: THREE.Group;
  /** Exterior walls per side: full height, and cut low for the dollhouse view. */
  sides: Record<SideId, { full: THREE.Group; cut: THREE.Group }>;
  /** Room names painted on the floor. */
  labels: THREE.Group;
}

const WATCHED = new Set(CAMERAS.flatMap((c) => c.rooms));
const INT_T = 0.38;
/** Exterior wall: from 0.17 ft inside the plan line to 0.4 ft outside it. */
const EXT_IN = 0.17;
const EXT_CORE = 0.22;
const EXT_OUT = 0.42;
const CUT_H = 2.3;
const DOOR_H = 6.9;

interface Win {
  floor: FloorId;
  side: SideId;
  at: number;
  c: number;
  w: number;
  sill: number;
  head: number;
}
const win = (floor: FloorId, side: SideId, at: number, c: number, w: number, sill = 2.6, head = 7): Win => ({ floor, side, at, c, w, sill, head });

const WINDOWS: Win[] = [
  win(1, "w", 0, 8, 2.5, 4.2, 6.4),
  win(1, "w", 0, 17, 2.5, 4.2, 6.4),
  win(1, "n", 0, 16.4, 2.5, 4.4, 6.6),
  win(1, "n", 0, 31, 4, 3.8, 6.9),
  win(1, "n", 0, 44, 3, 3.4),
  win(1, "n", 0, 50, 3, 3.4),
  win(1, "e", 56, 7.5, 4),
  win(1, "s", 30, 31, 4),
  win(1, "s", 30, 43, 6, 3.3),
  win(1, "s", 30, 53, 3.5),
  win(1, "e", 56, 22.5, 5, 2.4),
  win(1, "s", 30, 21.75, 2, 3),
  win(1, "s", 30, 25.4, 2.2, 3.6),
  win(1, "w", 12, 27.3, 2, 3.5),
  win(2, "n", 0, 19.2, 2.6, 3.6),
  win(2, "n", 0, 23.2, 3, 3.4),
  win(2, "w", 12, 9.5, 3, 3.2),
  win(2, "n", 0, 33.3, 2.6, 3.4),
  win(2, "n", 0, 37.25, 2.6, 3.8),
  win(2, "n", 0, 42.6, 2.2, 3.4),
  win(2, "n", 0, 53.4, 2.2, 3.4),
  win(2, "e", 56, 9, 5),
  win(2, "e", 56, 24.5, 3, 4.5, 6.8),
  win(2, "s", 30, 16, 2.5, 4.5, 6.8),
  win(2, "s", 30, 23.5, 3, 2.8),
  win(2, "s", 30, 30.5, 3.5),
  win(2, "s", 30, 36.5, 3.5),
];

/** Where each room's name sits on the floor (clear of furniture). */
const LABEL_AT: Record<string, [number, number]> = {
  garage: [8, 21.6], mudroom: [17, 9.5], kitchen: [29, 12.4], dining: [47, 12.6], halfbath: [15.6, 18.6],
  foyer: [16.2, 24.3], living: [41.5, 19], maya: [20.5, 8], leo: [32, 7.2], primary: [48, 12.8],
  primarybath: [45, 23], hall: [35.5, 14], kidsbath: [16.6, 22.5], playroom: [33.5, 19.4],
};

interface Materials {
  paint: THREE.MeshStandardMaterial;
  siding: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  ceiling: THREE.MeshStandardMaterial;
  floors: Record<string, THREE.MeshStandardMaterial>;
  treadWood: THREE.MeshStandardMaterial;
  rail: THREE.MeshStandardMaterial;
  door: THREE.MeshStandardMaterial;
  concrete: THREE.MeshStandardMaterial;
  shingles: THREE.MeshStandardMaterial;
}

export function makeMaterials(k: Kit): Materials {
  const wood = k.tex(woodTexture(0xc69c6d, 11));
  const darkWood = k.tex(woodTexture(0x9a6b45, 12));
  const kitchenTile = k.tex(tileTexture(0xd9d6cf, 0xb0aca4, 2, 21));
  const bathTile = k.tex(tileTexture(0xeef0f1, 0xc6cacd, 6, 22));
  const slate = k.tex(tileTexture(0x7d7f80, 0x5d5f60, 3, 23));
  const carpet = k.tex(carpetTexture(0xcfc6b8, 31));
  const carpetBlue = k.tex(carpetTexture(0xb7c3cf, 32));
  const concrete = k.tex(concreteTexture(0xb9b6b0, true, 41));
  const siding = k.tex(sidingTexture(0xdfe3e4));
  const shingles = k.tex(shingleTexture(0x55595f));
  return {
    paint: k.mat(0xf1ede6, { rough: 0.9, occluder: true }),
    siding: k.mat(0xffffff, { rough: 0.85, map: siding, occluder: true }),
    trim: k.mat(0xfbfbf8, { rough: 0.5 }),
    glass: k.mat(0x9fc0d8, { rough: 0.05, metal: 0.2, transparent: 0.32 }),
    ceiling: k.mat(0xf4f2ee, { rough: 0.95, occluder: true }),
    floors: {
      wood: k.mat(0xffffff, { rough: 0.55, map: wood, occluder: true }),
      darkwood: k.mat(0xffffff, { rough: 0.5, map: darkWood, occluder: true }),
      kitchen: k.mat(0xffffff, { rough: 0.35, map: kitchenTile, occluder: true }),
      bath: k.mat(0xffffff, { rough: 0.3, map: bathTile, occluder: true }),
      slate: k.mat(0xffffff, { rough: 0.6, map: slate, occluder: true }),
      carpet: k.mat(0xffffff, { rough: 1, map: carpet, occluder: true }),
      carpetBlue: k.mat(0xffffff, { rough: 1, map: carpetBlue, occluder: true }),
      concrete: k.mat(0xffffff, { rough: 0.9, map: concrete, occluder: true }),
    },
    treadWood: k.mat(0xffffff, { rough: 0.5, map: darkWood }),
    rail: k.mat(0x6b4a33, { rough: 0.45 }),
    door: k.mat(0xf6f5f1, { rough: 0.45 }),
    concrete: k.mat(0xffffff, { rough: 0.95, map: concrete }),
    shingles: k.mat(0xffffff, { rough: 0.9, map: shingles, occluder: true }),
  };
}

function finishFor(roomId: string): string {
  if (roomId === "garage") return "concrete";
  if (roomId === "mudroom") return "slate";
  if (roomId === "kitchen") return "kitchen";
  if (roomId === "halfbath" || roomId === "kidsbath" || roomId === "primarybath") return "bath";
  if (roomId === "maya" || roomId === "leo" || roomId === "primary") return "carpet";
  if (roomId === "playroom") return "carpetBlue";
  if (roomId.startsWith("stairs") || roomId === "hall") return "darkwood";
  return "wood";
}

/** Rectangles minus one hole (axis-aligned), for the stairwell. */
function minus(rects: Rect[], hole: Rect): Rect[] {
  const out: Rect[] = [];
  for (const r of rects) {
    const x0 = Math.max(r.x, hole.x);
    const x1 = Math.min(r.x + r.w, hole.x + hole.w);
    const y0 = Math.max(r.y, hole.y);
    const y1 = Math.min(r.y + r.h, hole.y + hole.h);
    if (x0 >= x1 || y0 >= y1) {
      out.push(r);
      continue;
    }
    if (r.x < x0) out.push({ x: r.x, y: r.y, w: x0 - r.x, h: r.h });
    if (x1 < r.x + r.w) out.push({ x: x1, y: r.y, w: r.x + r.w - x1, h: r.h });
    if (r.y < y0) out.push({ x: x0, y: r.y, w: x1 - x0, h: y0 - r.y });
    if (y1 < r.y + r.h) out.push({ x: x0, y: y1, w: x1 - x0, h: r.y + r.h - y1 });
  }
  return out;
}

/** A box laid along a wall line: `a..b` along it, `o0..o1` across it (times `s`). */
function along(k: Kit, parent: THREE.Object3D, horizontal: boolean, at: number, s: number, a: number, b: number, y0: number, y1: number, o0: number, o1: number, m: THREE.Material) {
  if (b - a < 0.005 || y1 - y0 < 0.005) return;
  const len = b - a;
  const thick = Math.abs(o1 - o0);
  const mid = at + (s * (o0 + o1)) / 2;
  if (horizontal) k.box(parent, len, y1 - y0, thick, wx((a + b) / 2), y0, wz(mid), m);
  else k.box(parent, thick, y1 - y0, len, wx(mid), y0, wz((a + b) / 2), m);
}

function sideOf(floor: FloorId, horizontal: boolean, at: number, mid: number): SideId | null {
  const A = horizontal ? roomAt(floor, mid, at - 0.05) : roomAt(floor, at - 0.05, mid);
  const B = horizontal ? roomAt(floor, mid, at + 0.05) : roomAt(floor, at + 0.05, mid);
  if (A && B) return null;
  if (horizontal) return A ? "s" : "n";
  return A ? "e" : "w";
}

export function buildFloor(k: Kit, M: Materials, floor: FloorId): FloorBuild {
  const base = new THREE.Group();
  const interior = new THREE.Group();
  const rawSides = Object.fromEntries(SIDES.map((s) => [s, { full: new THREE.Group(), cut: new THREE.Group() }])) as Record<SideId, { full: THREE.Group; cut: THREE.Group }>;
  const labels = new THREE.Group();
  const rooms = ROOMS.filter((r) => r.floor === floor);
  const extH = floor === 1 ? FLOOR2_Y : CEILING;

  // ----- Floors -----
  for (const room of rooms) {
    const rects = room.id === "stairs2" ? minus(room.rects, STAIRWELL) : room.rects;
    for (const r of rects) k.box(base, r.w, 0.1, r.h, wx(r.x + r.w / 2), -0.1, wz(r.y + r.h / 2), M.floors[finishFor(room.id)]);
  }
  if (floor === 1) {
    for (const r of [{ x: 12, y: 0, w: 44, h: 30 }, { x: 0, y: 0, w: 12, h: 24 }]) {
      k.box(base, r.w + 0.6, -GRADE - 0.1, r.h + 0.6, wx(r.x + r.w / 2), GRADE, wz(r.y + r.h / 2), M.concrete);
    }
  } else {
    const slab = minus([{ x: 12, y: 0, w: 44, h: 30 }], STAIRWELL);
    for (const r of slab) k.box(base, r.w, 0.9, r.h, wx(r.x + r.w / 2), -1, wz(r.y + r.h / 2), M.ceiling);
    // the slab's edge round the stairwell, trimmed
    along(k, base, false, STAIRWELL.x, -1, STAIRWELL.y, STAIRWELL.y + STAIRWELL.h, -0.1, 0.02, -0.05, 0.02, M.trim);
    along(k, base, true, STAIRWELL.y + STAIRWELL.h, 1, STAIRWELL.x, STAIRWELL.x + STAIRWELL.w, -0.1, 0.02, -0.02, 0.05, M.trim);
  }

  // Rooms no camera sees: a light hatch over the floor.
  const hatch = k.tex(hatchTexture());
  const hatchMat = (color: number, opacity: number) => {
    const m = new THREE.MeshBasicMaterial({ map: hatch, color, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
    m.userData.uvFt = 2.5;
    return m;
  };
  const hatchPrivate = hatchMat(0x8e6cc8, 0.22);
  const hatchPlain = hatchMat(0x8a8a8e, 0.16);
  for (const room of rooms) {
    if (WATCHED.has(room.id) || room.id.startsWith("stairs")) continue;
    for (const r of room.rects) {
      const mesh = new THREE.Mesh(k.geo(`hp${r.w},${r.h}`, () => new THREE.PlaneGeometry(r.w, r.h).rotateX(-Math.PI / 2)), room.privacy ? hatchPrivate : hatchPlain);
      mesh.position.set(wx(r.x + r.w / 2), 0.012, wz(r.y + r.h / 2));
      mesh.castShadow = false;
      mesh.renderOrder = 1;
      base.add(mesh);
    }
  }

  // ----- Walls -----
  const doors = DOORS.filter((d) => d.floor === floor);
  const doorEdges = new Set(doors.flatMap((d) => [d.wall === "h" ? d.x - d.width / 2 : d.y - d.width / 2, d.wall === "h" ? d.x + d.width / 2 : d.y + d.width / 2].map((v) => `${d.wall}|${d.wall === "h" ? d.y : d.x}|${v}`)));
  for (const seg of wallSegments(floor)) {
    const mid = (seg.a + seg.b) / 2;
    const side = seg.exterior ? sideOf(floor, seg.horizontal, seg.at, mid) : null;
    const key = seg.horizontal ? "h" : "v";
    if (!side) {
      // Interior wall (thicker between the garage and the house).
      const t = seg.exterior ? 0.5 : INT_T;
      const ea = doorEdges.has(`${key}|${seg.at}|${seg.a}`) ? 0 : t / 2;
      const eb = doorEdges.has(`${key}|${seg.at}|${seg.b}`) ? 0 : t / 2;
      along(k, interior, seg.horizontal, seg.at, 1, seg.a - ea, seg.b + eb, 0, CEILING, -t / 2, t / 2, M.paint);
      for (const s of [-1, 1]) along(k, interior, seg.horizontal, seg.at, s, seg.a, seg.b, 0, 0.35, t / 2, t / 2 + 0.04, M.trim);
      continue;
    }
    const s = side === "n" || side === "w" ? -1 : 1;
    const ext = (v: number) => (doorEdges.has(`${key}|${seg.at}|${v}`) ? 0 : EXT_OUT);
    const a = seg.a - ext(seg.a);
    const b = seg.b + ext(seg.b);
    const { full, cut } = rawSides[side];
    const wins = WINDOWS.filter((w) => w.floor === floor && w.side === side && w.at === seg.at && w.c > seg.a && w.c < seg.b).sort((p, q) => p.c - q.c);
    // At a corner the painted core stops behind the other wall's siding, so the two never share a face.
    const core = (v: number) => Math.min(ext(v), EXT_CORE);
    const solid = (g: THREE.Object3D, p: number, q: number, y0: number, y1: number) => {
      along(k, g, seg.horizontal, seg.at, s, Math.max(p, seg.a - core(seg.a)), Math.min(q, seg.b + core(seg.b)), y0, y1, -EXT_IN, EXT_CORE, M.paint);
      along(k, g, seg.horizontal, seg.at, s, p, q, y0, y1, EXT_CORE, EXT_OUT, M.siding);
      if (y0 === 0) along(k, g, seg.horizontal, seg.at, s, Math.max(p, seg.a), Math.min(q, seg.b), 0, 0.35, -EXT_IN - 0.04, -EXT_IN, M.trim);
    };
    let cur = a;
    for (const w of wins) {
      const p = w.c - w.w / 2;
      const q = w.c + w.w / 2;
      solid(full, cur, p, 0, extH);
      solid(full, p, q, 0, w.sill);
      solid(full, p, q, w.head, extH);
      windowUnit(k, M, full, seg.horizontal, seg.at, s, w);
      cur = q;
    }
    solid(full, cur, b, 0, extH);
    solid(cut, a, b, 0, CUT_H);
    // The cut top reads as a section: a dark cap, a hair inside the wall faces.
    along(k, cut, seg.horizontal, seg.at, s, a + 0.01, b - 0.01, CUT_H, CUT_H + 0.02, -EXT_IN + 0.01, EXT_OUT - 0.01, k.mat(0x8f8a84, { rough: 0.9 }));
  }

  // ----- Doors -----
  for (const d of doors) {
    if (d.open) continue;
    const horizontal = d.wall === "h";
    const at = horizontal ? d.y : d.x;
    const c = horizontal ? d.x : d.y;
    const p = c - d.width / 2;
    const q = c + d.width / 2;
    if (d.exterior) {
      const side = sideOf(floor, horizontal, at, c)!;
      const s = side === "n" || side === "w" ? -1 : 1;
      const g = rawSides[side].full;
      const garage = d.a === "garage";
      const head = garage ? 7.5 : 7.2;
      along(k, g, horizontal, at, s, p, q, head, extH, -EXT_IN, EXT_CORE, M.paint);
      along(k, g, horizontal, at, s, p, q, head, extH, EXT_CORE, EXT_OUT, M.siding);
      if (garage) {
        const gd = k.mat(0xf3f3f0, { rough: 0.55 });
        along(k, g, horizontal, at, s, p, q, 0, head, 0.05, 0.2, gd);
        for (let i = 1; i < 4; i++) along(k, g, horizontal, at, s, p, q, (head / 4) * i - 0.03, (head / 4) * i + 0.03, 0.2, 0.23, k.mat(0xc9c9c4, { rough: 0.6 }));
        for (let i = 0; i < 4; i++) {
          const wp = p + 0.5 + i * ((d.width - 1) / 4);
          along(k, g, horizontal, at, s, wp + 0.1, wp + (d.width - 1) / 4 - 0.1, head * 0.78, head * 0.95, 0.2, 0.22, M.glass);
        }
      } else {
        const front = k.mat(0x2f4a68, { rough: 0.4 });
        along(k, g, horizontal, at, s, p + 0.15, q - 0.15, 0, head - 0.15, 0.0, 0.17, front);
        for (const [y0, y1] of [[0.6, 3.0], [3.4, 6.4]] as const) {
          along(k, g, horizontal, at, s, p + 0.45, c - 0.12, y0, y1, 0.17, 0.21, front);
          along(k, g, horizontal, at, s, c + 0.12, q - 0.45, y0, y1, 0.17, 0.21, front);
        }
        along(k, g, horizontal, at, s, q - 0.55, q - 0.4, 3.1, 3.5, 0.21, 0.32, k.mat(0xc9a44a, { rough: 0.3, metal: 0.8 }));
        // casing
        along(k, g, horizontal, at, s, p - 0.4, p, 0, head + 0.4, EXT_OUT, EXT_OUT + 0.08, M.trim);
        along(k, g, horizontal, at, s, q, q + 0.4, 0, head + 0.4, EXT_OUT, EXT_OUT + 0.08, M.trim);
        along(k, g, horizontal, at, s, p - 0.5, q + 0.5, head, head + 0.5, EXT_OUT, EXT_OUT + 0.1, M.trim);
        // porch light
        along(k, g, horizontal, at, s, q + 0.7, q + 1.0, 5.6, 6.3, EXT_OUT, EXT_OUT + 0.3, k.mat(0xfff0c8, { emissive: 0.8 }));
      }
      continue;
    }
    // Interior: header over the opening, casing both sides, and a leaf swung open.
    const ra = ROOMS.find((r) => r.id === d.a);
    const rb = ROOMS.find((r) => r.id === d.b);
    const t = !!ra?.outside !== !!rb?.outside ? 0.5 : INT_T;
    const wide = d.width > 3.3;
    const head = wide ? 7.6 : DOOR_H;
    along(k, interior, horizontal, at, 1, p, q, head, CEILING, -t / 2, t / 2, M.paint);
    for (const s of [-1, 1]) {
      along(k, interior, horizontal, at, s, p - 0.3, p, 0, head + 0.3, t / 2, t / 2 + 0.05, M.trim);
      along(k, interior, horizontal, at, s, q, q + 0.3, 0, head + 0.3, t / 2, t / 2 + 0.05, M.trim);
      along(k, interior, horizontal, at, s, p - 0.3, q + 0.3, head, head + 0.3, t / 2, t / 2 + 0.05, M.trim);
    }
    along(k, interior, horizontal, at, 1, p, p + 0.06, 0, head, -t / 2, t / 2, M.trim);
    along(k, interior, horizontal, at, 1, q - 0.06, q, 0, head, -t / 2, t / 2, M.trim);
    if (!wide) {
      const probe = horizontal ? roomAt(floor, c, at + 0.6) : roomAt(floor, at + 0.6, c);
      const sgn = probe?.id === d.b ? 1 : -1;
      const hinge = new THREE.Group();
      const hx = horizontal ? p + 0.08 : at;
      const hy = horizontal ? at : p + 0.08;
      hinge.position.set(wx(hx), 0, wz(hy));
      const leafW = d.width - 0.16;
      const angle = THREE.MathUtils.degToRad(82);
      if (horizontal) {
        hinge.rotation.y = -sgn * angle;
        k.box(hinge, leafW, DOOR_H - 0.05, 0.13, leafW / 2, 0, 0, M.door);
        k.box(hinge, leafW - 0.5, 2.3, 0.15, leafW / 2, 3.9, 0, M.door);
        k.box(hinge, leafW - 0.5, 2.5, 0.15, leafW / 2, 0.6, 0, M.door);
        k.sphere(hinge, 0.07, leafW - 0.25, 3.1, sgn * 0.12, k.mat(0xb8b8b8, { rough: 0.2, metal: 0.9 }), 8);
      } else {
        hinge.rotation.y = sgn * angle;
        k.box(hinge, 0.13, DOOR_H - 0.05, leafW, 0, 0, leafW / 2, M.door);
        k.box(hinge, 0.15, 2.3, leafW - 0.5, 0, 3.9, leafW / 2, M.door);
        k.box(hinge, 0.15, 2.5, leafW - 0.5, 0, 0.6, leafW / 2, M.door);
      }
      interior.add(hinge);
    }
  }

  buildFurniture(k, floor, interior);
  if (floor === 2) railing(k, M, interior);

  // ----- Room names on the floor -----
  for (const room of rooms) {
    const at = LABEL_AT[room.id];
    if (!at) continue;
    const sub = WATCHED.has(room.id) ? null : room.privacy ? "not watched · private" : "not watched";
    const { tex, aspect } = floorLabelTexture(room.name, sub);
    k.tex(tex);
    const h = sub ? 2.7 : 1.8;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(h * aspect, h).rotateX(-Math.PI / 2), mat);
    mesh.position.set(wx(at[0]), 0.06, wz(at[1]));
    mesh.renderOrder = 2;
    labels.add(mesh);
  }

  const sides = Object.fromEntries(SIDES.map((s) => [s, { full: bake(rawSides[s].full), cut: bake(rawSides[s].cut) }])) as FloorBuild["sides"];
  return { base: bake(base), interior: bake(interior), sides, labels };
}

/** Double-hung window: trim, jambs, sill, sashes and glass. */
function windowUnit(k: Kit, M: Materials, g: THREE.Object3D, horizontal: boolean, at: number, s: number, w: Win) {
  const p = w.c - w.w / 2;
  const q = w.c + w.w / 2;
  const { sill, head } = w;
  const tr = M.trim;
  // jamb liners
  along(k, g, horizontal, at, s, p, p + 0.06, sill, head, -EXT_IN, EXT_OUT, tr);
  along(k, g, horizontal, at, s, q - 0.06, q, sill, head, -EXT_IN, EXT_OUT, tr);
  along(k, g, horizontal, at, s, p, q, head - 0.06, head, -EXT_IN, EXT_OUT, tr);
  // sill: stool inside, ledge outside
  along(k, g, horizontal, at, s, p - 0.15, q + 0.15, sill - 0.06, sill + 0.02, -EXT_IN - 0.25, EXT_OUT + 0.2, tr);
  // exterior trim
  along(k, g, horizontal, at, s, p - 0.32, p, sill, head + 0.05, EXT_OUT, EXT_OUT + 0.07, tr);
  along(k, g, horizontal, at, s, q, q + 0.32, sill, head + 0.05, EXT_OUT, EXT_OUT + 0.07, tr);
  along(k, g, horizontal, at, s, p - 0.42, q + 0.42, head, head + 0.42, EXT_OUT, EXT_OUT + 0.1, tr);
  // interior casing
  along(k, g, horizontal, at, s, p - 0.25, p, sill - 0.3, head + 0.25, -EXT_IN - 0.05, -EXT_IN, tr);
  along(k, g, horizontal, at, s, q, q + 0.25, sill - 0.3, head + 0.25, -EXT_IN - 0.05, -EXT_IN, tr);
  along(k, g, horizontal, at, s, p - 0.25, q + 0.25, head, head + 0.25, -EXT_IN - 0.05, -EXT_IN, tr);
  // glass + sash frames (two sashes; wide windows get mullions)
  along(k, g, horizontal, at, s, p + 0.05, q - 0.05, sill - 0.01, head - 0.05, 0.08, 0.11, M.glass);
  const fr = 0.12;
  const midY = (sill + head) / 2;
  along(k, g, horizontal, at, s, p + 0.06, q - 0.06, sill, sill + fr, 0.02, 0.17, tr);
  along(k, g, horizontal, at, s, p + 0.06, q - 0.06, head - 0.06 - fr, head - 0.06, 0.02, 0.17, tr);
  along(k, g, horizontal, at, s, p + 0.06, q - 0.06, midY - fr / 2, midY + fr / 2, 0.02, 0.17, tr);
  along(k, g, horizontal, at, s, p + 0.06, p + 0.06 + fr, sill, head, 0.02, 0.17, tr);
  along(k, g, horizontal, at, s, q - 0.06 - fr, q - 0.06, sill, head, 0.02, 0.17, tr);
  const panes = w.w > 4.5 ? 3 : w.w > 3.2 ? 2 : 1;
  for (let i = 1; i < panes; i++) {
    const x = p + (w.w * i) / panes;
    along(k, g, horizontal, at, s, x - fr / 2, x + fr / 2, sill, head, 0.02, 0.17, tr);
  }
}

/** Guard rail round the upstairs stairwell, newel posts at the corners. */
function railing(k: Kit, M: Materials, g: THREE.Object3D) {
  const x0 = STAIRWELL.x;
  const y0 = STAIRWELL.y;
  const y1 = STAIRWELL.y + STAIRWELL.h;
  const x1 = STAIRWELL.x + STAIRWELL.w;
  const H = 3;
  const run = (ax: number, ay: number, bx: number, by: number) => {
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.round(len / 0.38));
    for (let i = 1; i < n; i++) {
      const t = i / n;
      k.box(g, 0.1, H - 0.2, 0.1, wx(ax + (bx - ax) * t), 0.1, wz(ay + (by - ay) * t), M.trim);
    }
    const horiz = ay === by;
    const cx = wx((ax + bx) / 2);
    const cz = wz((ay + by) / 2);
    k.rbox(g, horiz ? len : 0.28, 0.16, horiz ? 0.28 : len, 0.05, cx, H - 0.1, cz, M.rail);
    k.box(g, horiz ? len : 0.18, 0.1, horiz ? 0.18 : len, cx, 0, cz, M.trim);
  };
  run(x0 - 0.1, y0 + 0.2, x0 - 0.1, y1 + 0.1);
  run(x0 - 0.1, y1 + 0.1, x1, y1 + 0.1);
  for (const [px, py] of [[x0 - 0.1, y0 + 0.2], [x0 - 0.1, y1 + 0.1]] as const) {
    k.box(g, 0.42, H + 0.4, 0.42, wx(px), 0, wz(py), M.trim);
    k.rbox(g, 0.55, 0.14, 0.55, 0.04, wx(px), H + 0.4, wz(py), M.rail);
  }
}

/** The flight from the front hall up to the stairwell: treads, risers, stringers, balustrade. */
export function buildStairs(k: Kit, M: Materials): THREE.Group {
  const g = new THREE.Group();
  const { x: X0, w, tread, risers, foot, top } = STAIR;
  const rise = FLOOR2_Y / risers;
  const X1 = X0 + w;
  const treads = risers - 1;
  const run = foot - top;
  // Solid carriage under the steps (a closet under the stair), painted.
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  for (let i = 1; i <= treads; i++) {
    shape.lineTo((i - 1) * tread, i * rise - 0.1);
    shape.lineTo(i * tread, i * rise - 0.1);
  }
  shape.lineTo(run, FLOOR2_Y - 0.9);
  shape.lineTo(run, 0);
  shape.closePath();
  const carriage = new THREE.ExtrudeGeometry(shape, { depth: w - 0.02, bevelEnabled: false });
  carriage.rotateY(Math.PI / 2);
  carriage.translate(wx(X0 + 0.01), 0, wz(foot));
  const cm = new THREE.Mesh(carriage, M.paint);
  cm.castShadow = cm.receiveShadow = true;
  g.add(cm);
  // treads (with nosing) and risers
  for (let i = 1; i <= treads; i++) {
    const yFront = foot - (i - 1) * tread;
    k.box(g, w - 0.05, 0.1, tread + 0.09, wx(X0 + w / 2), i * rise - 0.1, wz(yFront - tread / 2 + 0.045), M.treadWood);
    k.box(g, w - 0.08, rise - 0.1, 0.05, wx(X0 + w / 2), (i - 1) * rise, wz(yFront - 0.02), M.trim);
  }
  k.box(g, w - 0.08, rise, 0.05, wx(X0 + w / 2), treads * rise, wz(top + 0.03), M.trim);
  // closed stringers on both sides, sloped with the flight
  const slope = Math.atan2(rise, tread);
  const L = Math.hypot(run, FLOOR2_Y) + 0.6;
  for (const sx of [X0 - 0.07, X1 + 0.02]) {
    const s = new THREE.Mesh(k.geo("stringer", () => new THREE.BoxGeometry(0.12, 0.95, L)), M.trim);
    s.position.set(wx(sx + 0.03), rise + (run / 2) * Math.tan(slope) - 0.15, wz(foot - run / 2));
    s.rotation.x = slope;
    s.castShadow = s.receiveShadow = true;
    g.add(s);
  }
  // under-stair closet door on the open side
  const dz0 = foot - 11.2 * tread;
  k.box(g, 0.08, 5.8, 2.2, wx(X0 - 0.03), 0, wz(dz0 - 1.1), M.door);
  k.sphere(g, 0.07, wx(X0 - 0.12), 3, wz(dz0 - 0.25), k.mat(0xb8b8b8, { rough: 0.2, metal: 0.9 }), 8);
  // balustrade on the open side: two balusters per tread, a sloped rail, a newel
  const railH = 2.95;
  const nose = (u: number) => rise + u * (rise / tread);
  for (let i = 1; i <= treads; i++) {
    for (const f of [0.28, 0.72]) {
      const u = (i - 1) * tread + f * tread;
      const yb = i * rise;
      const ht = nose(u) + railH - yb - 0.05;
      k.box(g, 0.1, ht, 0.1, wx(X0 + 0.12), yb, wz(foot - u), M.trim);
    }
  }
  const railLen = Math.hypot(run + 0.3, FLOOR2_Y - rise);
  const hr = new THREE.Mesh(k.geo("handrail", () => new THREE.BoxGeometry(0.26, 0.17, railLen)), M.rail);
  hr.position.set(wx(X0 + 0.12), nose(run / 2) + railH, wz(foot - run / 2 + 0.15));
  hr.rotation.x = slope;
  hr.castShadow = true;
  g.add(hr);
  k.box(g, 0.45, 3.9, 0.45, wx(X0 + 0.12), 0, wz(foot + 0.3), M.trim);
  k.rbox(g, 0.58, 0.16, 0.58, 0.05, wx(X0 + 0.12), 3.9, wz(foot + 0.3), M.rail);
  // wall-side handrail on brackets
  const wr = new THREE.Mesh(k.geo("wallrail", () => new THREE.CylinderGeometry(0.08, 0.08, railLen - 1, 10).rotateX(Math.PI / 2)), M.rail);
  wr.position.set(wx(X1 - 0.3), nose(run / 2) + railH - 0.1, wz(foot - run / 2));
  wr.rotation.x = slope;
  g.add(wr);
  return bake(g);
}

/** Roof over the two-storey block, the garage and the porch. Hidden in the cutaway. */
export function buildRoof(k: Kit, M: Materials): THREE.Group {
  const g = new THREE.Group();
  const pitch = 0.5;
  const ov = 1.3;
  const th = 0.35;
  const fascia = M.trim;
  // Main block: ridge along x.
  {
    const base = FLOOR2_Y + CEILING;
    const half = PLAN_H / 2;
    const rise = half * pitch;
    const a = Math.atan(pitch);
    const slopeLen = Math.hypot(half, rise) + ov;
    const x0 = wx(12) - ov;
    const x1 = wx(56) + ov;
    for (const s of [-1, 1]) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, th, slopeLen), M.shingles);
      const cz = s * (half / 2 + (ov * Math.cos(a)) / 2);
      const cy = base + rise / 2 - (ov * Math.sin(a)) / 2 + th / 2;
      m.position.set((x0 + x1) / 2, cy, cz);
      m.rotation.x = s * a;
      m.castShadow = m.receiveShadow = true;
      g.add(m);
      const fz = s * (half + ov * Math.cos(a));
      k.box(g, x1 - x0, 0.5, 0.12, (x0 + x1) / 2, base - ov * Math.sin(a) - 0.2, fz, fascia);
    }
    k.box(g, x1 - x0, 0.25, 0.6, (x0 + x1) / 2, base + rise + 0.15, 0, k.mat(0x3e4247, { rough: 0.8 }));
    for (const x of [wx(12), wx(56)]) {
      const tri = new THREE.Shape([new THREE.Vector2(-half - 0.4, 0), new THREE.Vector2(half + 0.4, 0), new THREE.Vector2(0, rise + 0.2)]);
      const geo = new THREE.ExtrudeGeometry(tri, { depth: 0.55, bevelEnabled: false });
      geo.rotateY(Math.PI / 2);
      geo.translate(x + (x < 0 ? -0.42 : -0.13), base, 0);
      const mesh = new THREE.Mesh(geo, M.siding);
      mesh.castShadow = mesh.receiveShadow = true;
      g.add(mesh);
    }
    // chimney
    k.box(g, 2.2, 9, 2.6, wx(50), base + 1, wz(8), k.mat(0x8c4a3c, { rough: 0.9 }));
  }
  // Garage: ridge along z, gable facing the street.
  {
    const base = FLOOR2_Y;
    const half = 6;
    const rise = half * pitch;
    const a = Math.atan(pitch);
    const slopeLen = Math.hypot(half, rise) + ov;
    const z0 = wz(0) - ov;
    const z1 = wz(24) + ov;
    for (const s of [-1, 1]) {
      const len = s > 0 ? Math.hypot(half, rise) : slopeLen;
      const m = new THREE.Mesh(new THREE.BoxGeometry(len, th, z1 - z0), M.shingles);
      const cx = wx(6) + s * (s > 0 ? half / 2 : half / 2 + (ov * Math.cos(a)) / 2);
      const cy = base + rise / 2 - (s > 0 ? 0 : (ov * Math.sin(a)) / 2) + th / 2;
      m.position.set(cx, cy, (z0 + z1) / 2);
      m.rotation.z = -s * a;
      m.castShadow = m.receiveShadow = true;
      g.add(m);
    }
    for (const z of [wz(0), wz(24)]) {
      const tri = new THREE.Shape([new THREE.Vector2(-half - 0.4, 0), new THREE.Vector2(half, 0), new THREE.Vector2(0, rise + 0.2)]);
      const geo = new THREE.ExtrudeGeometry(tri, { depth: 0.55, bevelEnabled: false });
      geo.translate(wx(6), base, z + (z < 0 ? -0.42 : -0.13));
      const mesh = new THREE.Mesh(geo, M.siding);
      mesh.castShadow = mesh.receiveShadow = true;
      g.add(mesh);
    }
    k.box(g, 0.12, 0.5, z1 - z0, wx(0) - ov * Math.cos(a), base - ov * Math.sin(a) - 0.2, (z0 + z1) / 2, fascia);
  }
  // Porch roof on two columns.
  {
    const x0 = wx(12.8);
    const x1 = wx(19.7);
    const z0 = wz(30) + 0.4;
    const z1 = wz(35);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0 + 0.6, 0.3, z1 - z0 + 0.8), M.shingles);
    roof.position.set((x0 + x1) / 2, 9.4, (z0 + z1) / 2 + 0.2);
    roof.rotation.x = 0.2;
    roof.castShadow = true;
    g.add(roof);
    k.box(g, x1 - x0, 0.6, 0.3, (x0 + x1) / 2, 8.2, z1, fascia);
    for (const x of [x0 + 0.3, x1 - 0.3]) {
      k.box(g, 0.5, 8.3, 0.5, x, 0, z1, M.trim);
      k.box(g, 0.75, 0.3, 0.75, x, 0, z1, M.trim);
    }
  }
  return bake(g);
}

/** Yard, driveway, porch, walk, street, shrubs and trees. The lawn is returned separately (themed). */
export function buildSite(k: Kit, M: Materials, lawn: THREE.MeshStandardMaterial): { site: THREE.Group; ground: THREE.Mesh } {
  const g = new THREE.Group();
  const grass = k.tex(grassTexture());
  grass.repeat.set(260 / 8, 260 / 8);
  lawn.map = grass;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(260, 260).rotateX(-Math.PI / 2), lawn);
  ground.position.y = GRADE;
  ground.receiveShadow = true;

  const conc = M.concrete;
  const asphalt = k.mat(0x3b3d40, { rough: 0.95 });
  // driveway with a short ramp up to the garage slab
  k.box(g, 11, 0.06, 22, wx(6), GRADE, wz(38), conc);
  const ramp = new THREE.Mesh(new THREE.BoxGeometry(11, 0.2, Math.hypot(3, -GRADE)), conc);
  ramp.position.set(wx(6), GRADE / 2 - 0.08, wz(25.5));
  ramp.rotation.x = Math.atan2(-GRADE, 3);
  ramp.receiveShadow = true;
  g.add(ramp);
  // porch deck and steps, front walk
  k.box(g, 7, -GRADE - 0.05, 4.6, wx(16.25), GRADE, wz(32.5), conc);
  k.box(g, 3.6, -GRADE * 0.66, 0.8, wx(16), GRADE, wz(35.2), conc);
  k.box(g, 3.6, -GRADE * 0.33, 0.8, wx(16), GRADE, wz(36), conc);
  k.box(g, 3, 0.05, 11.6, wx(16), GRADE, wz(42.2), conc);
  // sidewalk, curb, street
  k.box(g, 200, 0.07, 5, wx(28), GRADE, wz(50.5), conc);
  k.box(g, 200, 0.3, 0.5, wx(28), GRADE - 0.2, wz(53.2), conc);
  k.box(g, 200, 0.02, 26, wx(28), GRADE - 0.12, wz(66.5), asphalt);
  for (let x = -60; x < 120; x += 12) k.box(g, 6, 0.03, 0.4, wx(x), GRADE - 0.1, wz(66.5), k.mat(0xe8e2c8, { rough: 0.8 }));
  // shrubs along the front
  const shrub = k.mat(0x3f6e3a, { rough: 0.9 });
  const shrub2 = k.mat(0x557f45, { rough: 0.9 });
  const mulch = k.mat(0x5a4030, { rough: 1 });
  k.box(g, 35, 0.08, 2.8, wx(38), GRADE, wz(31.6), mulch);
  k.box(g, 4.5, 0.08, 2.8, wx(22), GRADE, wz(31.6), mulch);
  [21, 23, 28, 33.5, 39, 47, 52, 55].forEach((x, i) => k.sphere(g, 0.9 + (i % 3) * 0.25, wx(x), GRADE + 0.6, wz(31.6), i % 2 ? shrub : shrub2, 12));
  // trees
  const bark = k.mat(0x5b4636, { rough: 0.95 });
  const leaves = [k.mat(0x4c7a3d, { rough: 0.9 }), k.mat(0x5f8c45, { rough: 0.9 })];
  for (const [x, y, s] of [[66, 36, 1], [-9, -6, 1.15], [70, -4, 0.9], [-8, 40, 0.8]] as const) {
    k.cyl(g, 0.45 * s, 0.6 * s, 9 * s, wx(x), GRADE, wz(y), bark, 10);
    const blobs: [number, number, number, number][] = [[0, 11, 0, 4.2], [2.2, 9.5, 1, 3.2], [-2, 9.8, -1, 3.3], [0.5, 13.5, -0.5, 3]];
    blobs.forEach(([bx, by, bz, r], i) => k.sphere(g, r * s, wx(x) + bx * s, GRADE + by * s, wz(y) + bz * s, leaves[i % 2], 12));
  }
  return { site: bake(g), ground };
}
