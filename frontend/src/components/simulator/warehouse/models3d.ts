/**
 * Procedural "realistic-ish" models and the painted floor for the 3D warehouse.
 * Every builder makes its own geometries and materials, so a whole group can
 * be disposed with disposeTree() without touching anything else.
 *
 * Model axes: +X is "forward" (the sim's heading 0), +Y is up.
 */

import * as THREE from "three";
import { BAY_W, DOCKS, FLOOR_H, FLOOR_W, rackLabel, ZONES } from "./catalog";
import { Kit, std, type Mat } from "./kit3d";
import type { Palette } from "./render";
import type { SimState } from "./sim";
import { cartonTexture, rng, trailerTexture } from "./textures3d";

export { cssColor, disposeTree } from "./kit3d";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/* ---------- People ---------- */

export interface PersonModel {
  root: THREE.Group;
  /** Bobs up and down while walking. */
  body: THREE.Group;
  hips: [THREE.Object3D, THREE.Object3D];
  knees: [THREE.Object3D, THREE.Object3D];
  shoulders: [THREE.Object3D, THREE.Object3D];
  elbows: [THREE.Object3D, THREE.Object3D];
  carry: THREE.Object3D;
  materials: THREE.Material[];
}

const VESTS = [0xff7a00, 0xc6f000, 0xff5a1f, 0xd8f200];
const SHIRTS = [0x26324a, 0x4a4f57, 0x1f2328, 0x2f4a3a, 0x5a2f2f];
const PANTS = [0x2a3346, 0x6b5f47, 0x1d1f24, 0x3b4252];
const SKIN = [0xe0b38f, 0xb98563, 0x8d5a3c, 0xf1c9a5, 0x6e4430];
const HATS = [0xf7f7f2, 0xffd21f, 0xf7f7f2, 0x2e6fd8, 0xff8a00];

/**
 * Two agents can wait on the same spot. A different depth offset for each lets one
 * cleanly cover the other instead of the two flickering through each other.
 */
const ownDepth = (id: number) => ({ polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: (id % 16) * 8 });

/** Worker clothing materials, shared by walking people and forklift drivers. */
function workerMaterials(id: number, transparent: boolean) {
  const o = { transparent, ...ownDepth(id) };
  return {
    vest: std(VESTS[id % VESTS.length], { ...o, roughness: 0.6, emissive: VESTS[id % VESTS.length], emissiveIntensity: 0.12 }),
    stripe: std(0xe8ecef, { ...o, roughness: 0.25, metalness: 0.5, emissive: 0x8a8f94, emissiveIntensity: 0.35 }),
    shirt: std(SHIRTS[(id * 3) % SHIRTS.length], o),
    pants: std(PANTS[(id * 7) % PANTS.length], { ...o, roughness: 0.9 }),
    skin: std(SKIN[(id * 5) % SKIN.length], { ...o, roughness: 0.6 }),
    hat: std(HATS[id % HATS.length], { ...o, roughness: 0.35 }),
    boot: std(id % 2 ? 0x2a2018 : 0x161616, { ...o, roughness: 0.6 }),
    glove: std(0x55595f, { ...o, roughness: 0.9 }),
  };
}
type WorkerMats = ReturnType<typeof workerMaterials>;

/** Head, hard hat and neck at a given base height (shoulder line). */
function addHead(k: Kit, m: WorkerMats, x: number, y: number) {
  k.cyl(0.048, 0.054, 0.12, 8, m.skin, x, y + 0.06, 0);
  k.sphere(0.105, m.skin, x, y + 0.2, 0, 0.95, 1.12, 0.88, 14);
  k.box(0.03, 0.045, 0.028, m.skin, x + 0.1, y + 0.19, 0);
  const hy = y + 0.245;
  k.add(new THREE.SphereGeometry(0.124, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2), m.hat, x - 0.005, hy, 0, 0, 0, 0, 1.05, 0.9, 1);
  k.cyl(0.132, 0.138, 0.016, 16, m.hat, x - 0.005, hy, 0);
  k.box(0.1, 0.014, 0.17, m.hat, x + 0.13, hy - 0.005, 0, 0, 0, -0.12);
  k.box(0.22, 0.022, 0.035, m.hat, x - 0.005, hy + 0.105, 0);
}

/** Torso with a hi-vis vest and reflective stripes, from y0 (hips) up 0.5 m. */
function addTorso(k: Kit, m: WorkerMats, x: number, y0: number, lean = 0) {
  k.add(new THREE.CylinderGeometry(0.2, 0.17, 0.5, 14), m.shirt, x, y0 + 0.25, 0, 0, 0, lean, 0.62, 1, 1);
  k.add(new THREE.CylinderGeometry(0.212, 0.184, 0.42, 14), m.vest, x, y0 + 0.27, 0, 0, 0, lean, 0.66, 1, 1);
  for (const [dy, r] of [
    [0.13, 0.19],
    [0.24, 0.198],
  ] as const) {
    k.add(new THREE.CylinderGeometry(r + 0.007, r + 0.007, 0.045, 14, 1, true), m.stripe, x, y0 + dy, 0, 0, 0, lean, 0.67, 1, 1);
  }
  for (const sx of [1, -1]) for (const z of [-0.085, 0.085]) k.box(0.012, 0.17, 0.045, m.stripe, x + sx * 0.132, y0 + 0.38, z);
  k.add(new THREE.CylinderGeometry(0.15, 0.17, 0.2, 12), m.pants, x, y0 - 0.02, 0, 0, 0, 0, 0.7, 1, 1);
}

