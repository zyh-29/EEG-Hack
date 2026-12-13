/**
 * Procedural furniture for the 3D house, at real sizes in feet.
 * Every piece is modelled in a local frame (width along x, depth along z,
 * back at -z) and turned so its back is against the nearest wall.
 */
import * as THREE from "three";
import { FURNITURE, ROOM_BY_ID, inRect, type FloorId, type Furniture } from "./house";
import type { Kit } from "./kit3d";

const wx = (x: number) => x - 28;
const wz = (y: number) => y - 15;

/** How high each surface is, in feet: where things set down on it sit. */
export const TOP: Record<string, number> = {
  workbench: 3, mudbench: 1.55, counter: 3, island: 3, dtable: 2.5, sideboard: 2.81, hbvanity: 2.85,
  console: 2.6, shoebench: 1.5, sofa: 1.55, coffeetable: 1.4, tvstand: 1.8, armchair: 1.55, sidetable: 2,
  mayabed: 2.05, mayadesk: 2.5, mayanight: 2, leobed: 2.05, leodesk: 2.5, toychest: 1.85, pbed: 2.2, nightl: 2.1,
  nightr: 2.1, dresser: 2.9, pvanity: 2.85, kbvanity: 2.85, halltable: 2.6, ptable: 1.8, bookshelf: 4.6,
};

type Side = "n" | "s" | "e" | "w";

/** The side of a piece that's against a wall. */
function backSide(f: Furniture): Side {
  if (f.id === "car") return "s";
  if (f.id === "island") return "s";
  const room = ROOM_BY_ID[f.room];
  const cx = f.rect.x + f.rect.w / 2;
  const cy = f.rect.y + f.rect.h / 2;
  const r = room.rects.find((rr) => inRect(rr, cx, cy)) ?? room.rects[0];
  const gaps: [Side, number][] = [
    ["n", f.rect.y - r.y],
    ["s", r.y + r.h - (f.rect.y + f.rect.h)],
    ["w", f.rect.x - r.x],
    ["e", r.x + r.w - (f.rect.x + f.rect.w)],
  ];
  gaps.sort((a, b) => a[1] - b[1]);
  return gaps[0][0];
}

const ROT: Record<Side, number> = { n: 0, s: Math.PI, w: Math.PI / 2, e: -Math.PI / 2 };

interface Mats {
  wood: THREE.MeshStandardMaterial;
  walnut: THREE.MeshStandardMaterial;
  oak: THREE.MeshStandardMaterial;
  white: THREE.MeshStandardMaterial;
  cabinet: THREE.MeshStandardMaterial;
  stone: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  chrome: THREE.MeshStandardMaterial;
  black: THREE.MeshStandardMaterial;
  porcelain: THREE.MeshStandardMaterial;
  fabric: THREE.MeshStandardMaterial;
  fabric2: THREE.MeshStandardMaterial;
  linen: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  mirror: THREE.MeshStandardMaterial;
  lampshade: THREE.MeshStandardMaterial;
}

function mats(k: Kit): Mats {
  return {
    wood: k.mat(0xb08358, { rough: 0.6 }),
    walnut: k.mat(0x5e3f2a, { rough: 0.55 }),
    oak: k.mat(0xc9a87a, { rough: 0.6 }),
    white: k.mat(0xf3f2ee, { rough: 0.5 }),
    cabinet: k.mat(0xeceae4, { rough: 0.45 }),
    stone: k.mat(0xe6e2da, { rough: 0.25 }),
    steel: k.mat(0xc3c7cc, { rough: 0.3, metal: 0.75 }),
    chrome: k.mat(0xd8dce0, { rough: 0.15, metal: 0.9 }),
    black: k.mat(0x1d1e21, { rough: 0.4 }),
    porcelain: k.mat(0xfbfbf9, { rough: 0.2 }),
    fabric: k.mat(0x6f8597, { rough: 0.95 }),
    fabric2: k.mat(0x8ea1b0, { rough: 0.95 }),
    linen: k.mat(0xf4f1ea, { rough: 0.9 }),
    glass: k.mat(0xa9c6da, { rough: 0.05, metal: 0.1, transparent: 0.35 }),
    mirror: k.mat(0xdfe9ef, { rough: 0.05, metal: 0.6 }),
    lampshade: k.mat(0xf6ecd8, { rough: 0.9, emissive: 0.35 }),
  };
}

export function buildFurniture(k: Kit, floor: FloorId, parent: THREE.Object3D) {
  const m = mats(k);
  for (const f of FURNITURE.filter((x) => x.floor === floor)) {
    const side = backSide(f);
    const across = side === "e" || side === "w";
    const W = across ? f.rect.h : f.rect.w;
    const D = across ? f.rect.w : f.rect.h;
    const g = new THREE.Group();
    g.position.set(wx(f.rect.x + f.rect.w / 2), 0, wz(f.rect.y + f.rect.h / 2));
    g.rotation.y = ROT[side];
    piece(k, m, f, W, D, g);
    parent.add(g);
  }
  decor(k, m, floor, parent);
}

function legs4(k: Kit, g: THREE.Object3D, W: number, D: number, h: number, mat: THREE.Material, t = 0.18, inset = 0.12) {
  for (const i of [-1, 1]) for (const j of [-1, 1]) k.box(g, t, h, t, i * (W / 2 - inset - t / 2), 0, j * (D / 2 - inset - t / 2), mat);
}

function knob(k: Kit, g: THREE.Object3D, x: number, y: number, z: number, m: THREE.Material) {
  k.box(g, 0.35, 0.05, 0.06, x, y, z, m);
}

/** Shaker-style base cabinets with drawers, doors and bar pulls. */
function baseCabinets(k: Kit, m: Mats, g: THREE.Object3D, x0: number, x1: number, D: number, h: number, body: THREE.Material, z0 = 0) {
  const W = x1 - x0;
  const cx = (x0 + x1) / 2;
  k.box(g, W - 0.1, 0.35, D - 0.35, cx, 0, z0 - 0.15, m.black);
  k.box(g, W, h - 0.35, D - 0.1, cx, 0.35, z0 - 0.05, body);
  const n = Math.max(1, Math.round(W / 1.6));
  const dw = W / n;
  const front = z0 + D / 2 - 0.1;
  for (let i = 0; i < n; i++) {
    const x = x0 + dw * (i + 0.5);
    k.rbox(g, dw - 0.08, h - 0.35 - 0.65, 0.07, 0.02, x, 0.42, front + 0.03, body);
    k.rbox(g, dw - 0.08, 0.5, 0.07, 0.02, x, h - 0.58, front + 0.03, body);
    knob(k, g, x, h - 0.36, front + 0.1, m.steel);
    k.box(g, 0.05, 0.5, 0.06, x + (i % 2 ? -1 : 1) * (dw / 2 - 0.2), 1.6, front + 0.1, m.steel);
  }
}

