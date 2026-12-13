/**
 * The building shell for the 3D warehouse: yard, slab, cut-away walls,
 * dock doors with seals, bumpers and levelers, steel columns, roof trusses
 * with high-bay lights, pack stations and a few props.
 */

import * as THREE from "three";
import { CHARGERS, DOCKS, FLOOR_H, FLOOR_W, PACK_Y } from "./catalog";
import { Kit, std } from "./kit3d";
import { addPalletLoad, DOCK_H } from "./models3d";
import { wx, wz } from "./racks3d";
import { cartonTexture, claddingTexture, concreteTexture, hazardTexture, slatTexture } from "./textures3d";

export const WALL_H = 3.4;
export const DOOR_H = 2.9;
export const WALL_T = 0.25;
/** Underside of the roof trusses. */
export const TRUSS_Y = 7.6;
const COLS_X = [0, 8, 14, 20, 26, 32, 40];
const COLS_Y = [8, 16, 24];

export interface DockParts {
  door: THREE.Mesh;
  /** Leveler lip: hinged at the dock edge, flat when a truck is in. */
  lip: THREE.Object3D;
  /** +1 if the dock faces +z (bottom wall), -1 if it faces -z. */
  out: number;
}

/** A box whose UVs are in metres (scaled by `uvScale`), so tiling textures don't stretch. */
function uvBox(w: number, h: number, d: number, uvScale = 1): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  const dims: [number, number][] = [
    [d, h],
    [d, h],
    [w, d],
    [w, d],
    [w, h],
    [w, h],
  ];
  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < 4; i++) {
      const k = f * 4 + i;
      uv.setXY(k, uv.getX(k) * dims[f][0] * uvScale, uv.getY(k) * dims[f][1] * uvScale);
    }
  }
  return g;
}

/** Walls and columns as boxes, for line-of-sight tests (three.js coords). */
export function shellOccluders(): THREE.Box3[] {
  const T = WALL_T;
  const b = (x0: number, x1: number, y0: number, y1: number, h: number) =>
    new THREE.Box3(new THREE.Vector3(wx(x0), 0, wz(y0)), new THREE.Vector3(wx(x1), h, wz(y1)));
  const out = [b(-T, FLOOR_W + T, -T, 0, WALL_H), b(-T, FLOOR_W + T, FLOOR_H, FLOOR_H + T, WALL_H), b(-T, 0, 0, FLOOR_H, WALL_H), b(FLOOR_W, FLOOR_W + T, 0, FLOOR_H, WALL_H)];
  const col = (x: number, y: number) => out.push(b(x - 0.16, x + 0.16, y - 0.16, y + 0.16, TRUSS_Y + 0.9));
  for (const x of COLS_X) {
    const cx = Math.min(FLOOR_W - 0.2, Math.max(0.2, x));
    col(cx, 0.2);
    col(cx, FLOOR_H - 0.2);
  }
  for (const y of COLS_Y) {
    col(0.2, y);
    col(FLOOR_W - 0.2, y);
  }
  return out;
}