/** A worker on foot. Heights vary between about 1.62 and 1.86 m. */
export function buildPerson(id: number): PersonModel {
  const m = workerMaterials(id, true);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const height = 1.62 + rng(id * 97 + 5)() * 0.24;
  body.scale.setScalar(height / 1.75);

  const torso = new Kit();
  addTorso(torso, m, 0, 0.95);
  for (const z of [-0.2, 0.2]) torso.sphere(0.068, m.shirt, 0, 1.4, z);
  addHead(torso, m, 0, 1.45);
  body.add(torso.build());

  const leg = (z: number): [THREE.Object3D, THREE.Object3D] => {
    const hip = new THREE.Group();
    hip.position.set(0, 0.93, z);
    hip.add(new Kit().cyl(0.074, 0.06, 0.44, 10, m.pants, 0, -0.22, 0).build());
    const knee = new THREE.Group();
    knee.position.y = -0.44;
    knee.add(
      new Kit()
        .cyl(0.058, 0.048, 0.38, 10, m.pants, 0, -0.19, 0)
        .box(0.27, 0.11, 0.115, m.boot, 0.045, -0.435, 0)
        .box(0.28, 0.025, 0.12, m.boot, 0.045, -0.48, 0)
        .build(),
    );
    hip.add(knee);
    body.add(hip);
    return [hip, knee];
  };
  const arm = (z: number): [THREE.Object3D, THREE.Object3D] => {
    const sh = new THREE.Group();
    sh.position.set(0, 1.4, z);
    sh.add(new Kit().cyl(0.052, 0.044, 0.29, 10, m.shirt, 0, -0.145, 0).build());
    const el = new THREE.Group();
    el.position.y = -0.29;
    el.add(
      new Kit()
        .cyl(0.042, 0.035, 0.25, 8, id % 3 ? m.skin : m.shirt, 0, -0.125, 0)
        .sphere(0.046, m.glove, 0, -0.29, 0, 0.8, 1.25, 0.65, 8)
        .build(),
    );
    sh.add(el);
    body.add(sh);
    return [sh, el];
  };
  const [h0, k0] = leg(-0.095);
  const [h1, k1] = leg(0.095);
  const [s0, e0] = arm(-0.225);
  const [s1, e1] = arm(0.225);

  const cardMat = std(0xffffff, { map: cartonTexture(), transparent: true, roughness: 0.85 });
  const carry = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.28, 0.34), cardMat);
  carry.position.set(0.32, 1.1, 0);
  carry.castShadow = true;
  carry.visible = false;
  body.add(carry);
  return {
    root,
    body,
    hips: [h0, h1],
    knees: [k0, k1],
    shoulders: [s0, s1],
    elbows: [e0, e1],
    carry,
    materials: [...Object.values(m), cardMat],
  };
}

/* ---------- Pallets, cartons and totes (shared geometry for instancing) ---------- */

/** Pallet footprint: PALLET_A along the rack (x), PALLET_D deep (z). Origin at bottom centre. */
export const PALLET_A = 0.8;
export const PALLET_D = 1.0;
export const PALLET_H = 0.136;

/** A stringer pallet: bottom boards, three stringers, seven top deck boards. */
export function palletGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const m = new THREE.MeshBasicMaterial();
  for (const z of [-0.44, 0, 0.44]) k.box(PALLET_A, 0.018, 0.1, m, 0, 0.009, z);
  for (const x of [-0.38, 0, 0.38]) k.box(0.045, 0.1, PALLET_D, m, x, 0.068, 0);
  for (let i = 0; i < 7; i++) k.box(PALLET_A, 0.018, 0.1, m, 0, 0.127, -0.45 + i * 0.15);
  m.dispose();
  return k.geometry();
}

/** Open-top plastic tote, origin at bottom centre. */
export const TOTE = { a: 0.56, h: 0.26, d: 0.72 };
export function toteGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const m = new THREE.MeshBasicMaterial();
  const { a, h, d } = TOTE;
  const t = 0.018;
  k.box(a, t, d, m, 0, t / 2, 0);
  k.box(a, h, t, m, 0, h / 2, d / 2 - t / 2);
  k.box(a, h, t, m, 0, h / 2, -d / 2 + t / 2);
  k.box(t, h, d, m, a / 2 - t / 2, h / 2, 0);
  k.box(t, h, d, m, -a / 2 + t / 2, h / 2, 0);
  // Rolled rim and a hand hole look
  k.box(a + 0.02, 0.02, 0.03, m, 0, h - 0.01, d / 2);
  k.box(a + 0.02, 0.02, 0.03, m, 0, h - 0.01, -d / 2);
  m.dispose();
  return k.geometry();
}

/** A stack of cartons on a pallet: n tiers of 2 × 2 cartons, origin at bottom centre. */
export function addPalletLoad(k: Kit, pallet: THREE.Material, carton: THREE.Material, wrap: THREE.Material, x: number, y: number, z: number, tiers: number, ry = 0) {
  const c = Math.cos(ry);
  const s = Math.sin(ry);
  const at = (a: number, d: number) => [x + a * c + d * s, z - a * s + d * c] as const;
  const [px, pz] = at(0, 0);
  k.add(palletGeometry(), pallet, px, y, pz, 0, ry, 0);
  const th = 0.24;
  for (let t = 0; t < tiers; t++) {
    for (const a of [-0.2, 0.2]) {
      for (const d of [-0.25, 0.25]) {
        const [cx, cz] = at(a, d);
        k.box(0.39, th - 0.01, 0.49, carton, cx, y + PALLET_H + t * th + th / 2, cz, 0, ry, 0);
      }
    }
  }
  if (tiers > 0) k.box(0.82, tiers * th + 0.01, 1.02, wrap, px, y + PALLET_H + (tiers * th) / 2, pz, 0, ry, 0);
}