function chair(k: Kit, m: Mats, parent: THREE.Object3D, x: number, z: number, rot: number, s = 1, seat: THREE.Material = m.linen, frame: THREE.Material = m.walnut) {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.y = rot;
  g.scale.setScalar(s);
  for (const i of [-1, 1]) for (const j of [-1, 1]) k.box(g, 0.13, 1.45, 0.13, i * 0.62, 0, j * 0.62, frame);
  k.box(g, 1.45, 0.12, 1.45, 0, 1.38, 0, frame);
  k.rbox(g, 1.38, 0.16, 1.36, 0.06, 0, 1.48, 0.02, seat);
  // back: two posts and a curved-looking panel (facing +z means back at -z)
  for (const i of [-1, 1]) k.box(g, 0.13, 1.55, 0.13, i * 0.62, 1.45, -0.62, frame);
  k.rbox(g, 1.35, 0.75, 0.1, 0.04, 0, 2.15, -0.64, frame);
  k.box(g, 1.25, 0.08, 0.08, 0, 1.75, -0.62, frame);
  parent.add(g);
}

function lamp(k: Kit, m: Mats, g: THREE.Object3D, x: number, y: number, z: number, s = 1) {
  k.cyl(g, 0.25 * s, 0.3 * s, 0.06, x, y, z, m.walnut);
  k.cyl(g, 0.05 * s, 0.05 * s, 0.95 * s, x, y, z, m.chrome, 8);
  k.cyl(g, 0.32 * s, 0.45 * s, 0.6 * s, x, y + 0.85 * s, z, m.lampshade, 18);
}

function plant(k: Kit, g: THREE.Object3D, x: number, y: number, z: number, s = 1) {
  const pot = k.mat(0xd8cfc4, { rough: 0.7 });
  const leaf = k.mat(0x4f7d45, { rough: 0.8 });
  const leaf2 = k.mat(0x6a9a52, { rough: 0.8 });
  k.cyl(g, 0.45 * s, 0.34 * s, 0.9 * s, x, y, z, pot, 16);
  k.cyl(g, 0.42 * s, 0.42 * s, 0.05, x, y + 0.86 * s, z, k.mat(0x3a2a20, { rough: 1 }), 16);
  const blobs: [number, number, number, number][] = [
    [0, 1.7, 0, 0.62], [0.35, 2.2, 0.1, 0.45], [-0.3, 2.35, -0.15, 0.48], [0.05, 2.75, 0.2, 0.4], [-0.2, 1.4, 0.3, 0.4],
  ];
  blobs.forEach(([bx, by, bz, r], i) => k.sphere(g, r * s, x + bx * s, y + by * s, z + bz * s, i % 2 ? leaf : leaf2, 10));
}

function rug(k: Kit, g: THREE.Object3D, x: number, z: number, w: number, d: number, color: number, border: number) {
  k.rbox(g, w, 0.04, d, 0.02, x, 0.005, z, k.mat(border, { rough: 1 }));
  k.box(g, w - 0.6, 0.05, d - 0.6, x, 0.005, z, k.mat(color, { rough: 1 }));
}

