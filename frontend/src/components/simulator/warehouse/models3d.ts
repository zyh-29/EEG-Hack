/**
 * Low-poly models and the painted floor for the 3D warehouse view.
 * Every builder makes its own geometries and materials, so a whole group can
 * be disposed with disposeTree() without touching anything else.
 *
 * Model axes: +X is "forward" (the sim's heading 0), +Y is up.
 */

import * as THREE from "three";
import { BAY_W, DOCKS, FLOOR_H, FLOOR_W, rackLabel, ZONES } from "./catalog";
import type { Palette } from "./render";
import type { SimState } from "./sim";

/** Any CSS colour string to a THREE.Color (handles names, rgb(), hex). */
export function cssColor(css: string, fallback = "#888888"): THREE.Color {
  try {
    const c = document.createElement("canvas").getContext("2d");
    if (c) {
      c.fillStyle = fallback;
      c.fillStyle = css;
      const v = String(c.fillStyle);
      if (v.startsWith("#")) return new THREE.Color(v);
      const m = v.match(/rgba?\(([^)]+)\)/);
      if (m) {
        const [r, g, b] = m[1].split(",").map((x) => Number.parseFloat(x));
        return new THREE.Color(r / 255, g / 255, b / 255);
      }
    }
  } catch {
    // fall through
  }
  return new THREE.Color(fallback);
}

export function disposeTree(root: THREE.Object3D) {
  const geos = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) geos.add(m.geometry);
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => mats.add(x));
    else if (mat) mats.add(mat);
  });
  for (const g of geos) g.dispose();
  for (const m of mats) {
    for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
    m.dispose();
  }
}

const lambert = (color: THREE.ColorRepresentation, extra: THREE.MeshLambertMaterialParameters = {}) =>
  new THREE.MeshLambertMaterial({ color, ...extra });

function box(w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0, shadow = true): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  return m;
}

/* ---------- People ---------- */

export interface PersonModel {
  root: THREE.Group;
  legs: [THREE.Object3D, THREE.Object3D];
  arms: [THREE.Object3D, THREE.Object3D];
  carry: THREE.Object3D;
  materials: THREE.Material[];
}

const VESTS = [0xff8a00, 0xc8e600, 0xff5a1f, 0xf5d000];

export function buildPerson(id: number): PersonModel {
  const vest = lambert(VESTS[id % VESTS.length], { transparent: true });
  const pants = lambert(0x2b3448, { transparent: true });
  const skin = lambert(id % 2 ? 0xd9a77e : 0x9c6b4a, { transparent: true });
  const helmet = lambert(id % 3 ? 0xf7f7f2 : 0xffd21f, { transparent: true });
  const card = lambert(0xc49a62, { transparent: true });
  const root = new THREE.Group();
  const leg = (z: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(0, 0.85, z);
    pivot.add(box(0.15, 0.85, 0.14, pants, 0, -0.425, 0));
    root.add(pivot);
    return pivot;
  };
  const arm = (z: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(0, 1.42, z);
    pivot.add(box(0.11, 0.58, 0.11, vest, 0, -0.29, 0));
    root.add(pivot);
    return pivot;
  };
  const legs: [THREE.Object3D, THREE.Object3D] = [leg(-0.1), leg(0.1)];
  const arms: [THREE.Object3D, THREE.Object3D] = [arm(-0.28), arm(0.28)];
  root.add(box(0.26, 0.6, 0.44, vest, 0, 1.15, 0));
  const head = new THREE.Mesh(new THREE.IcosahedronGeometry(0.12, 1), skin);
  head.position.y = 1.6;
  head.castShadow = true;
  const hat = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), helmet);
  hat.position.y = 1.64;
  const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.02, 12), helmet);
  brim.position.set(0.03, 1.64, 0);
  root.add(head, hat, brim);
  const carry = box(0.34, 0.3, 0.38, card, 0.3, 1.12, 0);
  carry.visible = false;
  root.add(carry);
  return { root, legs, arms, carry, materials: [vest, pants, skin, helmet, card] };
}

/* ---------- Forklifts ---------- */

export interface ForkliftModel {
  root: THREE.Group;
  carriage: THREE.Object3D;
  load: THREE.Object3D;
  wheels: THREE.Object3D[];
  materials: THREE.Material[];
}