export function buildShell(dark: boolean): { group: THREE.Group; roof: THREE.Group; docks: DockParts[] } {
  const group = new THREE.Group();
  const roof = new THREE.Group();
  group.add(roof);
  const T = WALL_T;

  // Yard asphalt with truck bay stripes, and the slab's foundation edge
  const asphalt = std(dark ? 0x1c1d20 : 0x8f9296, { roughness: 0.95 });
  const yard = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_W + 90, FLOOR_H + 90).rotateX(-Math.PI / 2), asphalt);
  yard.position.y = -DOCK_H - 0.01;
  yard.receiveShadow = true;
  group.add(yard);
  const concreteTex = concreteTexture(dark);
  concreteTex.repeat.set(0.25, 0.25);
  const concrete = std(0xffffff, { map: concreteTex, roughness: 0.9 });
  const yk = new Kit();
  yk.add(uvBox(FLOOR_W + 2 * T + 0.1, DOCK_H, FLOOR_H + 2 * T + 0.1), concrete, wx(FLOOR_W / 2), -DOCK_H / 2 - 0.005, wz(FLOOR_H / 2));
  const paint = std(0xf2c200, { roughness: 0.6 });
  for (const d of DOCKS) {
    const out = d.kind === "out" ? 1 : -1;
    const z0 = out > 0 ? wz(FLOOR_H + T) : wz(-T);
    const cx = wx(d.x + d.width / 2);
    for (const sx of [-1.95, 1.95]) yk.box(0.12, 0.01, 22, paint, cx + sx, -DOCK_H + 0.002, z0 + out * 11.5);
    // Concrete apron in front of the door
    yk.add(uvBox(d.width + 0.6, 0.02, 4), concrete, cx, -DOCK_H + 0.005, z0 + out * 2);
  }
  group.add(yk.build(false, true));

  // Walls: ribbed metal panels with a concrete band on the inside, cut away at WALL_H
  const clad = claddingTexture(dark);
  const wallMat = std(0xffffff, { map: clad, roughness: 0.6, metalness: 0.2 });
  const trimMat = std(dark ? 0x4a4c53 : 0x9a978f, { roughness: 0.5, metalness: 0.3 });
  const band = std(0xffffff, { map: concreteTex, roughness: 0.9, color: dark ? 0x8a8a8a : 0xe0e0e0 });
  const wk = new Kit();
  const wall = (x0: number, x1: number, y0: number, y1: number, h0: number, h1: number) => {
    const w = Math.max(0.01, x1 - x0);
    const d = Math.max(0.01, y1 - y0);
    wk.add(uvBox(w, h1 - h0, d), wallMat, wx((x0 + x1) / 2), (h0 + h1) / 2, wz((y0 + y1) / 2));
  };
  const docks: DockParts[] = [];
  for (const kind of ["in", "out"] as const) {
    const y0 = kind === "in" ? -T : FLOOR_H;
    const list = DOCKS.filter((d) => d.kind === kind).sort((a, b) => a.x - b.x);
    let x = -T;
    for (const d of list) {
      wall(x, d.x, y0, y0 + T, 0, WALL_H);
      wall(d.x, d.x + d.width, y0, y0 + T, DOOR_H + 0.35, WALL_H);
      x = d.x + d.width;
    }
    wall(x, FLOOR_W + T, y0, y0 + T, 0, WALL_H);
  }
  wall(-T, 0, 0, FLOOR_H, 0, WALL_H);
  wall(FLOOR_W, FLOOR_W + T, 0, FLOOR_H, 0, WALL_H);
  // Coping along the cut so the walls read as walls
  const cope = (x0: number, x1: number, y0: number, y1: number) =>
    wk.box(x1 - x0, 0.08, y1 - y0, trimMat, wx((x0 + x1) / 2), WALL_H + 0.04, wz((y0 + y1) / 2));
  cope(-T - 0.05, FLOOR_W + T + 0.05, -T - 0.05, 0.05);
  cope(-T - 0.05, FLOOR_W + T + 0.05, FLOOR_H - 0.05, FLOOR_H + T + 0.05);
  cope(-T - 0.05, 0.05, 0, FLOOR_H);
  cope(FLOOR_W - 0.05, FLOOR_W + T + 0.05, 0, FLOOR_H);
  // Inside concrete band (skipping door openings)
  const bandH = 1.1;
  const inBand = (x0: number, x1: number, y: number, along: boolean) => {
    if (x1 - x0 < 0.05) return;
    if (along) wk.add(uvBox(x1 - x0, bandH, 0.04), band, wx((x0 + x1) / 2), bandH / 2, wz(y));
    else wk.add(uvBox(0.04, bandH, x1 - x0), band, wx(y), bandH / 2, wz((x0 + x1) / 2));
  };
  for (const kind of ["in", "out"] as const) {
    const y = kind === "in" ? 0.02 : FLOOR_H - 0.02;
    let x = 0;
    for (const d of DOCKS.filter((dd) => dd.kind === kind).sort((a, b) => a.x - b.x)) {
      inBand(x, d.x, y, true);
      x = d.x + d.width;
    }
    inBand(x, FLOOR_W, y, true);
  }
  inBand(0, FLOOR_H, 0.02, false);
  inBand(0, FLOOR_H, FLOOR_W - 0.02, false);

  // Docks
  const black = std(0x18181a, { roughness: 0.9 });
  const seal = std(0x26272b, { roughness: 0.95 });
  const steel = std(0x6d727a, { roughness: 0.45, metalness: 0.7 });
  const hazard = std(0xffffff, { map: hazardTexture(), roughness: 0.6 });
  const yellow = std(0xf2c200, { roughness: 0.45, metalness: 0.2 });
  const housing = std(dark ? 0x50555e : 0x8b939e, { roughness: 0.5, metalness: 0.4 });
  for (const d of DOCKS) {
    const out = d.kind === "out" ? 1 : -1;
    const inner = wz(out > 0 ? FLOOR_H : 0);
    const outer = inner + out * T;
    const cx = wx(d.x + d.width / 2);
    const hw = d.width / 2;
    // Seal pads and header outside
    for (const s of [-1, 1]) wk.box(hw - 1.4, DOOR_H + 0.1, 0.3, seal, cx + s * (1.4 + (hw - 1.4) / 2), (DOOR_H + 0.1) / 2, outer + out * 0.15);
    wk.box(d.width, 0.5, 0.35, seal, cx, DOOR_H + 0.1, outer + out * 0.17);
    // Bumpers below the door
    for (const s of [-1, 1]) wk.box(0.26, 0.45, 0.14, black, cx + s * 1.05, -0.28, outer + out * 0.07);
    // Leveler plate and toe guards, door coil housing and jamb bollards
    wk.box(2.2, 0.03, 2.1, steel, cx, 0.015, inner - out * 1.05);
    for (const s of [-1, 1]) wk.box(0.04, 0.05, 2.1, hazard, cx + s * 1.1, 0.025, inner - out * 1.05);
    wk.box(2.2, 0.05, 0.06, hazard, cx, 0.03, inner - out * 2.1);
    wk.box(d.width + 0.2, 0.4, 0.4, housing, cx, DOOR_H + 0.2, inner - out * 0.22);
    for (const s of [-1, 1]) {
      wk.cyl(0.08, 0.08, 1.1, 12, yellow, cx + s * (hw - 0.2), 0.55, inner - out * 0.25);
      wk.box(0.09, DOOR_H, 0.08, steel, cx + s * (hw - 0.05), DOOR_H / 2, inner - out * 0.04);
    }
    // Dock light on its arm
    wk.box(0.08, 0.08, 0.6, black, cx - hw - 0.3, 2.3, inner - out * 0.3);
    wk.cyl(0.09, 0.12, 0.18, 10, black, cx - hw - 0.3, 2.24, inner - out * 0.6);

    // Roll-up door (own texture so its slats keep their spacing when it scales)
    const st = slatTexture(dark);
    st.repeat.set(d.width / 2, 1);
    const door = new THREE.Mesh(new THREE.BoxGeometry(d.width - 0.2, 1, 0.06), std(0xffffff, { map: st, roughness: 0.45, metalness: 0.45 }));
    door.position.set(cx, DOOR_H / 2, inner + out * (T / 2));
    door.castShadow = true;
    group.add(door);
    // Lip
    const lip = new THREE.Group();
    lip.position.set(cx, 0.008, outer);
    const lm = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.025, 0.42), steel);
    lm.position.z = out * 0.21;
    lm.castShadow = true;
    lip.add(lm);
    group.add(lip);
    docks.push({ door, lip, out });
  }
  group.add(wk.build(true, true));

  // Steel columns along the walls and roof trusses with high-bay lights
  const colMat = std(dark ? 0x6b7684 : 0x7d8a99, { roughness: 0.5, metalness: 0.5 });
  const ck = new Kit();
  // Lower part (to the wall cut) stays; the part above belongs to the roof so it hides with it.
  const upper = new Kit();
  const column = (x: number, y: number, alongX: boolean) => {
    const X = wx(x);
    const Z = wz(y);
    for (const [kit, h0, h1] of [
      [ck, 0, WALL_H + 0.1],
      [upper, WALL_H + 0.1, TRUSS_Y + 0.9],
    ] as const) {
      const h = h1 - h0;
      const yc = (h0 + h1) / 2;
      kit.box(alongX ? 0.3 : 0.02, h, alongX ? 0.02 : 0.3, colMat, X + (alongX ? 0 : 0.14), yc, Z + (alongX ? 0.14 : 0));
      kit.box(alongX ? 0.3 : 0.02, h, alongX ? 0.02 : 0.3, colMat, X - (alongX ? 0 : 0.14), yc, Z - (alongX ? 0.14 : 0));
      kit.box(alongX ? 0.02 : 0.28, h, alongX ? 0.28 : 0.02, colMat, X, yc, Z);
    }
    ck.box(0.4, 0.03, 0.4, colMat, X, 0.015, Z);
  };
  for (const x of COLS_X) {
    column(Math.min(FLOOR_W - 0.2, Math.max(0.2, x)), 0.2, true);
    column(Math.min(FLOOR_W - 0.2, Math.max(0.2, x)), FLOOR_H - 0.2, true);
  }
  for (const y of COLS_Y) {
    column(0.2, y, false);
    column(FLOOR_W - 0.2, y, false);
  }
  group.add(ck.build(true, false));
  roof.add(upper.build(true, false));

  const rk = new Kit();
  const fixture = std(0x9aa0a8, { roughness: 0.4, metalness: 0.6 });
  const glow = std(0xffffff, { emissive: 0xeaf2ff, emissiveIntensity: 2.2, toneMapped: false } as THREE.MeshStandardMaterialParameters);
  const yb = TRUSS_Y;
  const yt = TRUSS_Y + 0.9;
  for (const x0 of COLS_X) {
    const X = wx(Math.min(FLOOR_W - 0.2, Math.max(0.2, x0)));
    const z0 = wz(0.2);
    const z1 = wz(FLOOR_H - 0.2);
    rk.box(0.12, 0.1, z1 - z0, colMat, X, yb, (z0 + z1) / 2);
    rk.box(0.14, 0.12, z1 - z0, colMat, X, yt, (z0 + z1) / 2);
    let up = false;
    for (let z = z0; z < z1 - 0.01; z += 2) {
      const zn = Math.min(z1, z + 2);
      rk.bar({ x: X, y: yb, z }, { x: X, y: yt, z }, 0.05, 0.05, colMat);
      rk.bar({ x: X, y: up ? yb : yt, z }, { x: X, y: up ? yt : yb, z: zn }, 0.04, 0.04, colMat);
      up = !up;
    }
    if (x0 === 0 || x0 === 40) continue;
    for (let y = 4; y < FLOOR_H; y += 6) {
      const Z = wz(y);
      rk.rod({ x: X, y: yb - 0.05, z: Z }, { x: X, y: yb - 0.7, z: Z }, 0.01, 0.01, fixture, 4);
      rk.cyl(0.12, 0.3, 0.3, 14, fixture, X, yb - 0.85, Z);
      rk.cyl(0.27, 0.27, 0.02, 14, glow, X, yb - 1.0, Z);
    }
  }
  // Purlins between trusses along the walls only, so the view from above stays clear
  for (const z of [wz(0.2), wz(FLOOR_H - 0.2)]) rk.box(FLOOR_W - 0.4, 0.1, 0.1, colMat, 0, yt, z);
  roof.add(rk.build(false, false));

  return { group, roof, docks };
}