function piece(k: Kit, m: Mats, f: Furniture, W: number, D: number, g: THREE.Group) {
  const top = TOP[f.id] ?? 2.5;
  switch (f.id) {
    case "counter": {
      // Kitchen run: fridge to the left, range, then the sink under the window.
      baseCabinets(k, m, g, -W / 2, W / 2, D, 2.87, m.cabinet);
      k.box(g, W + 0.05, 0.13, D + 0.05, 0, 2.87, 0.02, m.stone);
      // backsplash
      k.box(g, W, 1.5, 0.04, 0, 3, -D / 2 + 0.02, k.mat(0xf7f6f2, { rough: 0.25 }));
      // sink under the window (plan x 31 -> local 0.5)
      const sx = 0.5;
      k.box(g, 2.5, 0.03, 1.4, sx, 2.995, 0.1, m.steel);
      k.box(g, 2.2, 0.035, 1.15, sx, 3.0, 0.1, k.mat(0x6d7278, { rough: 0.3, metal: 0.6 }));
      k.cyl(g, 0.06, 0.07, 1.1, sx, 3, -0.65, m.chrome, 10);
      k.box(g, 0.08, 0.08, 0.7, sx, 4.0, -0.35, m.chrome);
      // range at plan x 26.5 -> local -4
      const rx = -4;
      k.box(g, 2.5, 2.85, D - 0.05, rx, 0.02, 0, m.steel);
      k.box(g, 2.2, 1.2, 0.05, rx, 0.6, D / 2, k.mat(0x22252a, { rough: 0.1, metal: 0.3 }));
      k.box(g, 2.0, 0.07, 0.1, rx, 2.0, D / 2 + 0.05, m.chrome);
      // cooktop, just proud of the counter around it
      k.box(g, 2.5, 0.14, D - 0.1, rx, 2.88, 0, k.mat(0x111215, { rough: 0.15 }));
      for (const [bx, bz, r] of [[-0.6, -0.4, 0.33], [0.6, -0.4, 0.26], [-0.6, 0.45, 0.26], [0.6, 0.45, 0.33]] as const) {
        k.cyl(g, r, r, 0.03, rx + bx, 3.02, bz, k.mat(0x3a3d42, { rough: 0.5, metal: 0.4 }), 18);
      }
      // hood and upper cabinets (none over the window)
      k.box(g, 2.6, 0.5, 1.6, rx, 5.4, -D / 2 + 0.8, m.steel);
      k.cyl(g, 0.5, 0.9, 1.1, rx, 5.9, -D / 2 + 0.55, m.steel, 4).rotation.y = Math.PI / 4;
      for (const [a, b] of [[-W / 2, -5.3], [-2.7, -1.7], [2.7, W / 2]] as const) {
        const w = b - a;
        const cx = (a + b) / 2;
        k.box(g, w, 2.4, 1.1, cx, 4.7, -D / 2 + 0.55, m.cabinet);
        const n = Math.max(1, Math.round(w / 1.5));
        for (let i = 0; i < n; i++) {
          const x = a + (w / n) * (i + 0.5);
          k.rbox(g, w / n - 0.07, 2.25, 0.06, 0.02, x, 4.77, -D / 2 + 1.1, m.cabinet);
          k.box(g, 0.05, 0.45, 0.06, x + (i % 2 ? -1 : 1) * (w / n / 2 - 0.18), 4.95, -D / 2 + 1.15, m.steel);
        }
      }
      break;
    }
    case "fridge": {
      k.rbox(g, W - 0.1, 6, D - 0.2, 0.08, 0, 0, -0.05, m.steel);
      k.box(g, 0.03, 4.1, 0.05, 0, 1.8, D / 2 - 0.14, m.black);
      k.box(g, W - 0.2, 0.03, 0.05, 0, 1.75, D / 2 - 0.14, m.black);
      for (const i of [-1, 1]) k.cyl(g, 0.04, 0.04, 2.2, i * 0.18, 3, D / 2 - 0.02, m.chrome, 8);
      k.box(g, 1.4, 0.07, 0.1, 0, 1.4, D / 2 - 0.05, m.chrome);
      // cabinet above
      k.box(g, W, 1.2, D - 0.6, 0, 6.2, -0.3, m.cabinet);
      break;
    }
    case "island": {
      // Cabinets face the main counter (+z); stools on the far side (-z).
      baseCabinets(k, m, g, -W / 2, W / 2, D - 1.1, 2.85, k.mat(0x3f5a6e, { rough: 0.5 }), 0.55);
      k.rbox(g, W + 0.1, 0.15, D, 0.03, 0, 2.85, 0, m.stone);
      for (const x of [-2.6, 0, 2.6]) {
        k.cyl(g, 0.6, 0.55, 0.15, x, 2.1, -D / 2 - 0.4, m.walnut, 18);
        for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
          const leg = k.box(g, 0.08, 2.15, 0.08, x + a * 0.38, 0, -D / 2 - 0.4 + b * 0.38, m.black);
          leg.rotation.set(b * 0.06, 0, -a * 0.06);
        }
        k.box(g, 0.9, 0.06, 0.06, x, 0.8, -D / 2 - 0.4, m.black);
        k.rbox(g, 1.0, 0.55, 0.1, 0.04, x, 2.3, -D / 2 - 0.9, m.walnut);
      }
      break;
    }
    case "workbench": {
      k.box(g, W, 0.2, D, 0, 2.8, 0, m.oak);
      legs4(k, g, W, D, 2.8, m.wood, 0.25, 0.05);
      k.box(g, W - 0.3, 0.1, D - 0.3, 0, 0.6, 0, m.oak);
      const bins = [0xd04a3a, 0x3a6fd0, 0x2f9e5b, 0xe0a430];
      for (let i = 0; i < 4; i++) k.rbox(g, W / 4 - 0.25, 0.65, D - 0.6, 0.05, -W / 2 + (W / 4) * (i + 0.5), 0.7, 0, k.mat(bins[i], { rough: 0.6 }));
      // pegboard with tools
      k.box(g, W - 1, 2.6, 0.06, 0, 3.6, -D / 2 + 0.04, k.mat(0xc8a57a, { rough: 0.9 }));
      for (let i = 0; i < 7; i++) {
        const x = -W / 2 + 1.2 + i * ((W - 2.4) / 6);
        k.box(g, 0.08, 0.9 + (i % 3) * 0.25, 0.08, x, 4.3, -D / 2 + 0.12, i % 2 ? m.black : k.mat(0xc0392b, { rough: 0.5 }));
      }
      break;
    }
    case "mudbench": {
      k.box(g, W, 0.15, D, 0, 1.4, 0, m.oak);
      k.box(g, W, 1.4, 0.08, 0, 0, -D / 2 + 0.04, m.white);
      for (const x of [-W / 2 + 0.05, -W / 6, W / 6, W / 2 - 0.05]) k.box(g, 0.08, 1.4, D, x, 0, 0, m.white);
      k.box(g, W, 0.08, D, 0, 0.3, 0, m.white);
      k.box(g, W, 4.6, 0.1, 0, 1.55, -D / 2 + 0.05, m.white);
      k.box(g, W + 0.2, 0.15, D * 0.6, 0, 6.1, -D / 2 + D * 0.3, m.white);
      const coats = [0x8b5a2b, 0x2e4057, 0xb03a2e];
      for (let i = 0; i < 4; i++) {
        const x = -W / 2 + (W / 4) * (i + 0.5);
        k.box(g, 0.08, 0.08, 0.3, x, 5.2, -D / 2 + 0.25, m.black);
        // Neighbouring coats overlap, so every other one hangs a little further out.
        if (i < 3) k.rbox(g, 1.0, 2.2, 0.35, 0.12, x, 3.1 - (i % 2) * 0.05, -D / 2 + 0.35 + (i % 2) * 0.05, k.mat(coats[i], { rough: 0.9 }));
      }
      k.rbox(g, 0.9, 0.35, 0.6, 0.1, -W / 3, 0.38, 0.1, k.mat(0x6b4226, { rough: 0.7 }));
      break;
    }
    case "shoebench": {
      k.rbox(g, W, 0.25, D, 0.06, 0, 1.25, 0, k.mat(0x7c8b74, { rough: 0.95 }));
      k.box(g, W, 0.1, D, 0, 1.15, 0, m.oak);
      for (const x of [-W / 2 + 0.05, 0, W / 2 - 0.05]) k.box(g, 0.1, 1.15, D, x, 0, 0, m.oak);
      k.box(g, W, 0.08, D, 0, 0.05, 0, m.oak);
      const sh = [0x3b3b3b, 0x8a5a3c, 0xd9d9d9];
      for (let i = 0; i < 3; i++) k.rbox(g, 0.4, 0.35, 0.9, 0.12, -W / 3 + i * (W / 3), 0.13, 0.1, k.mat(sh[i], { rough: 0.7 }));
      break;
    }
    case "sideboard": {
      k.box(g, W, 2.2, D, 0, 0.55, 0, m.walnut);
      legs4(k, g, W, D, 0.55, m.black, 0.12, 0.2);
      k.box(g, W + 0.05, 0.06, D + 0.05, 0, 2.75, 0, m.walnut);
      const n = 6;
      for (let i = 0; i < n; i++) {
        const x = -W / 2 + (W / n) * (i + 0.5);
        k.rbox(g, W / n - 0.08, 1.95, 0.05, 0.02, x, 0.67, D / 2, k.mat(0x6e4b33, { rough: 0.5 }));
        k.cyl(g, 0.04, 0.04, 0.05, x + (i % 2 ? -1 : 1) * (W / n / 2 - 0.25), 1.6, D / 2 + 0.05, m.chrome, 8).rotation.x = Math.PI / 2;
      }
      lamp(k, m, g, -W / 2 + 0.8, 2.81, -0.1, 1);
      k.cyl(g, 0.2, 0.15, 0.9, W / 2 - 0.9, 2.81, -0.1, k.mat(0x2e6f8e, { rough: 0.2 }), 14);
      // mirror above
      k.rbox(g, 4, 2.6, 0.12, 0.05, 0, 3.9, -D / 2 + 0.06, k.mat(0xb89a5e, { rough: 0.3, metal: 0.6 }));
      k.box(g, 3.6, 2.2, 0.05, 0, 4.1, -D / 2 + 0.11, m.mirror);
      break;
    }
    case "hbvanity":
    case "pvanity":
    case "kbvanity": {
      const body = k.mat(f.id === "pvanity" ? 0x51606e : 0xe8e4dc, { rough: 0.5 });
      k.box(g, W, 2.53, D - 0.1, 0, 0.2, -0.05, body);
      k.box(g, W - 0.15, 0.2, D - 0.35, 0, 0, -0.15, m.black);
      const n = Math.max(1, Math.round(W / 1.6));
      for (let i = 0; i < n; i++) {
        const x = -W / 2 + (W / n) * (i + 0.5);
        k.rbox(g, W / n - 0.08, 2.4, 0.05, 0.02, x, 0.3, D / 2 - 0.1, body);
        knob(k, g, x, 2.4, D / 2 - 0.05, m.chrome);
      }
      k.box(g, W + 0.05, 0.12, D + 0.05, 0, 2.73, 0, k.mat(0xf2f0ec, { rough: 0.15 }));
      const sinks = f.id === "pvanity" ? [-W / 4, W / 4] : [0];
      for (const x of sinks) {
        const basin = k.cyl(g, 0.6, 0.5, 0.25, x, 2.86, 0.1, m.porcelain, 24);
        basin.scale.z = 0.75;
        const water = k.cyl(g, 0.5, 0.5, 0.02, x, 3.1, 0.1, k.mat(0xb9c6cf, { rough: 0.1 }), 24);
        water.scale.z = 0.75;
        k.cyl(g, 0.05, 0.06, 0.8, x, 2.85, -D / 2 + 0.3, m.chrome, 10);
        k.box(g, 0.07, 0.07, 0.4, x, 3.55, -D / 2 + 0.45, m.chrome);
        // mirror above each sink
        k.rbox(g, Math.min(2.6, W / sinks.length - 0.4), 3, 0.1, 0.06, x, 3.9, -D / 2 + 0.05, k.mat(0x2b2b2e, { rough: 0.4, metal: 0.5 }));
        k.box(g, Math.min(2.6, W / sinks.length - 0.4) - 0.2, 2.8, 0.05, x, 4.0, -D / 2 + 0.11, m.mirror);
        k.cyl(g, 0.12, 0.12, 0.5, x, 6.95, -D / 2 + 0.3, m.lampshade, 10).rotation.z = Math.PI / 2;
      }
      break;
    }
    case "console":
    case "halltable": {
      k.rbox(g, W, 0.12, D, 0.03, 0, top - 0.12, 0, m.walnut);
      k.box(g, W - 0.2, 0.35, D - 0.15, 0, top - 0.47, 0, m.walnut);
      legs4(k, g, W, D, top - 0.12, m.walnut, 0.12, 0.04);
      k.box(g, W - 0.3, 0.06, D - 0.2, 0, 0.5, 0, m.walnut);
      knob(k, g, 0, top - 0.32, D / 2, m.chrome);
      lamp(k, m, g, -W / 2 + 0.45, top, -D / 2 + 0.4, 0.8);
      // framed picture on the wall above
      k.rbox(g, Math.min(W * 0.7, 2.6), 1.8, 0.08, 0.02, 0.4, top + 1.4, -D / 2 + 0.04, m.black);
      k.box(g, Math.min(W * 0.7, 2.6) - 0.3, 1.5, 0.04, 0.4, top + 1.55, -D / 2 + 0.09, k.mat(0x8fb3c9, { rough: 0.8 }));
      break;
    }
    case "sofa": {
      const fab = m.fabric;
      k.rbox(g, W, 1.1, D, 0.15, 0, 0.3, 0, fab);
      for (const i of [-1, 1]) for (const j of [-1, 1]) k.cyl(g, 0.07, 0.05, 0.3, i * (W / 2 - 0.4), 0, j * (D / 2 - 0.35), m.walnut, 8);
      k.rbox(g, W, 2.5, 0.75, 0.2, 0, 0.3, -D / 2 + 0.375, fab);
      for (const i of [-1, 1]) k.rbox(g, 0.75, 1.95, D, 0.22, i * (W / 2 - 0.375), 0.3, 0, fab);
      const n = 4;
      const sw = (W - 1.5) / n;
      for (let i = 0; i < n; i++) {
        const x = -W / 2 + 0.75 + sw * (i + 0.5);
        k.rbox(g, sw - 0.06, 0.4, D - 0.85, 0.12, x, 1.15, 0.38, m.fabric2);
        const back = k.rbox(g, sw - 0.08, 1.35, 0.6, 0.2, x, 1.35, -D / 2 + 0.95, m.fabric2);
        back.rotation.x = -0.12;
      }
      const pillowMat = [k.mat(0xe2b45a, { rough: 0.95 }), k.mat(0xf1ece2, { rough: 0.95 })];
      for (const i of [-1, 1]) {
        const p = k.rbox(g, 1.3, 1.2, 0.35, 0.15, i * (W / 2 - 1.45), 1.5, -D / 2 + 1.35, pillowMat[(i + 1) / 2]);
        p.rotation.set(-0.25, i * 0.25, i * 0.1);
      }
      k.rbox(g, 2.2, 0.08, 1.4, 0.03, W / 2 - 2.3, 1.55, 0.3, k.mat(0x9c4f3a, { rough: 1 }));
      break;
    }
    case "armchair": {
      const fab = k.mat(0x9a7b5f, { rough: 0.95 });
      for (const i of [-1, 1]) for (const j of [-1, 1]) k.cyl(g, 0.07, 0.05, 0.35, i * (W / 2 - 0.35), 0, j * (D / 2 - 0.35), m.walnut, 8);
      k.rbox(g, W, 0.85, D, 0.15, 0, 0.35, 0, fab);
      k.rbox(g, W, 2.4, 0.6, 0.2, 0, 0.35, -D / 2 + 0.3, fab);
      for (const i of [-1, 1]) k.rbox(g, 0.55, 1.75, D, 0.2, i * (W / 2 - 0.275), 0.35, 0, fab);
      k.rbox(g, W - 1.15, 0.38, D - 0.75, 0.12, 0, 1.15, 0.3, k.mat(0xa98a6c, { rough: 0.95 }));
      break;
    }
    case "tvstand": {
      k.box(g, W, 1.45, D, 0, 0.3, 0, m.walnut);
      legs4(k, g, W, D, 0.3, m.black, 0.1, 0.25);
      k.box(g, W + 0.04, 0.06, D + 0.04, 0, 1.74, 0, m.walnut);
      for (let i = 0; i < 4; i++) {
        const x = -W / 2 + (W / 4) * (i + 0.5);
        k.rbox(g, W / 4 - 0.08, 1.25, 0.05, 0.02, x, 0.4, D / 2, k.mat(0x6e4b33, { rough: 0.5 }));
      }
      // 65" TV on a stand, a soundbar, and a plant
      const tvW = 4.8;
      const tvH = 2.75;
      k.box(g, 1.2, 0.05, 0.6, 0, 1.8, -0.1, m.black);
      k.box(g, 0.15, 0.4, 0.1, 0, 1.8, -0.25, m.black);
      k.rbox(g, tvW, tvH, 0.12, 0.03, 0, 2.15, -0.25, m.black);
      k.box(g, tvW - 0.12, tvH - 0.12, 0.02, 0, 2.21, -0.18, k.mat(0x1a2f4a, { rough: 0.15, emissive: 0.25 }));
      k.rbox(g, 3, 0.22, 0.35, 0.08, 0, 1.8, 0.35, m.black);
      plant(k, g, W / 2 - 0.6, 1.8, 0, 0.45);
      break;
    }
    case "coffeetable": {
      k.rbox(g, W, 0.16, D, 0.06, 0, top - 0.16, 0, m.oak);
      legs4(k, g, W, D, top - 0.16, m.walnut, 0.16, 0.1);
      k.box(g, W - 0.5, 0.06, D - 0.5, 0, 0.35, 0, m.oak);
      k.rbox(g, 1, 0.12, 0.8, 0.02, -W / 2 + 1, 0.41, 0, k.mat(0x2e4057, { rough: 0.7 }));
      break;
    }
    case "sidetable":
    case "mayanight":
    case "nightl":
    case "nightr": {
      const body = f.id === "sidetable" ? m.walnut : f.id === "mayanight" ? m.white : m.oak;
      k.box(g, W - 0.1, top - 0.5, D - 0.1, 0, 0.4, 0, body);
      k.rbox(g, W, 0.1, D, 0.03, 0, top - 0.1, 0, body);
      legs4(k, g, W - 0.1, D - 0.1, 0.4, m.walnut, 0.1, 0.02);
      k.box(g, W - 0.3, 0.55, 0.04, 0, top - 0.75, D / 2 - 0.03, body);
      knob(k, g, 0, top - 0.5, D / 2, m.chrome);
      lamp(k, m, g, -W / 4, top, -D / 4, 0.75);
      break;
    }
    case "mayabed":
    case "leobed":
    case "pbed": {
      const frame = f.id === "leobed" ? m.oak : f.id === "mayabed" ? m.white : k.mat(0x7a7f87, { rough: 0.95 });
      const duvet = k.mat(f.id === "mayabed" ? 0xe8a87c : f.id === "leobed" ? 0x4f8fc0 : 0xdfe3e8, { rough: 0.95 });
      legs4(k, g, W, D, 0.35, m.walnut, 0.2, 0.05);
      k.rbox(g, W, 0.6, D, 0.08, 0, 0.3, 0, frame);
      k.rbox(g, W - 0.15, 0.85, D - 0.3, 0.18, 0, 0.85, 0.1, m.linen);
      // duvet over the lower two thirds, hanging over the sides
      const dd = D * 0.7;
      k.rbox(g, W + 0.12, 0.22, dd, 0.1, 0, 1.6, D / 2 - dd / 2 + 0.06, duvet);
      for (const i of [-1, 1]) k.box(g, 0.06, 0.85, dd - 0.2, i * (W / 2 + 0.04), 0.95, D / 2 - dd / 2 + 0.06, duvet);
      k.box(g, W + 0.12, 0.8, 0.06, 0, 1.0, D / 2 + 0.08, duvet);
      // folded-back top edge
      k.rbox(g, W + 0.1, 0.18, 0.5, 0.08, 0, 1.72, D / 2 - dd + 0.3, k.mat(0xffffff, { rough: 0.9 }));
      const pillows = f.id === "pbed" ? [-W / 4, W / 4] : [0];
      const pw = f.id === "pbed" ? W / 2 - 0.35 : W - 1;
      for (const x of pillows) {
        const p = k.rbox(g, pw, 0.42, 1.25, 0.2, x, 1.65, -D / 2 + 1.0, m.linen);
        p.rotation.x = -0.15;
      }
      if (f.id === "pbed") for (const x of [-1, 0, 1]) k.rbox(g, 1.1, 0.9, 0.3, 0.14, x * 1.4, 1.7, -D / 2 + 1.8, k.mat(x ? 0x9fb3c2 : 0xd8b36a, { rough: 0.95 }));
      // headboard
      const hb = f.id === "pbed" ? 4.2 : 3.4;
      k.rbox(g, W + 0.3, hb, 0.3, 0.1, 0, 0, -D / 2 + 0.15, frame);
      if (f.id === "pbed") k.rbox(g, W - 0.4, hb - 1.6, 0.12, 0.08, 0, 1.3, -D / 2 + 0.32, k.mat(0x8d939b, { rough: 1 }));
      break;
    }
    case "mayadesk":
    case "leodesk": {
      k.rbox(g, W, 0.12, D, 0.03, 0, top - 0.12, 0, f.id === "mayadesk" ? m.white : m.oak);
      // drawer pedestal + legs
      k.box(g, 1.3, top - 0.12, D - 0.1, W / 2 - 0.7, 0, 0, m.white);
      for (let i = 0; i < 3; i++) k.box(g, 1.2, 0.7, 0.04, W / 2 - 0.7, 0.1 + i * 0.75, D / 2 - 0.03, m.white);
      for (const j of [-1, 1]) k.box(g, 0.12, top - 0.12, 0.12, -W / 2 + 0.12, 0, j * (D / 2 - 0.12), m.white);
      // laptop / monitor, desk lamp
      if (f.id === "leodesk") {
        k.box(g, 0.6, 0.05, 0.45, -W / 2 + 1.2, top, -D / 2 + 0.5, m.black);
        k.box(g, 0.12, 0.7, 0.12, -W / 2 + 1.2, top, -D / 2 + 0.45, m.black);
        k.rbox(g, 2, 1.2, 0.08, 0.03, -W / 2 + 1.2, top + 0.6, -D / 2 + 0.4, m.black);
        k.box(g, 1.9, 1.1, 0.02, -W / 2 + 1.2, top + 0.65, -D / 2 + 0.36, k.mat(0x2b5d8a, { emissive: 0.3, rough: 0.2 }));
      } else {
        k.rbox(g, 0.9, 0.6, 0.3, 0.05, -W / 2 + 0.8, top, -D / 2 + 0.4, k.mat(0x9b6fb5, { rough: 0.8 }));
      }
      lamp(k, m, g, W / 2 - 0.5, top, -D / 2 + 0.35, 0.6);
      // office chair
      const c = new THREE.Group();
      c.position.set(-W / 6, 0, D / 2 + 0.9);
      c.rotation.y = Math.PI + 0.2;
      const blk = m.black;
      for (let i = 0; i < 5; i++) {
        const arm = k.box(c, 0.1, 0.08, 1.1, 0, 0.15, 0, blk);
        arm.rotation.y = (i / 5) * Math.PI * 2;
        arm.position.set(Math.sin(arm.rotation.y) * 0.55, 0.19, Math.cos(arm.rotation.y) * 0.55);
        k.sphere(c, 0.09, Math.sin(arm.rotation.y) * 1.05, 0.09, Math.cos(arm.rotation.y) * 1.05, blk, 8);
      }
      k.cyl(c, 0.08, 0.08, 1.3, 0, 0.2, 0, m.chrome, 10);
      const seatMat = k.mat(f.id === "mayadesk" ? 0xc8a2d6 : 0x3d6f9e, { rough: 0.9 });
      k.rbox(c, 1.6, 0.3, 1.5, 0.12, 0, 1.4, 0, seatMat);
      k.rbox(c, 1.5, 1.6, 0.22, 0.1, 0, 1.85, -0.75, seatMat);
      g.add(c);
      break;
    }
    case "washer":
    case "dryer": {
      k.rbox(g, W - 0.1, 3.05, D - 0.15, 0.08, 0, 0, -0.05, m.white);
      k.box(g, W - 0.1, 0.4, 0.05, 0, 2.55, D / 2 - 0.1, k.mat(0xdcdcdc, { rough: 0.4 }));
      k.cyl(g, 0.12, 0.12, 0.06, W / 4, 2.7, D / 2 - 0.05, m.chrome, 14).rotation.x = Math.PI / 2;
      const ring = new THREE.Mesh(k.geo("ring", () => new THREE.TorusGeometry(0.68, 0.09, 10, 32)), m.chrome);
      ring.position.set(0, 1.35, D / 2 - 0.08);
      g.add(ring);
      const door = k.cyl(g, 0.62, 0.62, 0.04, 0, 1.35, D / 2 - 0.1, f.id === "washer" ? k.mat(0x6a7f90, { rough: 0.05, metal: 0.2 }) : k.mat(0x30343a, { rough: 0.1 }), 28);
      door.rotation.x = Math.PI / 2;
      door.position.y = 1.35;
      break;
    }
    case "car": {
      const paint = k.mat(0x2f5d8a, { rough: 0.25, metal: 0.55 });
      const L = D;
      k.rbox(g, W - 1.0, 1.9, L - 0.6, 0.55, 0, 0.75, 0, paint);
      k.rbox(g, W - 1.45, 1.6, L * 0.52, 0.45, 0, 2.4, L * 0.06, k.mat(0x1b2430, { rough: 0.05, metal: 0.4 }));
      k.rbox(g, W - 1.5, 0.22, L * 0.46, 0.1, 0, 3.9, L * 0.07, paint);
      for (const i of [-1, 1]) {
        for (const j of [-1, 1]) {
          const tyre = k.cyl(g, 1.05, 1.05, 0.75, i * (W / 2 - 0.75), 0, j * (L / 2 - 3), k.mat(0x18181a, { rough: 0.9 }), 20);
          tyre.rotation.z = Math.PI / 2;
          tyre.position.y = 1.05;
          const rim = k.cyl(g, 0.6, 0.6, 0.78, i * (W / 2 - 0.75), 0, j * (L / 2 - 3), m.steel, 14);
          rim.rotation.z = Math.PI / 2;
          rim.position.y = 1.05;
        }
        k.box(g, 0.9, 0.35, 0.1, i * (W / 2 - 1.3), 1.85, -L / 2 + 0.28, k.mat(0xfff6dc, { emissive: 0.6, rough: 0.2 }));
        k.box(g, 0.9, 0.3, 0.1, i * (W / 2 - 1.3), 1.95, L / 2 - 0.28, k.mat(0xc0281e, { emissive: 0.4, rough: 0.3 }));
      }
      k.box(g, W - 1.0, 0.45, 0.3, 0, 0.7, -L / 2 + 0.4, m.black);
      k.box(g, W - 1.0, 0.45, 0.3, 0, 0.7, L / 2 - 0.4, m.black);
      break;
    }
    case "ptub":
    case "kbtub": {
      k.rbox(g, W, 1.8, D, 0.2, 0, 0, 0, m.porcelain);
      k.rbox(g, W - 0.6, 0.06, D - 0.6, 0.15, 0, 1.75, 0, k.mat(0xcfe2ec, { rough: 0.05 }));
      k.cyl(g, 0.05, 0.05, 0.6, 0, 1.75, -D / 2 + 0.15, m.chrome, 8);
      k.box(g, 0.07, 0.07, 0.4, 0, 2.3, -D / 2 + 0.3, m.chrome);
      if (f.id === "kbtub") {
        // shower: head, rod and a curtain along the open side
        k.box(g, W, 0.05, 0.05, 0, 6.9, D / 2 - 0.2, m.chrome);
        k.box(g, W * 0.45, 5.2, 0.04, -W * 0.27, 1.65, D / 2 - 0.2, k.mat(0x9fd2c9, { rough: 0.9, transparent: 0.85 }));
      } else {
        // glass shower partition at one end
        k.box(g, 0.05, 5, D * 0.5, -W / 2 + 0.05, 1.8, D * 0.25 - 0.1, m.glass);
      }
      break;
    }
    case "hbtoilet": {
      k.rbox(g, 1.5, 1.3, 0.6, 0.06, 0, 1.25, -D / 2 + 0.3, m.porcelain);
      k.rbox(g, 1.55, 0.1, 0.65, 0.04, 0, 2.55, -D / 2 + 0.3, m.porcelain);
      const base = k.cyl(g, 0.45, 0.38, 1.0, 0, 0, 0.1, m.porcelain, 20);
      base.scale.z = 1.3;
      const bowl = k.cyl(g, 0.62, 0.48, 0.45, 0, 0.95, 0.15, m.porcelain, 24);
      bowl.scale.z = 1.3;
      const seat = k.cyl(g, 0.64, 0.64, 0.07, 0, 1.4, 0.15, m.white, 24);
      seat.scale.z = 1.3;
      k.box(g, 0.25, 0.05, 0.05, -0.5, 2.3, -D / 2 + 0.62, m.chrome);
      break;
    }
    case "bookshelf": {
      const frame = m.white;
      for (const i of [-1, 1]) k.box(g, 0.1, top, D, i * (W / 2 - 0.05), 0, 0, frame);
      k.box(g, W, 0.1, D, 0, top - 0.1, 0, frame);
      k.box(g, W, 0.04, 0.04, 0, 0, -D / 2 + 0.02, frame);
      k.box(g, W - 0.1, top - 0.1, 0.05, 0, 0, -D / 2 + 0.03, k.mat(0xe7e3da, { rough: 0.8 }));
      const colors = [0xc0392b, 0x2980b9, 0x27ae60, 0xf39c12, 0x8e44ad, 0x16a085, 0x34495e, 0xd35400, 0xecf0f1];
      const shelves = [0.15, 1.25, 2.35, 3.45];
      let seed = 7;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
      shelves.forEach((y, s) => {
        k.box(g, W - 0.2, 0.08, D - 0.05, 0, y - 0.08, 0, frame);
        let x = -W / 2 + 0.2;
        while (x < W / 2 - 0.4) {
          if (rnd() < 0.08) {
            k.rbox(g, 1.0, 0.75, D - 0.3, 0.05, x + 0.5, y, 0.05, k.mat(colors[(s * 3) % colors.length], { rough: 0.6 }));
            x += 1.15;
            continue;
          }
          const bw = 0.1 + rnd() * 0.1;
          const bh = 0.6 + rnd() * 0.35;
          const b = k.box(g, bw, bh, D - 0.35 - rnd() * 0.15, x + bw / 2, y, 0.05, k.mat(colors[Math.floor(rnd() * colors.length)], { rough: 0.7 }));
          if (rnd() < 0.06) b.rotation.z = 0.25;
          x += bw + 0.01;
          if (rnd() < 0.05) x += 0.6;
        }
      });
      break;
    }
    case "toychest": {
      const body = k.mat(0x4a90c2, { rough: 0.6 });
      k.rbox(g, W, top - 0.25, D, 0.08, 0, 0, 0, body);
      k.rbox(g, W + 0.08, 0.25, D + 0.08, 0.08, 0, top - 0.25, 0, k.mat(0xf2c14e, { rough: 0.6 }));
      for (const i of [-1, 1]) k.box(g, 0.1, 0.12, 0.5, i * (W / 2 + 0.03), top - 0.7, 0, m.black);
      k.sphere(g, 0.35, W / 2 + 0.6, 0.35, 0.3, k.mat(0xe74c3c, { rough: 0.5 }), 16);
      k.rbox(g, 0.5, 0.5, 0.5, 0.06, -W / 2 - 0.6, 0, 0.3, k.mat(0x2ecc71, { rough: 0.6 }));
      break;
    }
    case "dresser": {
      k.box(g, W, top - 0.4, D, 0, 0.4, 0, m.oak);
      legs4(k, g, W, D, 0.4, m.walnut, 0.14, 0.1);
      k.box(g, W + 0.05, 0.08, D + 0.05, 0, top - 0.08, 0, m.oak);
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          const x = -W / 2 + (W / 3) * (c + 0.5);
          const y = 0.5 + r * 0.78;
          k.rbox(g, W / 3 - 0.08, 0.7, 0.05, 0.02, x, y, D / 2, k.mat(0xbf9d70, { rough: 0.55 }));
          knob(k, g, x, y + 0.32, D / 2 + 0.05, m.chrome);
        }
      }
      plant(k, g, W / 2 - 0.6, top, 0, 0.4);
      k.rbox(g, 3, 2.4, 0.1, 0.05, -0.8, top + 0.9, -D / 2 + 0.05, m.walnut);
      k.box(g, 2.7, 2.1, 0.04, -0.8, top + 1.05, -D / 2 + 0.11, k.mat(0xd9b38c, { rough: 0.8 }));
      break;
    }
    case "dtable": {
      k.rbox(g, W, 0.16, D, 0.05, 0, top - 0.16, 0, m.walnut);
      k.box(g, W - 0.8, 0.35, D - 0.8, 0, top - 0.5, 0, m.walnut);
      for (const i of [-1, 1]) for (const j of [-1, 1]) k.cyl(g, 0.12, 0.08, top - 0.16, i * (W / 2 - 0.45), 0, j * (D / 2 - 0.45), m.walnut, 10);
      for (const i of [-1, 0, 1]) for (const j of [-1, 1]) chair(k, m, g, i * 3.0, j * (D / 2 + 0.55), j > 0 ? Math.PI : 0);
      for (const i of [-1, 1]) chair(k, m, g, i * (W / 2 + 0.6), 0, (-i * Math.PI) / 2);
      k.cyl(g, 0.5, 0.35, 0.3, 0.8, top, 0, k.mat(0xe9e4d8, { rough: 0.4 }), 18);
      break;
    }
    case "ptable": {
      const bright = k.mat(0xf2c14e, { rough: 0.5 });
      k.rbox(g, W, 0.12, D, 0.1, 0, top - 0.12, 0, k.mat(0xfafafa, { rough: 0.4 }));
      for (const i of [-1, 1]) for (const j of [-1, 1]) k.cyl(g, 0.12, 0.12, top - 0.12, i * (W / 2 - 0.4), 0, j * (D / 2 - 0.4), bright, 10);
      for (const i of [-1, 1]) for (const j of [-1, 1]) chair(k, m, g, i * 1.4, j * (D / 2 + 0.5), j > 0 ? Math.PI : 0, 0.7, k.mat(i > 0 ? 0x4fa3d1 : 0xe76f51, { rough: 0.6 }), k.mat(0xffffff, { rough: 0.5 }));
      break;
    }
    default: {
      k.box(g, W, top, D, 0, 0, 0, m.wood);
    }
  }
}