/* ---------- Forklifts ---------- */

export interface ForkliftModel {
  root: THREE.Group;
  /** Moves up and down the mast; y is the top of the fork blades. */
  carriage: THREE.Object3D;
  /** Inner mast stage, rises once the carriage passes the free lift. */
  inner: THREE.Object3D;
  load: THREE.Object3D;
  wheels: THREE.Object3D[];
  beacon: THREE.MeshStandardMaterial;
  materials: THREE.Material[];
}

/** Free lift: carriage height before the inner mast starts to rise. */
export const MAST_FREE = 0.95;

/** A sit-down counterbalance forklift with a driver. */
export function buildForklift(id = 0): ForkliftModel {
  const o = { transparent: true, ...ownDepth(id) };
  const paint = std(id % 2 ? 0xf2a400 : 0xe86f10, { ...o, roughness: 0.45, metalness: 0.1 });
  const weight = std(0x2d2f34, { ...o, roughness: 0.6, metalness: 0.2 });
  const dark = std(0x1d1e22, { ...o, roughness: 0.55, metalness: 0.4 });
  const steel = std(0x7d828b, { ...o, roughness: 0.4, metalness: 0.75 });
  const chrome = std(0xd6d9de, { ...o, roughness: 0.15, metalness: 1 });
  const tyre = std(0x141416, { ...o, roughness: 0.9 });
  const rim = std(0xb7bcc4, { ...o, roughness: 0.35, metalness: 0.7 });
  const seat = std(0x18181a, { ...o, roughness: 0.8 });
  const lamp = std(0xfff4d6, { ...o, emissive: 0xfff1c4, emissiveIntensity: 1.2 });
  const beacon = std(0xffa000, { ...o, emissive: 0xff8c00, emissiveIntensity: 0.4, roughness: 0.2 });
  const wood = std(0xb08a5c, { ...o, roughness: 0.9 });
  const card = std(0xffffff, { ...o, map: cartonTexture(), roughness: 0.85 });
  const wrap = std(0xeef3f7, { transparent: true, opacity: 0.28, roughness: 0.15, depthWrite: false });
  const driver = workerMaterials(id + 3, true);
  for (const m of Object.values(driver)) Object.assign(m, ownDepth(id));

  const root = new THREE.Group();
  const k = new Kit();
  // Chassis, body, counterweight
  k.box(1.45, 0.4, 0.8, dark, -0.23, 0.35, 0);
  k.box(0.68, 0.45, 1.06, paint, -0.52, 0.73, 0);
  k.box(0.28, 0.42, 1.02, paint, 0.32, 0.74, 0);
  // Counterweight: a heavy block with rounded rear corners
  const cw = new THREE.Shape();
  const [x0, x1, z0, z1, rr] = [-1.24, -0.72, -0.56, 0.56, 0.22];
  cw.moveTo(x1, z0);
  cw.lineTo(x1, z1);
  cw.lineTo(x0 + rr, z1);
  cw.quadraticCurveTo(x0, z1, x0, z1 - rr);
  cw.lineTo(x0, z0 + rr);
  cw.quadraticCurveTo(x0, z0, x0 + rr, z0);
  cw.closePath();
  k.add(new THREE.ExtrudeGeometry(cw, { depth: 0.9, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 2, curveSegments: 6 }).rotateX(Math.PI / 2), weight, 0, 1.12, 0);
  k.box(0.04, 0.06, 0.5, dark, -1.27, 0.5, 0);
  k.box(0.36, 0.06, 0.92, dark, 0.02, 0.56, 0);
  for (const z of [-0.44, 0.44]) k.box(0.48, 0.05, 0.25, paint, 0.27, 0.68, z);
  for (const z of [-0.4, 0.4]) k.box(0.3, 0.04, 0.2, dark, -0.82, 0.56, z);
  k.box(0.66, 0.08, 1.02, paint, -0.52, 0.99, 0);
  // Seat and controls
  k.box(0.42, 0.1, 0.46, seat, -0.48, 1.08, 0);
  k.box(0.08, 0.46, 0.44, seat, -0.71, 1.34, 0, 0, 0, -0.12);
  k.box(0.22, 0.3, 0.86, paint, 0.34, 1.07, 0);
  k.rod(V(0.27, 1.2, 0), V(0.08, 1.46, 0), 0.025, 0.025, dark);
  k.add(new THREE.TorusGeometry(0.14, 0.018, 6, 20).rotateY(Math.PI / 2).rotateZ(0.65), dark, 0.07, 1.47, 0);
  for (const z of [0.18, 0.24, 0.3]) k.rod(V(0.36, 1.22, z), V(0.3, 1.36, z), 0.01, 0.012, dark, 5);
  // Overhead guard
  for (const z of [-0.5, 0.5]) {
    k.box(0.06, 1.17, 0.06, dark, -0.78, 1.55, z);
    k.bar(V(0.4, 0.98, z), V(0.22, 2.12, z), 0.06, 0.06, dark);
    k.box(1.06, 0.06, 0.06, dark, -0.29, 2.12, z);
  }
  for (const x of [-0.78, 0.22]) k.box(0.06, 0.06, 1.06, dark, x, 2.12, 0);
  for (let i = 0; i < 6; i++) k.box(0.98, 0.025, 0.04, dark, -0.29, 2.14, -0.38 + i * 0.152);
  for (const z of [-0.52, 0.52]) k.cyl(0.05, 0.05, 0.05, 10, lamp, 0.33, 1.32, z, 0, 0, Math.PI / 2);
  k.cyl(0.07, 0.07, 0.04, 10, dark, -0.78, 2.17, 0);
  // Outer mast: two C channels, crossbars, tilt cylinders, lift cylinder
  const MH = 2.08;
  for (const s of [-1, 1]) {
    const z = s * 0.33;
    k.box(0.11, MH, 0.025, steel, 0.64, 0.08 + MH / 2, z + s * 0.045);
    k.box(0.022, MH, 0.1, steel, 0.6, 0.08 + MH / 2, z);
    k.box(0.022, MH, 0.1, steel, 0.69, 0.08 + MH / 2, z);
    k.rod(V(0.4, 0.9, s * 0.42), V(0.62, 0.95, s * 0.4), 0.035, 0.03, chrome, 8);
  }
  k.box(0.08, 0.1, 0.74, steel, 0.64, MH + 0.02, 0);
  k.box(0.08, 0.12, 0.74, steel, 0.64, 0.2, 0);
  k.cyl(0.05, 0.05, 1.55, 10, dark, 0.58, 0.95, 0);
  const body = k.build(true, false);
  root.add(body);

  // Beacon (separate so it can blink)
  const bm = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.058, 0.1, 12), beacon);
  bm.position.set(-0.78, 2.24, 0);
  root.add(bm);

  // Driver, seated
  const d = new Kit();
  addTorso(d, driver, -0.53, 1.18, -0.08);
  addHead(d, driver, -0.5, 1.66);
  for (const z of [-0.1, 0.1]) {
    d.rod(V(-0.5, 1.2, z), V(-0.06, 1.22, z), 0.075, 0.062, driver.pants);
    d.rod(V(-0.06, 1.22, z), V(0.02, 0.66, z), 0.058, 0.048, driver.pants);
    d.box(0.26, 0.1, 0.11, driver.boot, 0.08, 0.63, z);
  }
  for (const z of [-0.22, 0.22]) {
    d.sphere(0.066, driver.shirt, -0.5, 1.62, z);
    d.rod(V(-0.5, 1.62, z), V(-0.32, 1.38, z * 0.95), 0.05, 0.044, driver.shirt);
    d.rod(V(-0.32, 1.38, z * 0.95), V(0.0, 1.46, z * 0.55), 0.042, 0.035, driver.skin);
    d.sphere(0.045, driver.glove, 0.02, 1.47, z * 0.52, 1, 0.8, 1, 8);
  }
  root.add(d.build());

  // Inner mast stage
  const inner = new THREE.Group();
  const ik = new Kit();
  for (const s of [-1, 1]) {
    const z = s * 0.25;
    ik.box(0.09, 2.0, 0.02, steel, 0.66, 1.12, z + s * 0.04);
    ik.box(0.02, 2.0, 0.08, steel, 0.625, 1.12, z);
    ik.box(0.02, 2.0, 0.08, steel, 0.695, 1.12, z);
  }
  ik.box(0.08, 0.08, 0.56, steel, 0.66, 2.14, 0);
  ik.cyl(0.028, 0.028, 1.1, 8, chrome, 0.58, 1.6, 0);
  ik.cyl(0.07, 0.07, 0.05, 12, dark, 0.66, 2.2, 0, Math.PI / 2);
  inner.add(ik.build());
  root.add(inner);

  // Carriage, backrest and forks
  const carriage = new THREE.Group();
  const ck = new Kit();
  ck.box(0.06, 0.1, 0.84, dark, 0.75, 0.1, 0);
  ck.box(0.06, 0.1, 0.84, dark, 0.75, 0.5, 0);
  for (const z of [-0.4, -0.13, 0.13, 0.4]) ck.box(0.03, 0.66, 0.03, dark, 0.76, 0.83, z);
  ck.box(0.04, 0.04, 0.84, dark, 0.76, 1.15, 0);
  ck.box(0.03, 0.03, 0.84, dark, 0.76, 0.83, 0);
  for (const z of [-0.24, 0.24]) {
    ck.box(0.045, 0.55, 0.1, steel, 0.8, 0.255, z);
    ck.box(1.1, 0.045, 0.1, steel, 1.35, -0.022, z);
  }
  carriage.add(ck.build());
  const load = new THREE.Group();
  const lk = new Kit();
  addPalletLoad(lk, wood, card, wrap, 1.38, -0.1, 0, 3, Math.PI / 2);
  const loadGroup = lk.build();
  loadGroup.traverse((x) => {
    const mm = x as THREE.Mesh;
    if (mm.material === wrap) mm.castShadow = false;
  });
  load.add(loadGroup);
  load.visible = false;
  carriage.add(load);
  root.add(carriage);

  // Wheels: big drive wheels in front, steer wheels at the back
  const wheels: THREE.Object3D[] = [];
  const wheel = (x: number, z: number, r: number, w: number) => {
    const wk = new Kit();
    wk.cyl(r, r, w, 18, tyre, 0, 0, 0, Math.PI / 2);
    wk.cyl(r * 0.55, r * 0.55, w + 0.01, 12, rim, 0, 0, 0, Math.PI / 2);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      wk.box(0.03, 0.03, w + 0.02, dark, Math.cos(a) * r * 0.32, Math.sin(a) * r * 0.32, 0);
    }
    const g = wk.build();
    g.position.set(x, r, z);
    root.add(g);
    wheels.push(g);
  };
  for (const z of [-0.43, 0.43]) wheel(0.28, z, 0.3, 0.22);
  for (const z of [-0.4, 0.4]) wheel(-0.82, z, 0.22, 0.17);

  return {
    root,
    carriage,
    inner,
    load,
    wheels,
    beacon,
    materials: [paint, weight, dark, steel, chrome, tyre, rim, seat, lamp, beacon, wood, card, ...Object.values(driver)],
  };
}