export function buildForklift(): ForkliftModel {
  const paint = lambert(0xf2a900, { transparent: true });
  const dark = lambert(0x2a2b30, { transparent: true });
  const steel = lambert(0x6b6f78, { transparent: true });
  const tyre = lambert(0x151518, { transparent: true });
  const wood = lambert(0xb08452, { transparent: true });
  const card = lambert(0xc49a62, { transparent: true });
  const root = new THREE.Group();
  root.add(box(1.25, 0.55, 0.9, paint, -0.1, 0.48, 0));
  root.add(box(0.32, 0.62, 0.88, dark, -0.72, 0.52, 0));
  root.add(box(0.36, 0.12, 0.42, dark, -0.3, 0.82, 0));
  root.add(box(0.3, 0.38, 0.06, dark, -0.45, 1.0, 0));
  for (const x of [-0.58, 0.2]) for (const z of [-0.4, 0.4]) root.add(box(0.05, 1.32, 0.05, dark, x, 1.4, z));
  root.add(box(0.9, 0.05, 0.86, dark, -0.19, 2.07, 0));
  for (const z of [-0.3, 0.3]) root.add(box(0.07, 2.15, 0.08, steel, 0.6, 1.1, z));
  root.add(box(0.07, 0.07, 0.68, steel, 0.6, 2.15, 0));
  const carriage = new THREE.Group();
  carriage.add(box(0.05, 0.45, 0.72, steel, 0.67, 0.22, 0));
  for (const z of [-0.22, 0.22]) carriage.add(box(0.8, 0.04, 0.1, steel, 1.07, 0.02, z));
  const load = new THREE.Group();
  load.add(box(0.95, 0.12, 0.88, wood, 1.1, 0.1, 0));
  load.add(box(0.85, 0.62, 0.8, card, 1.1, 0.47, 0));
  load.visible = false;
  carriage.add(load);
  root.add(carriage);
  const wheels: THREE.Object3D[] = [];
  const wg = new THREE.CylinderGeometry(0.2, 0.2, 0.16, 12).rotateX(Math.PI / 2);
  for (const x of [-0.5, 0.38]) {
    for (const z of [-0.43, 0.43]) {
      const w = new THREE.Mesh(wg, tyre);
      w.position.set(x, 0.2, z);
      w.castShadow = true;
      wheels.push(w);
      root.add(w);
    }
  }
  return { root, carriage, load, wheels, materials: [paint, dark, steel, tyre, wood, card] };
}

/* ---------- Trucks ---------- */

export const TRAILER_L = 7.2;

export interface TruckModel {
  root: THREE.Group;
  stripe: THREE.MeshLambertMaterial;
}

/** A box truck. Its rear (loading end) is at local z = 0 and it extends along +z. */
export function buildTruck(cabColor: number): TruckModel {
  const root = new THREE.Group();
  const body = lambert(0xf1f1ee);
  const cab = lambert(cabColor);
  const dark = lambert(0x1c1d21);
  const glass = lambert(0x36454f);
  const stripe = lambert(0x0071e3);
  root.add(box(2.5, 2.7, TRAILER_L, body, 0, 2.45, TRAILER_L / 2));
  root.add(box(2.52, 0.35, TRAILER_L - 0.4, stripe, 0, 1.6, TRAILER_L / 2 + 0.1, false));
  root.add(box(2.3, 0.3, TRAILER_L + 2.2, dark, 0, 0.95, TRAILER_L / 2 + 1.1));
  root.add(box(2.4, 2.3, 1.9, cab, 0, 2.0, TRAILER_L + 1.2));
  root.add(box(2.2, 0.9, 0.05, glass, 0, 2.55, TRAILER_L + 2.16, false));
  const wg = new THREE.CylinderGeometry(0.48, 0.48, 0.35, 14).rotateZ(Math.PI / 2);
  for (const z of [0.9, 2.1, TRAILER_L + 1.4]) {
    for (const x of [-1.05, 1.05]) {
      const w = new THREE.Mesh(wg, dark);
      w.position.set(x, 0.48, z);
      w.castShadow = true;
      root.add(w);
    }
  }
  return { root, stripe };
}

/* ---------- Cameras ---------- */

export function buildCameraMount(): THREE.Group {
  const g = new THREE.Group();
  const housing = lambert(0xe9e9ea);
  const dark = lambert(0x222226);
  const head = new THREE.Group();
  head.add(box(0.42, 0.2, 0.2, housing, 0.12, 0, 0, false));
  head.add(box(0.05, 0.16, 0.16, dark, 0.35, 0, 0, false));
  head.add(box(0.5, 0.03, 0.26, housing, 0.12, 0.12, 0, false));
  head.name = "head";
  g.add(head);
  g.add(box(0.05, 0.9, 0.05, dark, -0.05, 0.45, 0, false));
  return g;
}

/* ---------- Floor ---------- */

/** The floor texture spans the floor plus a 1 m margin all round (under the walls). */
export const FLOOR_MARGIN = 1;
const PPM = 40;