/** Rugs, lamps, plants, a pendant: the things that make rooms look lived in. */
function decor(k: Kit, m: Mats, floor: FloorId, g: THREE.Object3D) {
  const at = (x: number, y: number) => [wx(x), wz(y)] as const;
  if (floor === 1) {
    const [lx, lz] = at(43, 23);
    rug(k, g, lx, lz, 13, 8, 0xb9a98f, 0x7a6a55);
    const [dx, dz] = at(47, 7);
    rug(k, g, dx, dz, 13, 8.5, 0x9aa7b4, 0x5d6b78);
    const [fx, fz] = at(17.5, 25.5);
    rug(k, g, fx, fz, 3.4, 6, 0x9c4f3a, 0x5a2a1e);
    const [rx, rz] = at(21.75, 21);
    rug(k, g, rx, rz, 2.6, 8, 0x6e7f8f, 0x3d4a57);
    // dining pendant
    k.cyl(g, 0.02, 0.02, 2.6, dx, 6.4, dz, m.black, 6);
    k.cyl(g, 0.25, 1.1, 0.75, dx, 5.7, dz, k.mat(0x2b2b2e, { rough: 0.5, metal: 0.3 }), 24);
    k.cyl(g, 0.9, 0.9, 0.04, dx, 5.68, dz, k.mat(0xfff1d6, { emissive: 0.8 }), 24);
    // island pendants
    for (const x of [28, 32]) {
      const [px, pz] = at(x, 7.75);
      k.cyl(g, 0.02, 0.02, 2.4, px, 6.6, pz, m.black, 6);
      k.sphere(g, 0.38, px, 6.4, pz, k.mat(0xfff1d6, { emissive: 0.7, rough: 0.3 }), 14);
    }
    // living: floor lamp, plants
    const [ax, az] = at(34.6, 28.6);
    k.cyl(g, 0.4, 0.45, 0.08, ax, 0, az, m.black, 16);
    k.cyl(g, 0.05, 0.05, 5, ax, 0, az, m.black, 8);
    k.cyl(g, 0.55, 0.7, 0.9, ax, 4.9, az, m.lampshade, 18);
    for (const [x, y, s] of [[55, 16, 1.1], [55, 1, 1], [19.2, 29.2, 0.9], [51.5, 18, 0.8]] as const) {
      const [px, pz] = at(x, y);
      plant(k, g, px, 0, pz, s);
    }
    // garage: shelving and bins
    const [sx, sz] = at(11.05, 2);
    for (let i = 0; i < 4; i++) k.box(g, 1.3, 0.08, 3.5, sx, 0.5 + i * 1.6, sz + 1.5, m.steel);
    for (const i of [-1, 1]) for (const j of [-1, 1]) k.box(g, 0.08, 5.4, 0.08, sx + i * 0.6, 0, sz + 1.5 + j * 1.7, m.steel);
    for (let i = 0; i < 3; i++) k.rbox(g, 1.1, 0.9, 1.4, 0.05, sx, 0.58 + i * 1.6, sz + 0.8 + (i % 2) * 1.5, k.mat(0x3c6e91, { rough: 0.6, transparent: undefined }));
  } else {
    const [mx, mz] = at(19.5, 7.5);
    rug(k, g, mx, mz, 6, 4, 0xe6a6b8, 0xc4758d);
    const [lx, lz] = at(33, 7.5);
    rug(k, g, lx, lz, 6, 4, 0x8fb3d9, 0x4a6f99);
    const [px, pz] = at(48, 12);
    rug(k, g, px, pz, 10, 6, 0xd9d2c5, 0xa89d8a);
    const [qx, qz] = at(33, 23.75);
    rug(k, g, qx, qz, 9, 6.5, 0x9fd29a, 0x4f9a4a);
    const [hx, hz] = at(26, 14);
    rug(k, g, hx, hz, 12, 2.4, 0xb59a78, 0x7a5f45);
    const [bx, bz] = at(54.6, 16.5);
    plant(k, g, bx, 0, bz, 0.9);
    // landing: a reading chair by the window
    const [cx, cz] = at(21.7, 28.4);
    const c = new THREE.Group();
    c.position.set(cx, 0, cz);
    c.rotation.y = Math.PI;
    const fab = k.mat(0x7c8b74, { rough: 0.95 });
    k.rbox(c, 2.4, 0.9, 2.3, 0.15, 0, 0.3, 0, fab);
    k.rbox(c, 2.4, 2.4, 0.5, 0.18, 0, 0.3, -0.9, fab);
    for (const i of [-1, 1]) k.rbox(c, 0.45, 1.6, 2.3, 0.18, i * 1.0, 0.3, 0, fab);
    for (const i of [-1, 1]) for (const j of [-1, 1]) k.cyl(c, 0.06, 0.05, 0.3, i * 0.95, 0, j * 0.95, m.walnut, 8);
    g.add(c);
    const [lpx, lpz] = at(21.0, 26.7);
    plant(k, g, lpx, 0, lpz, 0.6);
  }
}