/* ---------- Trucks ---------- */

/** 53 ft trailer. */
export const TRAILER_L = 16.15;
/** Trailer floor height above the yard; the building floor is level with it. */
export const DOCK_H = 1.2;

export interface TruckModel {
  root: THREE.Group;
  stripe: THREE.MeshStandardMaterial;
  /** Rear swing doors, rotated open around their hinges. */
  doors: [THREE.Object3D, THREE.Object3D];
}

/** A day-cab tractor and a 53' dry van. Rear (loading end) at local z = 0, extending along +z; y = 0 is the yard. */
export function buildTruck(cabColor: number): TruckModel {
  const root = new THREE.Group();
  const sideTex = trailerTexture();
  sideTex.repeat.set(TRAILER_L / 0.6, 1);
  const side = std(0xffffff, { map: sideTex, roughness: 0.5, metalness: 0.1 });
  const white = std(0xf0f0ed, { roughness: 0.5, metalness: 0.1 });
  const dark = std(0x1c1d21, { roughness: 0.7, metalness: 0.3 });
  const tyre = std(0x131315, { roughness: 0.92 });
  const rim = std(0xc9ccd2, { roughness: 0.25, metalness: 0.85 });
  const chrome = std(0xe2e4e8, { roughness: 0.12, metalness: 1 });
  const cab = std(cabColor, { roughness: 0.3, metalness: 0.35 });
  const glass = std(0x1d2a35, { roughness: 0.08, metalness: 0.6 });
  const red = std(0xd01010, { emissive: 0xb00000, emissiveIntensity: 0.8 });
  const amber = std(0xffa31a, { emissive: 0xff8a00, emissiveIntensity: 0.6 });
  const head = std(0xfff8e0, { emissive: 0xfff3cc, emissiveIntensity: 1 });
  const flap = std(0x101012, { roughness: 0.95 });
  const stripe = std(0x0071e3, { roughness: 0.4 });

  const L = TRAILER_L;
  const W = 2.6;
  const y0 = DOCK_H + 0.05;
  const y1 = 4.05;
  const k = new Kit();
  // Van body: textured sides, plain front and roof
  for (const s of [-1, 1]) k.box(0.02, y1 - y0 - 0.02, L - 0.02, side, s * (W / 2 - 0.01), (y0 + y1) / 2 - 0.01, L / 2);
  k.box(W - 0.04, 0.04, L, white, 0, y1 - 0.02, L / 2);
  k.box(W - 0.04, y1 - y0, 0.04, white, 0, (y0 + y1) / 2, L - 0.02);
  k.box(W - 0.04, 0.04, L - 0.04, dark, 0, y0 + 0.02, L / 2);
  k.box(W + 0.02, 0.1, L, white, 0, y1 - 0.05, L / 2);
  k.box(W + 0.02, 0.16, L, white, 0, y0 + 0.02, L / 2);
  // (a thin strip on each side: the van is hollow, and you can see in through the dock door)
  for (const s of [-1, 1]) k.box(0.02, 0.3, L - 0.6, stripe, s * (W / 2 + 0.005), 1.9, L / 2 + 0.2);
  // Rear frame (doors fill it), proud of the sides and rails; the sill is proud of the frame
  for (const s of [-1, 1]) k.box(0.1, y1 - y0 + 0.1, 0.1, white, s * (W / 2 - 0.03), (y0 + y1) / 2, 0.04);
  k.box(W, 0.18, 0.1, white, 0, y1 - 0.09, 0.05);
  k.box(W + 0.06, 0.14, 0.14, dark, 0, y0 - 0.02, 0.05);
  for (const s of [-1, 1]) {
    k.box(0.12, 0.25, 0.05, red, s * 1.05, y0 - 0.2, 0.0);
    k.box(0.08, 0.08, 0.05, amber, s * 1.25, y1 - 0.1, 0.0);
  }
  // Under-structure: rails, ICC bumper, landing gear, sliding tandem
  for (const s of [-1, 1]) k.box(0.12, 0.25, L - 0.3, dark, s * 0.5, y0 - 0.17, L / 2 + 0.1);
  k.box(2.3, 0.12, 0.12, dark, 0, 0.55, 0.32);
  for (const s of [-1, 1]) k.box(0.08, 0.6, 0.08, dark, s * 0.6, 0.85, 0.35);
  for (const s of [-1, 1]) {
    k.box(0.1, DOCK_H - 0.2, 0.1, dark, s * 0.85, (DOCK_H - 0.2) / 2 + 0.2, L - 3.6);
    k.box(0.25, 0.04, 0.3, dark, s * 0.85, 0.22, L - 3.6);
  }
  k.box(1.8, 0.1, 0.12, dark, 0, DOCK_H - 0.3, L - 3.6);
  k.box(1.3, 0.3, 2.2, dark, 0, 0.95, 2.6);
  // Wheels (dual tyres) and mudflaps
  const wheelSet = (z: number, dual: boolean, x0 = 0.92) => {
    for (const s of [-1, 1]) {
      const xs = dual ? [x0, x0 + 0.28] : [x0 + 0.12];
      for (const x of xs) {
        k.cyl(0.5, 0.5, 0.26, 20, tyre, s * x, 0.5, z, 0, 0, Math.PI / 2);
        k.cyl(0.3, 0.3, 0.27, 12, rim, s * x, 0.5, z, 0, 0, Math.PI / 2);
      }
      k.cyl(0.1, 0.1, 0.3, 8, dark, s * (xs[xs.length - 1] + 0.05), 0.5, z, 0, 0, Math.PI / 2);
    }
    k.cyl(0.06, 0.06, 2.1, 6, dark, 0, 0.5, z, 0, 0, Math.PI / 2);
  };
  wheelSet(2.0, true);
  wheelSet(3.25, true);
  for (const s of [-1, 1]) k.box(0.6, 0.62, 0.02, flap, s * 1.05, 0.5, 1.3);

  // Tractor
  const z0 = L - 2.4;
  for (const s of [-1, 1]) k.box(0.12, 0.28, 7.6, dark, s * 0.48, 0.95, z0 + 3.8);
  k.cyl(0.55, 0.55, 0.08, 18, dark, 0, DOCK_H + 0.02, L - 1.0);
  wheelSet(L - 1.7, true);
  wheelSet(L - 0.4, true);
  for (const s of [-1, 1]) k.box(0.62, 0.55, 2.0, flap, s * 1.05, 0.85, L - 1.05);
  const cz0 = L + 0.9;
  const cz1 = L + 3.05;
  // Cab box, roof fairing, sleeper-less day cab
  k.box(2.45, 2.15, cz1 - cz0, cab, 0, 2.45, (cz0 + cz1) / 2);
  k.box(2.45, 0.08, cz1 - cz0, cab, 0, 3.56, (cz0 + cz1) / 2);
  k.box(2.4, 0.5, 1.8, cab, 0, 3.8, cz0 + 0.9, 0.22);
  k.box(2.47, 0.1, 0.06, chrome, 0, 1.4, cz1 - 0.02);
  // Windows
  k.box(2.2, 0.85, 0.05, glass, 0, 3.0, cz1 + 0.01, -0.12);
  for (const s of [-1, 1]) {
    k.box(0.04, 0.7, 1.0, glass, s * 1.23, 3.0, cz1 - 0.6);
    k.box(0.04, 0.9, 0.04, dark, s * 1.23, 2.95, cz1 - 1.12);
  }
  // Hood, grille, bumper, lights
  const hz0 = cz1;
  const hz1 = cz1 + 1.95;
  k.box(2.0, 1.0, hz1 - hz0, cab, 0, 1.95, (hz0 + hz1) / 2, 0.06);
  k.box(1.3, 0.95, 0.06, chrome, 0, 1.85, hz1 + 0.03);
  for (let i = 0; i < 7; i++) k.box(1.2, 0.025, 0.02, dark, 0, 1.45 + i * 0.13, hz1 + 0.065);
  k.box(2.45, 0.35, 0.2, chrome, 0, 0.8, hz1 + 0.12);
  for (const s of [-1, 1]) {
    k.box(0.26, 0.16, 0.05, head, s * 0.82, 1.62, hz1 + 0.01);
    k.box(0.1, 0.05, 0.03, amber, s * 1.1, 3.62, cz1 + 0.02);
    // Fenders over the steer wheels
    k.add(new THREE.CylinderGeometry(0.62, 0.62, 0.36, 14, 1, true, 0, Math.PI), cab, s * 1.06, 0.55, hz1 - 0.65, 0, 0, Math.PI / 2);
    // Fuel tanks, steps, exhaust stacks, mirrors
    k.cyl(0.32, 0.32, 1.3, 16, chrome, s * 1.0, 0.85, L + 1.75, Math.PI / 2);
    k.box(0.3, 0.05, 0.5, dark, s * 1.18, 1.35, cz1 - 0.3);
    k.cyl(0.075, 0.075, 3.0, 10, chrome, s * 1.02, 2.65, cz0 - 0.25);
    k.box(0.04, 0.45, 0.2, dark, s * 1.42, 2.9, cz1 + 0.15);
    k.bar(V(s * 1.22, 2.9, cz1 - 0.1), V(s * 1.42, 2.9, cz1 + 0.15), 0.025, 0.025, dark);
  }
  k.cyl(0.08, 0.08, 2.0, 6, dark, 0, 0.5, hz1 - 0.65, 0, 0, Math.PI / 2);
  for (const s of [-1, 1]) {
    k.cyl(0.5, 0.5, 0.3, 20, tyre, s * 1.05, 0.5, hz1 - 0.65, 0, 0, Math.PI / 2);
    k.cyl(0.32, 0.32, 0.31, 12, rim, s * 1.05, 0.5, hz1 - 0.65, 0, 0, Math.PI / 2);
  }
  // Air hoses between cab and trailer
  k.rod(V(0.2, 2.0, cz0), V(0.2, 2.0, L), 0.025, 0.025, red, 6);
  k.rod(V(-0.2, 2.0, cz0), V(-0.2, 2.0, L), 0.025, 0.025, std(0x2050c0), 6);
  root.add(k.build(true, true));

  // Rear swing doors with lock rods
  const doors: THREE.Object3D[] = [];
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(s * (W / 2 - 0.02), 0, -0.02);
    const dk = new Kit();
    const dw = W / 2 - 0.06;
    const cx = -s * (dw / 2 + 0.01);
    dk.box(dw, y1 - y0 - 0.16, 0.04, white, cx, (y0 + y1) / 2 - 0.02, 0);
    for (const f of [0.3, 0.7]) dk.cyl(0.018, 0.018, y1 - y0 - 0.1, 6, chrome, -s * dw * f, (y0 + y1) / 2, -0.04);
    for (const h of [0.35, 0.65]) dk.box(0.2, 0.03, 0.03, chrome, -s * dw * 0.5, y0 + (y1 - y0) * h, -0.04);
    for (const h of [0.15, 0.5, 0.85]) dk.box(0.12, 0.06, 0.05, dark, -s * 0.05, y0 + (y1 - y0) * h, -0.02);
    pivot.add(dk.build());
    root.add(pivot);
    doors.push(pivot);
  }
  return { root, stripe, doors: [doors[0], doors[1]] };
}