/** Paint concrete, zones, labels, dock markings and uncovered bays onto a texture. */
export function paintFloor(s: SimState, pal: Palette, maxAniso: number): THREE.CanvasTexture {
  const W = (FLOOR_W + FLOOR_MARGIN * 2) * PPM;
  const H = (FLOOR_H + FLOOR_MARGIN * 2) * PPM;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  const X = (m: number) => (m + FLOOR_MARGIN) * PPM;
  const dark = pal.dark;

  ctx.fillStyle = dark ? "#393a3f" : "#d3d0c9";
  ctx.fillRect(0, 0, W, H);
  // Slab joints every 4 m
  ctx.strokeStyle = dark ? "rgba(255,255,255,0.05)" : "rgba(0,0,0,0.07)";
  ctx.lineWidth = 2;
  for (let x = 0; x <= FLOOR_W; x += 4) {
    ctx.beginPath();
    ctx.moveTo(X(x), X(0));
    ctx.lineTo(X(x), X(FLOOR_H));
    ctx.stroke();
  }
  for (let y = 0; y <= FLOOR_H; y += 4) {
    ctx.beginPath();
    ctx.moveTo(X(0), X(y));
    ctx.lineTo(X(FLOOR_W), X(y));
    ctx.stroke();
  }

  const zoneColor = { in: pal.accent, out: pal.success, work: pal.warning, label: pal.subtle } as const;
  const font = (m: number, weight = 700) => `${weight} ${Math.round(m * PPM)}px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
  for (const z of ZONES) {
    const col = zoneColor[z.kind];
    if (z.kind !== "label") {
      ctx.fillStyle = col;
      ctx.globalAlpha = dark ? 0.16 : 0.12;
      ctx.fillRect(X(z.x), X(z.y), z.w * PPM, z.h * PPM);
      ctx.globalAlpha = 0.85;
      ctx.strokeStyle = col;
      ctx.lineWidth = 0.1 * PPM;
      ctx.setLineDash([0.5 * PPM, 0.3 * PPM]);
      ctx.strokeRect(X(z.x) + 2, X(z.y) + 2, z.w * PPM - 4, z.h * PPM - 4);
      ctx.setLineDash([]);
    }
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = col;
    ctx.font = font(0.6);
    ctx.textBaseline = "top";
    ctx.fillText(z.label.toUpperCase(), X(z.x) + 0.3 * PPM, X(z.y) + 0.25 * PPM, z.w * PPM - 0.6 * PPM);
    ctx.globalAlpha = 1;
  }

  // Dock markings: a yellow loading box inside each door, with its name.
  for (const d of DOCKS) {
    const y0 = d.kind === "in" ? 0 : FLOOR_H - 1;
    ctx.fillStyle = "#f2c200";
    ctx.globalAlpha = 0.9;
    ctx.fillRect(X(d.x), X(y0), d.width * PPM, 0.12 * PPM);
    ctx.fillRect(X(d.x), X(y0 + 1) - 0.12 * PPM, d.width * PPM, 0.12 * PPM);
    ctx.fillRect(X(d.x), X(y0), 0.12 * PPM, PPM);
    ctx.fillRect(X(d.x + d.width) - 0.12 * PPM, X(y0), 0.12 * PPM, PPM);
    ctx.globalAlpha = 1;
    ctx.fillStyle = dark ? "#f2c200" : "#7a5c00";
    ctx.font = font(0.45);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(d.label, X(d.x + d.width / 2), X(y0 + 0.5));
    ctx.textAlign = "left";
  }

  // Rack aisle names at the start of each rack
  ctx.fillStyle = dark ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.6)";
  ctx.font = font(0.5);
  ctx.textBaseline = "middle";
  for (const r of s.layout.racks) {
    const label = rackLabel(r);
    if (r.dir === "h") {
      ctx.textAlign = "right";
      ctx.fillText(label, X(r.x) - 0.15 * PPM, X(r.y + 0.5));
    } else {
      ctx.textAlign = "center";
      ctx.fillText(label, X(r.x + 0.5), X(r.y) - 0.35 * PPM);
    }
  }
  ctx.textAlign = "left";

  // Bays no camera sees: hatched strip on the floor in front of the shelf face.
  const hatch = document.createElement("canvas");
  hatch.width = hatch.height = 16;
  const hc = hatch.getContext("2d")!;
  hc.strokeStyle = dark ? "rgba(255,120,120,0.55)" : "rgba(180,40,40,0.45)";
  hc.lineWidth = 3;
  hc.beginPath();
  hc.moveTo(-4, 20);
  hc.lineTo(20, -4);
  hc.moveTo(-4, 4);
  hc.lineTo(4, -4);
  hc.moveTo(12, 20);
  hc.lineTo(20, 12);
  hc.stroke();
  const pattern = ctx.createPattern(hatch, "repeat");
  if (pattern) {
    ctx.fillStyle = pattern;
    for (const bay of s.geo.bays) {
      if (bay.seenBy != null || !bay.access) continue;
      const r = s.layout.racks[bay.rack];
      const depth = 0.5;
      if (r.dir === "h") {
        const above = bay.access.y < bay.y;
        ctx.fillRect(X(bay.x), X(above ? bay.y - depth : bay.y + bay.h), BAY_W * PPM, depth * PPM);
      } else {
        const left = bay.access.x < bay.x;
        ctx.fillRect(X(left ? bay.x - depth : bay.x + bay.w), X(bay.y), depth * PPM, BAY_W * PPM);
      }
    }
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

/** A repeating chevron for the locate route, pointing along +u. */
export function chevronTexture(color: string): THREE.CanvasTexture {
  const cv = document.createElement("canvas");
  cv.width = 64;
  cv.height = 64;
  const ctx = cv.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.35;
  ctx.fillRect(0, 8, 64, 48);
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.moveTo(14, 10);
  ctx.lineTo(40, 32);
  ctx.lineTo(14, 54);
  ctx.lineTo(26, 54);
  ctx.lineTo(52, 32);
  ctx.lineTo(26, 10);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}
