/**
 * Pallet racks, pick shelving and what's on them, all instanced.
 * The structure is built once per layout; contents are refreshed a few times
 * a second from the sim's stock.
 */

import * as THREE from "three";
import { BAY_W, bayLetter, FLOOR_H, FLOOR_W, rackLabel, SKUS, type Rack } from "./catalog";
import { barMatrix, instanced, std } from "./kit3d";
import { PALLET_A, PALLET_H, palletGeometry, TOTE, toteGeometry } from "./models3d";
import { stockStatus, type SimState } from "./sim";
import { cartonTexture, rng, signTexture, wireDeckTexture } from "./textures3d";

export const wx = (x: number) => x - FLOOR_W / 2;
export const wz = (y: number) => y - FLOOR_H / 2;

/* Rack dimensions (metres) */
export const R_LEVEL = 1.15;
export const R_HEIGHT = 4.75;
export const P_LEVEL = 0.75;
export const P_HEIGHT = 2.4;
const R_LEVELS = 4;
const P_DECKS = 4;

const STATUS_COLOR = { ok: 0x34c759, low: 0xffa21a, out: 0xff3b30 } as const;

export interface Slot {
  /** Centre of the bin on the floor, three.js coords. */
  cx: number;
  cz: number;
  /** Height of the shelf surface. */
  base: number;
  height: number;
  /** Length along the rack, depth across it. */
  len: number;
  depth: number;
  alongX: boolean;
  pallet: boolean;
  /** Unit vector from the bin towards the aisle it is picked from (three.js x, z). */
  nx: number;
  nz: number;
}

/** Which side (0 or 1, across the rack) its bays are picked from. */
function accessSide(s: SimState, rackIndex: number): number {
  const bay = s.geo.bays.find((b) => b.rack === rackIndex && b.access);
  if (!bay?.access) return 0;
  const r = s.layout.racks[rackIndex];
  return r.dir === "h" ? (bay.access.y < bay.y ? 0 : 1) : bay.access.x < bay.x ? 0 : 1;
}

/** Bin id -> where it is in 3D. */
export function binSlot(s: SimState, bin: string): Slot | null {
  const bi = s.geo.bayOfBin.get(bin);
  if (bi == null) return null;
  const bay = s.geo.bays[bi];
  const r = s.layout.racks[bay.rack];
  const level = Number(bin.slice(bin.lastIndexOf("-") + 1)) || 1;
  const pallet = r.zone === "R";
  const base = pallet ? 0.15 + (level - 1) * R_LEVEL : 0.12 + (level - 1) * P_LEVEL;
  let nx = 0;
  let nz = 1;
  if (bay.access) {
    if (r.dir === "h") nz = bay.access.y < bay.y ? -1 : 1;
    else {
      nz = 0;
      nx = bay.access.x < bay.x ? -1 : 1;
    }
  }
  return {
    cx: wx(bay.x + bay.w / 2),
    cz: wz(bay.y + bay.h / 2),
    base,
    height: pallet ? R_LEVEL - 0.15 : P_LEVEL - 0.1,
    len: BAY_W,
    depth: 1,
    alongX: r.dir === "h",
    pallet,
    nx,
    nz,
  };
}

/** Footprint box of a rack for line-of-sight tests (three.js coords). */
export function rackBox(r: Rack): THREE.Box3 {
  const len = r.bays * BAY_W;
  const w = r.dir === "h" ? len : 1;
  const h = r.dir === "h" ? 1 : len;
  const H = r.zone === "R" ? R_HEIGHT : P_HEIGHT;
  return new THREE.Box3(new THREE.Vector3(wx(r.x), 0, wz(r.y)), new THREE.Vector3(wx(r.x + w), H, wz(r.y + h)));
}

type Inst = { m: THREE.Matrix4; c?: THREE.ColorRepresentation };

export interface RackScene {
  group: THREE.Group;
  /** Invisible box per bay, for tap-to-pick (instanceId = bay index). */
  pick: THREE.InstancedMesh | null;
  update(s: SimState): void;
}