/** Swing the doors: 0 closed, 1 folded flat against the trailer sides. */
export function setTruckDoors(m: TruckModel, open: number) {
  const a = open * Math.PI * 1.5;
  m.doors[0].rotation.y = a;
  m.doors[1].rotation.y = -a;
  m.doors[0].position.x = -1.28 - open * 0.04;
  m.doors[1].position.x = 1.28 + open * 0.04;
}

/* ---------- Cameras ---------- */

/** A CCTV camera on a pendant pole from the roof: a bullet (long range) or a dome (wide). */
export function buildCameraMount(dome: boolean, pole: number): THREE.Group {
  const g = new THREE.Group();
  const housing = std(0xeeeeef, { roughness: 0.35, metalness: 0.1 });
  const dark = std(0x26272b, { roughness: 0.5, metalness: 0.4 });
  const lens = std(0x0b0d10, { roughness: 0.05, metalness: 0.8 });
  const smoke = std(0x1b1d22, { roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.85 });
  const led = std(0xff3030, { emissive: 0xff2020, emissiveIntensity: 1 });
  const base = new Kit();
  base.cyl(0.03, 0.03, pole, 8, dark, 0, pole / 2 + 0.05, 0);
  base.cyl(0.09, 0.09, 0.03, 12, dark, 0, pole + 0.05, 0);
  if (dome) {
    base.cyl(0.17, 0.17, 0.08, 20, housing, 0, 0, 0);
    base.add(new THREE.SphereGeometry(0.13, 16, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), smoke, 0, -0.04, 0);
    base.sphere(0.04, lens, 0.06, -0.1, 0, 1, 1, 1, 8);
  } else {
    base.box(0.06, 0.06, 0.06, dark, -0.05, 0.02, 0);
  }
  g.add(base.build(false));
  const head = new THREE.Group();
  head.name = "head";
  if (!dome) {
    const h = new Kit();
    h.bar(V(-0.05, 0.02, 0), V(0.05, 0, 0), 0.04, 0.04, dark);
    h.cyl(0.075, 0.075, 0.38, 14, housing, 0.25, 0, 0, 0, 0, Math.PI / 2);
    h.box(0.48, 0.015, 0.19, housing, 0.27, 0.09, 0);
    h.cyl(0.06, 0.06, 0.02, 14, lens, 0.44, 0, 0, 0, 0, Math.PI / 2);
    h.box(0.015, 0.015, 0.015, led, 0.44, -0.05, 0.05);
    head.add(h.build(false));
  }
  g.add(head);
  return g;
}