/** Pack-and-ship stations: tables, roller conveyors, scales, screens, boxes. Plus charger and parked kit. */
export function buildStations(dark: boolean): THREE.Group {
  const top = std(0xcfae7c, { roughness: 0.7 });
  const frame = std(0x50555d, { roughness: 0.45, metalness: 0.6 });
  const roller = std(0xb9bec6, { roughness: 0.25, metalness: 0.9 });
  const screen = std(0x15171c, { roughness: 0.3 });
  const glow = std(0x0b1220, { emissive: 0x3b82f6, emissiveIntensity: 0.6 });
  const card = std(0xffffff, { map: cartonTexture(), roughness: 0.85 });
  const flat = std(0xb88f5a, { roughness: 0.9 });
  const paper = std(0xd8c49c, { roughness: 0.9 });
  const white = std(0xeeeeec, { roughness: 0.5 });
  const wood = std(0xbd9566, { roughness: 0.9 });
  const wrap = std(0xf2f6fa, { transparent: true, opacity: 0.22, roughness: 0.1, depthWrite: false });
  const charger = std(dark ? 0x4b5563 : 0x9aa3ae, { roughness: 0.4, metalness: 0.4 });
  const ledG = std(0x10b981, { emissive: 0x10b981, emissiveIntensity: 1.2 });
  const red = std(0xd63a2f, { roughness: 0.5, metalness: 0.2 });
  const k = new Kit();
  for (const d of DOCKS) {
    if (d.kind !== "out") continue;
    const cx = wx(d.x + d.width / 2);
    const cz = wz(PACK_Y + 1.8);
    // Table: top, frame, lower shelf with flat cartons
    k.box(2.6, 0.05, 0.8, top, cx + 0.3, 0.9, cz);
    for (const sx of [-0.95, 1.55]) for (const sz of [-0.35, 0.35]) k.box(0.05, 0.88, 0.05, frame, cx + sx, 0.44, cz + sz);
    k.box(2.5, 0.03, 0.72, frame, cx + 0.3, 0.25, cz);
    for (let i = 0; i < 5; i++) k.box(0.9, 0.012, 0.6, flat, cx + 0.8, 0.28 + i * 0.014, cz);
    // Monitor on a post, keyboard, label printer, scale, tape gun
    k.box(0.04, 0.45, 0.04, frame, cx + 1.25, 1.14, cz + 0.3);
    k.box(0.55, 0.34, 0.04, screen, cx + 1.25, 1.45, cz + 0.27);
    k.box(0.5, 0.29, 0.01, glow, cx + 1.25, 1.45, cz + 0.245);
    k.box(0.4, 0.02, 0.14, screen, cx + 1.2, 0.935, cz + 0.05);
    k.box(0.22, 0.18, 0.25, white, cx + 0.75, 1.0, cz + 0.22);
    k.box(0.42, 0.04, 0.42, roller, cx + 0.1, 0.945, cz - 0.05);
    k.box(0.12, 0.08, 0.05, screen, cx + 0.1, 0.98, cz + 0.2);
    k.box(0.18, 0.1, 0.08, red, cx - 0.4, 0.97, cz + 0.28);
    // Work on the table
    k.box(0.4, 0.3, 0.34, card, cx + 0.1, 1.12, cz - 0.05);
    k.box(0.3, 0.22, 0.3, card, cx + 0.6, 1.035, cz - 0.15);
    // Kraft paper roll on a stand
    k.cyl(0.12, 0.12, 0.75, 14, paper, cx + 1.85, 1.0, cz, Math.PI / 2);
    for (const sz of [-0.42, 0.42]) k.box(0.04, 1.0, 0.04, frame, cx + 1.85, 0.5, cz + sz);
    // Roller conveyor feeding the table
    const c0 = cx - 3.4;
    const c1 = cx - 1.0;
    for (const sz of [-0.32, 0.32]) k.box(c1 - c0, 0.1, 0.04, frame, (c0 + c1) / 2, 0.82, cz + sz);
    for (let x = c0 + 0.05; x < c1; x += 0.09) k.cyl(0.03, 0.03, 0.62, 8, roller, x, 0.85, cz, Math.PI / 2);
    for (const x of [c0 + 0.1, c1 - 0.1]) for (const sz of [-0.3, 0.3]) k.box(0.04, 0.8, 0.04, frame, x, 0.4, cz + sz);
    k.box(0.4, 0.3, 0.34, card, c0 + 0.6, 1.03, cz);
    k.box(0.32, 0.24, 0.3, card, c0 + 1.5, 1.0, cz + 0.05);
    // Outbound pallet waiting at the shipping staging line
    addPalletLoad(k, wood, card, wrap, wx(d.x + 0.7), 0, wz(29.4), 3, Math.PI / 2);
  }
  // Forklift battery chargers, one behind each parking spot (forklifts park facing north)
  for (const x of CHARGERS) {
    const y = 29.6;
    k.box(0.55, 1.0, 0.3, charger, wx(x), 0.5, wz(y));
    k.box(0.08, 0.05, 0.02, ledG, wx(x), 0.85, wz(y - 0.16));
    k.rod({ x: wx(x + 0.15), y: 0.6, z: wz(y - 0.15) }, { x: wx(x + 0.3), y: 0.05, z: wz(y - 0.7) }, 0.02, 0.02, screen, 5);
  }
  // A parked pallet jack
  {
    const x = wx(9.3);
    const z = wz(29.6);
    for (const s of [-0.18, 0.18]) k.box(1.15, 0.07, 0.16, red, x + 0.2, 0.06, z + s);
    k.box(0.25, 0.3, 0.5, red, x - 0.45, 0.22, z);
    k.rod({ x: x - 0.5, y: 0.35, z }, { x: x - 0.85, y: 1.15, z }, 0.02, 0.02, screen, 6);
    k.box(0.05, 0.05, 0.35, screen, x - 0.86, 1.17, z);
  }
  return k.build(true, true);
}