export function buildRacks(s: SimState, dark: boolean): RackScene {
  const group = new THREE.Group();
  const posts: Inst[] = [];
  const braces: Inst[] = [];
  const beams: Inst[] = [];
  const decks: Inst[] = [];
  const shelves: Inst[] = [];
  const guards: Inst[] = [];
  const plates: Inst[] = [];
  const pickBoxes: Inst[] = [];
  const blue = 0x1f4f9a;
  const grey = 0x8b929c;

  s.layout.racks.forEach((r, ri) => {
    const len = r.bays * BAY_W;
    const R = r.zone === "R";
    const H = R ? R_HEIGHT : P_HEIGHT;
    const side = accessSide(s, ri);
    const h = r.dir === "h";
    // (a along the rack, d across it) -> three.js (x, z)
    const at = (a: number, d: number) => (h ? { x: wx(r.x + a), z: wz(r.y + d) } : { x: wx(r.x + d), z: wz(r.y + a) });
    const box = (a: number, d: number, y: number, sa: number, sd: number, sy: number) => {
      const p = at(a, d);
      return new THREE.Matrix4().compose(new THREE.Vector3(p.x, y, p.z), new THREE.Quaternion(), new THREE.Vector3(h ? sa : sd, sy, h ? sd : sa));
    };
    const pt = (a: number, d: number, y: number) => {
      const p = at(a, d);
      return new THREE.Vector3(p.x, y, p.z);
    };
    const ry = h ? 0 : Math.PI / 2;

    for (let b = 0; b <= r.bays; b++) {
      const a = Math.min(len - 0.05, Math.max(0.05, b * BAY_W));
      const d0 = R ? 0.06 : 0.03;
      const d1 = 1 - d0;
      for (const d of [d0, d1]) {
        posts.push({ m: box(a, d, H / 2, R ? 0.085 : 0.04, R ? 0.07 : 0.04, H), c: R ? blue : grey });
        if (R) plates.push({ m: box(a, d, 0.008, 0.15, 0.13, 0.016), c: 0x6b7078 });
      }
      if (R) {
        // Lacing between the two posts of the frame
        let y = 0.12;
        let up = false;
        braces.push({ m: barMatrix(pt(a, d0, y), pt(a, d1, y), 0.035, 0.03), c: blue });
        while (y + 0.62 < H - 0.1) {
          const y2 = y + 0.62;
          braces.push({ m: barMatrix(pt(a, up ? d0 : d1, y), pt(a, up ? d1 : d0, y2), 0.03, 0.025), c: blue });
          y = y2;
          up = !up;
        }
        braces.push({ m: barMatrix(pt(a, d0, H - 0.06), pt(a, d1, H - 0.06), 0.035, 0.03), c: blue });
        // Upright protector on the aisle side
        guards.push({ m: box(a, side ? 1.04 : -0.04, 0.22, 0.16, 0.1, 0.44), c: 0xf2c200 });
      }
    }
    // Row-end guards
    if (R) {
      for (const a of [-0.18, len + 0.18]) {
        guards.push({ m: box(a, 0.5, 0.32, 0.12, 1.15, 0.14), c: 0xf2c200 });
        for (const d of [-0.02, 1.02]) guards.push({ m: box(a, d, 0.25, 0.1, 0.1, 0.5), c: 0xf2c200 });
      }
    }
    for (let b = 0; b < r.bays; b++) {
      const a = b * BAY_W + BAY_W / 2;
      pickBoxes.push({ m: box(a, 0.5, H / 2, BAY_W, 1, H) });
      if (R) {
        for (let l = 1; l <= R_LEVELS; l++) {
          const top = 0.15 + (l - 1) * R_LEVEL;
          for (const d of [0.035, 0.965]) beams.push({ m: box(a, d, top - 0.065, BAY_W - 0.09, 0.05, 0.13), c: 0xe8641c });
          const p = at(a, 0.5);
          decks.push({ m: new THREE.Matrix4().compose(new THREE.Vector3(p.x, top + 0.004, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry), new THREE.Vector3(1, 1, 1)) });
        }
      } else {
        for (let l = 1; l <= P_DECKS; l++) {
          const y = 0.1 + (l - 1) * P_LEVEL;
          shelves.push({ m: box(a, 0.5, y, BAY_W - 0.05, 0.95, 0.03), c: dark ? 0xa9afb8 : 0xc7ccd3 });
          shelves.push({ m: box(a, side ? 0.975 : 0.025, y + 0.03, BAY_W - 0.05, 0.015, 0.06), c: 0x7d848e });
        }
        // Cross bracing on the back
        const back = side ? 0.015 : 0.985;
        braces.push({ m: barMatrix(pt(a - BAY_W / 2 + 0.05, back, 0.1), pt(a + BAY_W / 2 - 0.05, back, P_HEIGHT - 0.1), 0.012, 0.012), c: grey });
        braces.push({ m: barMatrix(pt(a + BAY_W / 2 - 0.05, back, 0.1), pt(a - BAY_W / 2 + 0.05, back, P_HEIGHT - 0.1), 0.012, 0.012), c: grey });
      }
    }

    // Bay labels along the second beam (or shelf lip) facing the aisle
    const labelY = R ? 0.15 + R_LEVEL - 0.065 : 0.1 + P_LEVEL + 0.03;
    const cells = Array.from({ length: r.bays }, (_, b) => `${rackLabel(r)}-${bayLetter(b)}`);
    // Seen from the aisle, bay A must be on the correct end.
    if (h !== !!side) cells.reverse();
    const lt = signTexture(cells, { bg: "#f7f7f2", fg: "#111", px: 40, cellW: 400, border: "#333", plate: 0.2 });
    const lm = new THREE.Mesh(new THREE.PlaneGeometry(len, R ? 0.09 : 0.05), new THREE.MeshStandardMaterial({ map: lt, roughness: 0.6, alphaTest: 0.5 }));
    const lp = at(len / 2, side ? 1.0 : 0.0);
    const out = side ? 1 : -1;
    lm.position.set(lp.x + (h ? 0 : out * 0.03), labelY, lp.z + (h ? out * 0.03 : 0));
    lm.rotation.y = h ? (side ? 0 : Math.PI) : side ? Math.PI / 2 : -Math.PI / 2;
    group.add(lm);
    // Aisle sign on top of the end frame
    const st = signTexture([rackLabel(r)], { bg: R ? "#1f4f9a" : "#3a3f47", fg: "#fff", px: 64, cellW: 160 });
    const sm = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.36), new THREE.MeshStandardMaterial({ map: st, roughness: 0.5, side: THREE.DoubleSide }));
    const sp = at(-0.02, 0.5);
    sm.position.set(sp.x, H + 0.25, sp.z);
    sm.rotation.y = h ? -Math.PI / 2 : Math.PI;
    group.add(sm);
  });

  const unit = () => new THREE.BoxGeometry(1, 1, 1);
  const steel = std(0xffffff, { roughness: 0.45, metalness: 0.45 });
  if (posts.length) group.add(instanced(unit(), steel, posts));
  if (braces.length) group.add(instanced(unit(), steel, braces, true, false));
  if (plates.length) group.add(instanced(unit(), steel, plates, false, true));
  if (beams.length) group.add(instanced(unit(), std(0xffffff, { roughness: 0.4, metalness: 0.3 }), beams));
  if (guards.length) group.add(instanced(unit(), std(0xffffff, { roughness: 0.5, metalness: 0.2 }), guards));
  if (shelves.length) group.add(instanced(unit(), std(0xffffff, { roughness: 0.55, metalness: 0.4 }), shelves));
  if (decks.length) {
    const dg = new THREE.PlaneGeometry(BAY_W - 0.1, 0.95).rotateX(-Math.PI / 2);
    // Blended, not alpha-tested: a hard cut-off breaks thin wires into dots from a distance.
    const map = wireDeckTexture();
    const dm = std(0xffffff, { map, transparent: true, depthWrite: false, side: THREE.DoubleSide, metalness: 0.5, roughness: 0.5 });
    const mesh = instanced(dg, dm, decks, true, true);
    // Shadows can't blend, so they still use the cut-off.
    mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ map, alphaTest: 0.4, side: THREE.DoubleSide });
    group.add(mesh);
  }
  let pick: THREE.InstancedMesh | null = null;
  if (pickBoxes.length) {
    pick = instanced(unit(), new THREE.MeshBasicMaterial({ visible: false }), pickBoxes, false, false);
    group.add(pick);
  }

  /* ---------- Contents ---------- */
  const bins = Math.max(1, s.geo.binIds.length);
  const cartonMat = std(0xffffff, { map: cartonTexture(), roughness: 0.85 });
  const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, n: number, cast = true) => {
    const m = new THREE.InstancedMesh(geo, mat, n);
    m.setColorAt(0, new THREE.Color(0xffffff));
    m.count = 0;
    m.castShadow = cast;
    m.receiveShadow = true;
    m.frustumCulled = false;
    group.add(m);
    return m;
  };
  const pallets = mk(palletGeometry(), std(0xffffff, { roughness: 0.9 }), bins * 2);
  const cartons = mk(unit(), cartonMat, bins * 32);
  const wraps = mk(unit(), std(0xf2f6fa, { transparent: true, opacity: 0.22, roughness: 0.1, metalness: 0.1, depthWrite: false }), bins * 2, false);
  const totes = mk(toteGeometry(), std(0xffffff, { roughness: 0.55 }), bins * 3);
  const tags = mk(unit(), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), bins, false);
  wraps.renderOrder = 1;

  const M = new THREE.Matrix4();
  const P = new THREE.Vector3();
  const Q = new THREE.Quaternion();
  const S = new THREE.Vector3();
  const C = new THREE.Color();
  const yAxis = new THREE.Vector3(0, 1, 0);
  // A per-product look: carton tint and size
  const look = SKUS.map((_, i) => {
    const r = rng(i * 131 + 7);
    const white = r() < 0.22;
    const tint = white ? new THREE.Color(0xeeeeea) : new THREE.Color().setHSL(0.08 + r() * 0.03, 0.35 + r() * 0.15, 0.62 + r() * 0.12);
    return { tint, th: 0.17 + r() * 0.03, tote: [0x2f6fd0, 0x2f6fd0, 0x3a3f47, 0xd9482b, 0x2e9e5b][Math.floor(r() * 5)] };
  });
  const woodTint = [0xc9a272, 0xb89060, 0xd4b080, 0xa98458];

  function update(st: SimState) {
    let np = 0;
    let nc = 0;
    let nw = 0;
    let nt = 0;
    let ng = 0;
    for (const stock of st.stock) {
      if (!stock.bin) continue;
      const slot = binSlot(st, stock.bin);
      if (!slot) continue;
      const status = stockStatus(stock);
      const fill = Math.min(1, stock.qty / SKUS[stock.sku].max);
      const lk = look[stock.sku];
      Q.setFromAxisAngle(yAxis, slot.alongX ? 0 : Math.PI / 2);
      // (a along, d across, y) -> world
      const W = (a: number, d: number, y: number) => (slot.alongX ? P.set(slot.cx + a, y, slot.cz + d) : P.set(slot.cx + d, y, slot.cz + a));
      const Sz = (a: number, y: number, d: number) => S.set(a, y, d);

      // Status tag on the beam / shelf lip, facing the aisle
      if (ng < tags.instanceMatrix.count) {
        const off = 0.53;
        W(0, 0, 0);
        P.x += slot.nx * off;
        P.z += slot.nz * off;
        P.y = slot.pallet ? slot.base - 0.065 : slot.base + 0.02;
        M.compose(P, Q, Sz(0.34, slot.pallet ? 0.11 : 0.07, 0.03));
        tags.setMatrixAt(ng, M);
        tags.setColorAt(ng, C.set(STATUS_COLOR[status]));
        ng++;
      }
      if (stock.qty <= 0) continue;

      if (slot.pallet) {
        const n = Math.max(1, Math.round(fill * 32));
        const th = 0.2;
        for (let p = 0; p < 2; p++) {
          const c = Math.min(16, n - p * 16);
          if (c <= 0) break;
          const pa = p === 0 ? -0.48 : 0.48;
          if (np < pallets.instanceMatrix.count) {
            M.compose(W(pa, 0, slot.base), Q, Sz(1, 1, 1));
            pallets.setMatrixAt(np, M);
            pallets.setColorAt(np, C.set(woodTint[(stock.sku + p) % woodTint.length]));
            np++;
          }
          for (let i = 0; i < c && nc < cartons.instanceMatrix.count; i++) {
            const t = Math.floor(i / 4);
            const q = i % 4;
            const ca = (q & 1 ? 0.2 : -0.2) * (PALLET_A / 0.8);
            const cd = q & 2 ? 0.245 : -0.245;
            M.compose(W(pa + ca, cd, slot.base + PALLET_H + t * th + th / 2), Q, Sz(0.385, th - 0.008, 0.48));
            cartons.setMatrixAt(nc, M);
            cartons.setColorAt(nc, C.copy(lk.tint).offsetHSL(0, 0, ((i * 37) % 7) * 0.006 - 0.02));
            nc++;
          }
          if (c >= 4 && nw < wraps.instanceMatrix.count) {
            const full = Math.floor(c / 4);
            M.compose(W(pa, 0, slot.base + PALLET_H + (full * th) / 2), Q, Sz(0.81, full * th + 0.01, 1.01));
            wraps.setMatrixAt(nw++, M);
          }
        }
      } else {
        const count = Math.min(3, Math.max(1, Math.ceil(fill * 3)));
        for (let i = 0; i < count; i++) {
          const ta = (i - 1) * 0.63;
          if (nt < totes.instanceMatrix.count) {
            M.compose(W(ta, 0, slot.base), Q, Sz(1, 1, 1));
            totes.setMatrixAt(nt, M);
            totes.setColorAt(nt, C.set(lk.tote));
            nt++;
          }
          const level = Math.min(1, fill * 3 - i);
          const hgt = Math.max(0.05, (TOTE.h - 0.04) * (0.4 + 0.6 * level));
          if (nc < cartons.instanceMatrix.count) {
            M.compose(W(ta, 0, slot.base + 0.02 + hgt / 2), Q, Sz(TOTE.a - 0.08, hgt, TOTE.d - 0.12));
            cartons.setMatrixAt(nc, M);
            cartons.setColorAt(nc, C.copy(lk.tint));
            nc++;
          }
        }
      }
    }
    for (const [m, n] of [
      [pallets, np],
      [cartons, nc],
      [wraps, nw],
      [totes, nt],
      [tags, ng],
    ] as const) {
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  return { group, pick, update };
}