/* ---------- Floor ---------- */

/** The floor texture spans the floor plus this margin all round (under the walls). */
export const FLOOR_MARGIN = 0.3;
const PPM = 40;

/** Paint concrete, joints, walkways, zones, labels, dock markings and uncovered bays onto a texture. */
export function paintFloor(s: SimState, pal: Palette, maxAniso: number): THREE.CanvasTexture {
  const W = Math.round((FLOOR_W + FLOOR_MARGIN * 2) * PPM);
  const H = Math.round((FLOOR_H + FLOOR_MARGIN * 2) * PPM);
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext("2d")!;
  const X = (m: number) => (m + FLOOR_MARGIN) * PPM;
  const dark = pal.dark;
  const r = rng(29);

  // Polished concrete: base, cloudy trowel marks, fine speckle
  ctx.fillStyle = dark ? "#3a3b40" : "#cdcac3";
  ctx.fillRect(0, 0, W, H);
  for (let i = 0; i < 260; i++) {
    const x = r() * W;
    const y = r() * H;
    const rad = 40 + r() * 160;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    const c = r() < 0.5 ? "255,255,255" : "0,0,0";
    g.addColorStop(0, `rgba(${c},${(0.015 + r() * 0.035).toFixed(3)})`);
    g.addColorStop(1, `rgba(${c},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  for (let i = 0; i < 26000; i++) {
    ctx.fillStyle = `rgba(${r() < 0.5 ? "255,255,255" : "0,0,0"},${(r() * 0.06).toFixed(3)})`;
    ctx.fillRect(r() * W, r() * H, 1 + r() * 1.5, 1 + r() * 1.5);
  }
  // Tyre marks along the main aisles
  ctx.strokeStyle = dark ? "rgba(0,0,0,0.16)" : "rgba(40,40,40,0.06)";
  ctx.lineWidth = 0.18 * PPM;
  for (const [x0, y0, x1, y1] of [
    [1, 22, 39, 22.6],
    [1, 6.6, 28, 6.3],
    [28.4, 6, 28.6, 22],
  ]) {
    for (const off of [-0.35, 0.35]) {
      ctx.beginPath();
      ctx.moveTo(X(x0 + (x0 === x1 ? off : 0)), X(y0 + (y0 === y1 ? off : 0) + off));
      ctx.lineTo(X(x1 + off * 0.3), X(y1 + off));
      ctx.stroke();
    }
  }
  // Saw-cut joints every 6 m
  for (let x = 0; x <= FLOOR_W; x += 6) {
    ctx.fillStyle = dark ? "rgba(0,0,0,0.35)" : "rgba(0,0,0,0.16)";
    ctx.fillRect(X(x) - 1, X(0), 2, FLOOR_H * PPM);
    ctx.fillStyle = dark ? "rgba(255,255,255,0.05)" : "rgba(255,255,255,0.35)";
    ctx.fillRect(X(x) + 1, X(0), 1, FLOOR_H * PPM);
  }
  for (let y = 0; y <= FLOOR_H; y += 6) {
    ctx.fillStyle = dark ? "rgba(0,0,0,0.35)" : "rgba(0,0,0,0.16)";
    ctx.fillRect(X(0), X(y) - 1, FLOOR_W * PPM, 2);
    ctx.fillStyle = dark ? "rgba(255,255,255,0.05)" : "rgba(255,255,255,0.35)";
    ctx.fillRect(X(0), X(y) + 1, FLOOR_W * PPM, 1);
  }

  const yellow = "#f2c200";
  const line = (x0: number, y0: number, x1: number, y1: number, w = 0.1, color = yellow) => {
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.92;
    ctx.fillRect(X(Math.min(x0, x1)) - (x0 === x1 ? (w * PPM) / 2 : 0), X(Math.min(y0, y1)) - (y0 === y1 ? (w * PPM) / 2 : 0), Math.max(w * PPM, Math.abs(x1 - x0) * PPM), Math.max(w * PPM, Math.abs(y1 - y0) * PPM));
    ctx.globalAlpha = 1;
  };
  // Main aisle edges (forklift traffic) and a pedestrian crossing
  line(1, 20.9, 39, 20.9);
  line(1, 23.8, 14, 23.8);
  line(1, 7.6, 2.6, 7.6);
  line(27.5, 5.4, 27.5, 20.9);
  line(29.5, 7.6, 29.5, 20.9);
  for (let i = 0; i < 7; i++) {
    ctx.fillStyle = dark ? "rgba(240,240,240,0.55)" : "rgba(255,255,255,0.9)";
    ctx.fillRect(X(11.2), X(21.2 + i * 0.37), 1.6 * PPM, 0.2 * PPM);
  }
  // Yellow corner marks at the end of every rack
  for (const rk of s.layout.racks) {
    const len = rk.bays * BAY_W;
    const w = rk.dir === "h" ? len : 1;
    const h = rk.dir === "h" ? 1 : len;
    const m = 0.35;
    for (const [cx, cy, sx, sy] of [
      [rk.x, rk.y, 1, 1],
      [rk.x + w, rk.y, -1, 1],
      [rk.x, rk.y + h, 1, -1],
      [rk.x + w, rk.y + h, -1, -1],
    ] as const) {
      line(cx - sx * 0.08, cy - sy * 0.08, cx + sx * m, cy - sy * 0.08, 0.07);
      line(cx - sx * 0.08, cy - sy * 0.08, cx - sx * 0.08, cy + sy * m, 0.07);
    }
  }

  const zoneColor = { in: pal.accent, out: pal.success, work: pal.warning, label: pal.subtle } as const;
  const font = (m: number, weight = 700) => `${weight} ${Math.round(m * PPM)}px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
  for (const z of ZONES) {
    const col = zoneColor[z.kind];
    if (z.kind !== "label") {
      ctx.fillStyle = col;
      ctx.globalAlpha = dark ? 0.14 : 0.1;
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
    ctx.fillStyle = yellow;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(X(d.x), X(y0), d.width * PPM, 0.12 * PPM);
    ctx.fillRect(X(d.x), X(y0 + 1) - 0.12 * PPM, d.width * PPM, 0.12 * PPM);
    ctx.fillRect(X(d.x), X(y0), 0.12 * PPM, PPM);
    ctx.fillRect(X(d.x + d.width) - 0.12 * PPM, X(y0), 0.12 * PPM, PPM);
    ctx.globalAlpha = 1;
    ctx.fillStyle = dark ? yellow : "#7a5c00";
    ctx.font = font(0.4);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(d.label, X(d.x + 0.75), X(y0 + 0.5));
    ctx.textAlign = "left";
  }

  // Rack aisle names at the start of each rack
  ctx.fillStyle = dark ? "rgba(255,255,255,0.75)" : "rgba(0,0,0,0.6)";
  ctx.font = font(0.5);
  ctx.textBaseline = "middle";
  for (const rk of s.layout.racks) {
    const label = rackLabel(rk);
    if (rk.dir === "h") {
      ctx.textAlign = "right";
      ctx.fillText(label, X(rk.x) - 0.15 * PPM, X(rk.y + 0.5));
    } else {
      ctx.textAlign = "center";
      ctx.fillText(label, X(rk.x + 0.5), X(rk.y) - 0.35 * PPM);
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
      const rk = s.layout.racks[bay.rack];
      const depth = 0.5;
      if (rk.dir === "h") {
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

export type { Mat };
