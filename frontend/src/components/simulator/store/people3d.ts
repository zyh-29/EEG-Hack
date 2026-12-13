/**
 * Shoppers and staff in 3D: jointed, instanced figures (one draw call per body
 * part) with a walk cycle, idle and reach poses, backpacks, carts and baskets.
 *
 * Figures are modelled in metres facing +x, then scaled into world units
 * (two units per metre) by each person's height.
 */
import * as THREE from "three";
import { Batch, hash, rng } from "./models3d";

export type Pose = "walk" | "browse" | "conceal" | "queue" | "pay" | "staff";

export interface PersonIn {
  id: number;
  x: number;
  z: number;
  action: Pose;
  backpack: boolean;
  /** Items picked so far (fills the cart or basket). */
  items: number;
  /** Where to look while standing (a shelf, a counter); null to keep the heading. */
  look: { x: number; z: number } | null;
  /** An open alert about them: drawn in bright amber, or red when severe. */
  flagged?: "warning" | "severe";
  /** Staff: fixed heading and uniform colour. */
  yaw?: number;
  uniform?: string;
}

const UNITS = 2;
const ALERT_TINT = { warning: new THREE.Color(0xff9f0a), severe: new THREE.Color(0xff1a1a) };
const SKIN = [0xf3d2b3, 0xe8b894, 0xd29e76, 0xb07a52, 0x8a5a3c, 0x5e3b26, 0xf6dcc6];
const HAIR = [0x1c1612, 0x2e1f16, 0x4a3020, 0x6b4a2c, 0xa77d4c, 0xd7b47a, 0x8f8f8f, 0x6d2c1a];
const TOPS = [
  0x1f2a44, 0x2b2b2e, 0x8a8f98, 0xe8e6e1, 0x3c5a80, 0x5a6b3c, 0x7a2e3a, 0xc9b28f, 0xb5442f, 0xd9a43a, 0x3f7f78, 0x6a4c8c, 0xf0f0f0, 0x9db4c8,
];
const BOTTOMS = [0x2c3e5c, 0x34495e, 0x1f1f22, 0x4b5563, 0xb59f7a, 0x3a4a6b, 0x5b6f8f, 0x6b5a48];
const SHOES = [0xf2f2f2, 0x1d1d1f, 0x6b4a2c, 0x8a8f98, 0x2c3e5c, 0xc0392b];
const PACKS = [0x1d1d1f, 0x2c3e5c, 0x5a6b3c, 0x7a2e3a, 0x4b5563, 0x8a6a3c];

interface Look {
  h: number;
  skin: THREE.Color;
  hair: THREE.Color;
  long: boolean;
  bald: boolean;
  top: THREE.Color;
  sleeves: boolean;
  bottom: THREE.Color;
  shorts: boolean;
  shoe: THREE.Color;
  pack: THREE.Color;
  carry: "cart" | "basket" | "none";
}

interface Anim {
  x: number;
  z: number;
  yaw: number;
  phase: number;
  amp: number;
  headYaw: number;
  t: number;
}

function lookFor(id: number, uniform?: string): Look {
  const r = rng(hash(`p${id}`));
  const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
  const kid = !uniform && r() < 0.08;
  const h = kid ? 0.6 + r() * 0.1 : 0.9 + r() * 0.2;
  const long = r() < 0.4;
  const carryRoll = r();
  return {
    h,
    skin: new THREE.Color(pick(SKIN)),
    hair: new THREE.Color(pick(HAIR)),
    long,
    bald: !long && r() < 0.08,
    top: uniform ? new THREE.Color(uniform) : new THREE.Color(pick(TOPS)),
    sleeves: uniform ? true : r() < 0.55,
    bottom: new THREE.Color(uniform ? 0x3b3b3f : pick(BOTTOMS)),
    shorts: !uniform && r() < 0.15,
    shoe: new THREE.Color(pick(SHOES)),
    pack: new THREE.Color(pick(PACKS)),
    carry: uniform || kid ? "none" : carryRoll < 0.38 ? "cart" : carryRoll < 0.68 ? "basket" : "none",
  };
}

/* ---------------- Geometry (metres) ---------------- */

const v2 = (pts: number[][]) => pts.map(([x, y]) => new THREE.Vector2(x, y));

function merge(parts: [THREE.BufferGeometry, THREE.Matrix4?][]): THREE.BufferGeometry {
  const b = new Batch();
  const white = new THREE.Color(1, 1, 1);
  for (const [g, m] of parts) b.add(g, m ?? new THREE.Matrix4(), white);
  const out = b.build()!;
  out.deleteAttribute("color");
  return out;
}

function torsoGeo() {
  // Lathe around y, then squashed front-to-back: waist, chest, shoulders.
  const g = new THREE.LatheGeometry(
    v2([[0, 0.9], [0.15, 0.9], [0.16, 1.0], [0.15, 1.1], [0.165, 1.28], [0.17, 1.37], [0.14, 1.44], [0.06, 1.47], [0, 1.47]]),
    14,
  );
  return g.scale(0.72, 1, 1.18);
}

function hipsGeo() {
  const g = new THREE.LatheGeometry(v2([[0, 0.8], [0.13, 0.8], [0.16, 0.86], [0.16, 0.95], [0, 0.95]]), 14);
  return g.scale(0.78, 1, 1.12);
}

function headGeo() {
  const skull = new THREE.SphereGeometry(0.1, 14, 10).scale(1.0, 1.18, 0.82);
  const nose = new THREE.BoxGeometry(0.03, 0.045, 0.026);
  const ear = new THREE.SphereGeometry(0.022, 6, 4).scale(0.6, 1, 1);
  const chin = new THREE.SphereGeometry(0.06, 8, 6).scale(1, 0.8, 1);
  const m = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
  return merge([
    [skull],
    [nose, m(0.1, -0.01, 0)],
    [ear, m(-0.005, 0, 0.082)],
    [ear, m(-0.005, 0, -0.082)],
    [chin, m(0.035, -0.07, 0)],
  ]).translate(0, 1.61, 0);
}

function hairGeo(long: boolean) {
  const cap = new THREE.SphereGeometry(0.108, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.56).scale(1.02, 1.18, 0.86).rotateZ(0.42);
  const parts: [THREE.BufferGeometry, THREE.Matrix4?][] = [[cap, new THREE.Matrix4().makeTranslation(-0.008, 1.62, 0)]];
  if (long) {
    const back = new THREE.CapsuleGeometry(0.06, 0.16, 3, 10).scale(0.75, 1, 1.35);
    parts.push([back, new THREE.Matrix4().makeTranslation(-0.06, 1.53, 0)]);
  }
  return merge(parts);
}

/** A limb hanging from its joint at y=0 down to -len. */
function limbGeo(r: number, len: number, rEnd = r) {
  const g = new THREE.CapsuleGeometry(1, len, 3, 8);
  // Taper: scale x/z by a blend between r and rEnd along y.
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const t = THREE.MathUtils.clamp(0.5 - y / (len + 2), 0, 1);
    const k = r + (rEnd - r) * t;
    p.setXYZ(i, p.getX(i) * k, y * 1, p.getZ(i) * k);
  }
  // CapsuleGeometry's caps are radius 1; squash them to the limb radius.
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    const over = Math.abs(y) - len / 2;
    if (over > 0) p.setY(i, Math.sign(y) * (len / 2 + over * (y > 0 ? r : rEnd)));
  }
  g.computeVertexNormals();
  return g.translate(0, -len / 2, 0);
}

function shoeGeo() {
  const g = new THREE.CapsuleGeometry(0.045, 0.17, 3, 8).rotateZ(Math.PI / 2).scale(1, 0.85, 1.1);
  return g.translate(0.05, -0.045, 0);
}

function packGeo() {
  const body = new THREE.BoxGeometry(0.15, 0.34, 0.28);
  const pocket = new THREE.BoxGeometry(0.05, 0.14, 0.22);
  const strap = new THREE.BoxGeometry(0.3, 0.02, 0.045);
  const front = new THREE.BoxGeometry(0.02, 0.3, 0.04);
  const m = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);
  return merge([
    [body, m(-0.2, 1.22, 0)],
    [pocket, m(-0.29, 1.15, 0)],
    [strap, m(-0.04, 1.43, 0.09)],
    [strap, m(-0.04, 1.43, -0.09)],
    [front, m(0.115, 1.29, 0.09)],
    [front, m(0.115, 1.29, -0.09)],
  ]);
}

/** Wire mesh for cart baskets: a grid on transparent, repeating every 5 cm. */
export function cartWireMaterial(): THREE.MeshStandardMaterial {
  const c = document.createElement("canvas");
  c.width = c.height = 16;
  const ctx = c.getContext("2d")!;
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 3;
  ctx.strokeRect(0, 0, 16, 16);
  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.MeshStandardMaterial({
    map,
    color: 0xc4c8ce,
    metalness: 0.6,
    roughness: 0.35,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * A shopping cart in metres, origin at the floor centre, handle at -x:
 * `frame` (solid rails, handle, wheels; vertex colours) and `wire` (mesh panels, UVs for the wire texture).
 */
export function cartGeometry(): { frame: THREE.BufferGeometry; wire: THREE.BufferGeometry } {
  const b = new Batch();
  const w = new Batch();
  const rail = new THREE.Color(0xb9bec5);
  const dark = new THREE.Color(0x2b2d31);
  const handle = new THREE.Color(0x3b5bdb);
  const L = 0.82;
  const y0 = 0.42;
  const y1 = 0.95;
  const hb = 0.27;
  const hf = 0.2;
  const bar = 0.022;
  // Top and bottom rails of the basket.
  for (const y of [y0, y1]) {
    for (const s of [-1, 1]) {
      const zb = s * hb;
      const zf = s * hf;
      const len = Math.hypot(L, zb - zf);
      b.box(0, y, (zb + zf) / 2, len, bar, bar, rail, Math.atan2(zb - zf, L));
    }
    b.box(-L / 2, y, 0, bar, bar, hb * 2, rail);
    b.box(L / 2, y, 0, bar, bar, hf * 2, rail);
  }
  for (const [x, z] of [[-L / 2, hb], [-L / 2, -hb], [L / 2, hf], [L / 2, -hf]]) b.box(x, (y0 + y1) / 2, z, bar, y1 - y0, bar, rail);
  // Handle and child seat flap.
  b.box(-L / 2 - 0.1, y1 + 0.06, 0, 0.05, 0.05, 0.58, handle);
  for (const s of [-1, 1]) b.box(-L / 2 - 0.05, y1 + 0.03, s * 0.28, 0.12, 0.03, 0.025, rail);
  b.box(-L / 2 + 0.08, y1 - 0.02, 0, 0.12, 0.03, 0.46, rail);
  // Chassis, bottom tray, wheels.
  for (const s of [-1, 1]) {
    b.box(0, 0.1, s * 0.2, L * 0.95, 0.035, 0.035, rail);
    b.box(-L / 2 + 0.02, 0.27, s * 0.24, 0.035, 0.36, 0.035, rail);
    b.box(L / 2 - 0.04, 0.27, s * 0.17, 0.035, 0.36, 0.035, rail);
  }
  for (const [x, z] of [[-0.36, 0.2], [-0.36, -0.2], [0.34, 0.17], [0.34, -0.17]]) b.box(x, 0.05, z, 0.1, 0.1, 0.035, dark);
  // Wire panels: sides (tapered), back, front, floor, bottom tray.
  const cell = 0.05;
  const plane = new THREE.PlaneGeometry(1, 1);
  const panel = (cx: number, cy: number, cz: number, pw: number, ph: number, rx: number, ry: number) => {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(cx, cy, cz), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, 0, "YXZ")), new THREE.Vector3(pw, ph, 1));
    w.add(plane, m, rail, [pw / cell, ph / cell]);
  };
  const h = y1 - y0;
  for (const s of [-1, 1]) panel(0, y0 + h / 2, s * (hb + hf) / 2, Math.hypot(L, hb - hf), h, 0, -s * Math.atan2(hb - hf, L));
  panel(-L / 2, y0 + h / 2, 0, hb * 2, h, 0, Math.PI / 2);
  panel(L / 2, y0 + h / 2, 0, hf * 2, h, 0, Math.PI / 2);
  panel(0, y0, 0, L, (hb + hf), -Math.PI / 2, 0);
  panel(0, 0.16, 0, L * 0.85, 0.38, -Math.PI / 2, 0);
  const frame = b.build()!;
  const wire = w.build()!;
  wire.deleteAttribute("color");
  plane.dispose();
  return { frame, wire };
}

function basketGeometry(): THREE.BufferGeometry {
  const b = new Batch();
  const c = new THREE.Color(1, 1, 1);
  // Open plastic basket hanging from y=0 (the handle top), metres.
  const w = 0.42;
  const d = 0.28;
  const top = -0.14;
  const bot = -0.38;
  const t = 0.012;
  b.box(0, bot, 0, w, t, d, c);
  b.box(0, (top + bot) / 2, d / 2, w, top - bot, t, c);
  b.box(0, (top + bot) / 2, -d / 2, w, top - bot, t, c);
  b.box(w / 2, (top + bot) / 2, 0, t, top - bot, d, c);
  b.box(-w / 2, (top + bot) / 2, 0, t, top - bot, d, c);
  b.box(0, -0.02, 0, 0.16, 0.02, 0.02, c);
  for (const s of [-1, 1]) b.box(s * 0.09, -0.08, 0, 0.02, 0.13, 0.02, c);
  const g = b.build()!;
  g.deleteAttribute("color");
  return g;
}

function goodsGeometry(): THREE.BufferGeometry {
  const b = new Batch();
  const cols = [0xe76f51, 0x2a9d8f, 0xf4f1de, 0xe9c46a, 0x457b9d, 0x9d0208];
  const r = rng(5);
  for (let i = 0; i < 7; i++) {
    const w = 0.12 + r() * 0.14;
    const h = 0.1 + r() * 0.22;
    b.box(-0.3 + (i % 4) * 0.17, 0.46 + h / 2, -0.12 + Math.floor(i / 4) * 0.22, w, h, 0.14 + r() * 0.08, new THREE.Color(cols[i % cols.length]));
  }
  return b.build()!;
}

/* ---------------- The crowd ---------------- */

const HIDE = new THREE.Matrix4().makeScale(0, 0, 0);

export class Crowd {
  readonly group = new THREE.Group();
  private parts: Record<string, THREE.InstancedMesh> = {};
  private looks = new Map<number, Look>();
  private anim = new Map<number, Anim>();
  private mats: THREE.Material[] = [];
  private geos: THREE.BufferGeometry[] = [];

  // Scratch.
  private root = new THREE.Matrix4();
  private body = new THREE.Matrix4();
  private head = new THREE.Matrix4();
  private a = new THREE.Matrix4();
  private b = new THREE.Matrix4();
  private c = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3();
  private tinted = new THREE.Color();
  private redness = 0;

  constructor(private max: number) {
    const cloth = new THREE.MeshStandardMaterial({ roughness: 0.85 });
    const skin = new THREE.MeshStandardMaterial({ roughness: 0.6 });
    const cartMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.6 });
    const wireMat = cartWireMaterial();
    const cart = cartGeometry();
    const basketMat = new THREE.MeshStandardMaterial({ roughness: 0.5, color: 0xffffff });
    const goodsMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
    const blobMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.1, depthWrite: false });
    this.mats.push(cloth, skin, cartMat, wireMat, basketMat, goodsMat, blobMat);

    const def: [string, THREE.BufferGeometry, THREE.Material, number, boolean][] = [
      ["torso", torsoGeo(), cloth, 1, true],
      ["hips", hipsGeo(), cloth, 1, true],
      ["neck", new THREE.CylinderGeometry(0.048, 0.055, 0.12, 8).translate(0, 1.5, 0), skin, 1, false],
      ["head", headGeo(), skin, 1, true],
      ["hairS", hairGeo(false), cloth, 1, false],
      ["hairL", hairGeo(true), cloth, 1, false],
      ["upper", limbGeo(0.052, 0.24, 0.044), cloth, 2, true],
      ["fore", limbGeo(0.042, 0.2, 0.034), cloth, 2, false],
      ["hand", new THREE.SphereGeometry(0.042, 8, 6).scale(0.8, 1.3, 0.55).translate(0, -0.04, 0), skin, 2, false],
      ["thigh", limbGeo(0.078, 0.36, 0.056), cloth, 2, true],
      ["shin", limbGeo(0.054, 0.36, 0.04), cloth, 2, true],
      ["shoe", shoeGeo(), cloth, 2, false],
      ["pack", packGeo(), cloth, 1, true],
      ["cart", cart.frame, cartMat, 1, true],
      ["cartWire", cart.wire, wireMat, 1, false],
      ["goods", goodsGeometry(), goodsMat, 1, false],
      ["basket", basketGeometry(), basketMat, 1, false],
      ["blob", new THREE.CircleGeometry(0.26, 18).rotateX(-Math.PI / 2).translate(0, 0.012, 0), blobMat, 1, false],
    ];
    const white = new THREE.Color(1, 1, 1);
    for (const [name, geo, mat, per, cast] of def) {
      const m = new THREE.InstancedMesh(geo, mat, max * per);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = cast;
      m.receiveShadow = name !== "blob";
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (mat !== cartMat && mat !== wireMat && mat !== goodsMat && mat !== blobMat) for (let i = 0; i < max * per; i++) m.setColorAt(i, white);
      this.parts[name] = m;
      this.geos.push(geo);
      this.group.add(m);
    }
    this.parts.blob.renderOrder = 1;
    this.parts.cartWire.renderOrder = 2;
  }

  dispose(): void {
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    for (const m of Object.values(this.parts)) m.dispose();
  }

  /** Where person i's hand ended up last frame isn't needed; everything is recomputed per frame. */
  update(list: PersonIn[], dt: number, now: number): void {
    const P = this.parts;
    this.redness = 0.86 + 0.12 * Math.sin(now / 160);
    const seen = new Set<number>();
    let n = 0;
    for (const person of list) {
      if (n >= this.max) break;
      seen.add(person.id);
      let look = this.looks.get(person.id);
      if (!look) {
        look = lookFor(person.id, person.uniform);
        this.looks.set(person.id, look);
      }
      let an = this.anim.get(person.id);
      if (!an) {
        an = { x: person.x, z: person.z, yaw: person.yaw ?? -Math.PI / 2, phase: (person.id % 7) * 0.9, amp: 0, headYaw: 0, t: 0 };
        this.anim.set(person.id, an);
      }
      this.pose(n, person, look, an, dt, now);
      n++;
    }
    for (const id of this.anim.keys()) if (!seen.has(id)) {
      this.anim.delete(id);
      this.looks.delete(id);
    }
    for (const [name, m] of Object.entries(P)) {
      const per = name === "upper" || name === "fore" || name === "hand" || name === "thigh" || name === "shin" || name === "shoe" ? 2 : 1;
      m.count = n * per;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  /** A flagged person's colours, pushed toward a pulsing bright amber or red. */
  private tint(c: THREE.Color, p: PersonIn): THREE.Color {
    return p.flagged ? this.tinted.copy(c).lerp(ALERT_TINT[p.flagged], this.redness) : c;
  }

  private pose(i: number, p: PersonIn, L: Look, an: Anim, dt: number, now: number) {
    const P = this.parts;
    const k = UNITS * L.h;
    const dx = p.x - an.x;
    const dz = p.z - an.z;
    const moved = Math.hypot(dx, dz);
    const speed = dt > 0 ? moved / dt : 0;
    const walking = p.action === "walk" && speed > 0.15;
    // Heading: travel direction while walking, the shelf/counter while standing.
    let want: number | null = null;
    if (p.yaw !== undefined) want = p.yaw;
    else if (moved > 0.004) want = Math.atan2(dz, dx);
    else if (p.look && p.action !== "walk" && p.action !== "queue") want = Math.atan2(p.look.z - p.z, p.look.x - p.x);
    if (want !== null) {
      const diff = Math.atan2(Math.sin(want - an.yaw), Math.cos(want - an.yaw));
      an.yaw += diff * Math.min(1, dt * 8);
    }
    an.x = p.x;
    an.z = p.z;
    an.amp += ((walking ? Math.min(1, speed / 2.2 + 0.35) : 0) - an.amp) * Math.min(1, dt * 6);
    an.phase += (moved * Math.PI * 2) / (2.7 * L.h);
    an.t += dt;
    const amp = an.amp;
    const ph = an.phase;
    const t = now / 1000 + i * 1.37;

    // Root: feet on the floor, facing +x rotated to the heading.
    const bob = amp * 0.028 * Math.cos(ph * 2);
    this.q.setFromAxisAngle(this.v.set(0, 1, 0), -an.yaw);
    this.root.compose(this.v.set(p.x, bob * UNITS, p.z), this.q, this.s.set(k, k, k));

    const cart = L.carry === "cart";
    const basket = L.carry === "basket";
    const idle = 1 - amp;
    // Lean: forward when pushing a cart; a slow sway when standing.
    const lean = (cart ? 0.1 : 0.03 * amp) + idle * 0.015 * Math.sin(t * 0.7);
    const twist = amp * 0.08 * Math.sin(ph);
    this.body.copy(this.root).multiply(this.a.makeTranslation(0, 0.9, 0)).multiply(this.b.makeRotationZ(-lean)).multiply(this.c.makeRotationY(twist)).multiply(this.a.makeTranslation(0, -0.9, 0));

    // Head: glance at the shelf while browsing.
    const browsing = p.action === "browse" || p.action === "conceal";
    const headWant = browsing ? 0.35 * Math.sin(t * 0.5) : p.action === "queue" ? 0.25 * Math.sin(t * 0.3) : 0;
    an.headYaw += (headWant - an.headYaw) * Math.min(1, dt * 3);
    this.head.copy(this.body).multiply(this.a.makeTranslation(0, 1.5, 0)).multiply(this.b.makeRotationY(an.headYaw - twist)).multiply(this.c.makeTranslation(0, -1.5, 0));

    P.torso.setMatrixAt(i, this.body);
    P.hips.setMatrixAt(i, this.root);
    P.neck.setMatrixAt(i, this.body);
    P.head.setMatrixAt(i, this.head);
    P.hairS.setMatrixAt(i, !L.bald && !L.long ? this.head : HIDE);
    P.hairL.setMatrixAt(i, L.long ? this.head : HIDE);
    P.pack.setMatrixAt(i, p.backpack ? this.body : HIDE);
    P.torso.setColorAt(i, this.tint(L.top, p));
    P.hips.setColorAt(i, this.tint(L.bottom, p));
    P.neck.setColorAt(i, this.tint(L.skin, p));
    P.head.setColorAt(i, this.tint(L.skin, p));
    P.hairS.setColorAt(i, this.tint(L.hair, p));
    P.hairL.setColorAt(i, this.tint(L.hair, p));
    P.pack.setColorAt(i, this.tint(L.pack, p));

    // Legs.
    for (let side = 0; side < 2; side++) {
      const sgn = side === 0 ? 1 : -1;
      const swing = Math.sin(ph + side * Math.PI);
      const fwd = Math.cos(ph + side * Math.PI);
      const thigh = amp * 0.42 * swing + idle * (side === 0 ? 0.02 : -0.03);
      const knee = amp * (0.12 + 0.62 * Math.max(0, fwd)) + idle * 0.04;
      const j = i * 2 + side;
      this.a.copy(this.root).multiply(this.b.makeTranslation(0, 0.9, sgn * 0.088)).multiply(this.c.makeRotationZ(thigh));
      P.thigh.setMatrixAt(j, this.a);
      this.a.multiply(this.b.makeTranslation(0, -0.42, 0)).multiply(this.c.makeRotationZ(-knee));
      P.shin.setMatrixAt(j, this.a);
      this.a.multiply(this.b.makeTranslation(0, -0.4, 0)).multiply(this.c.makeRotationZ(knee - thigh));
      P.shoe.setMatrixAt(j, this.a);
      P.thigh.setColorAt(j, this.tint(L.bottom, p));
      P.shin.setColorAt(j, this.tint(L.shorts ? L.skin : L.bottom, p));
      P.shoe.setColorAt(j, this.tint(L.shoe, p));
    }

    // Arms. side 0 is +z (left), side 1 is -z (right).
    const reach = browsing ? Math.pow(Math.max(0, Math.sin(t * 0.8 + p.id)), 2) : 0;
    for (let side = 0; side < 2; side++) {
      const sgn = side === 0 ? 1 : -1;
      let sh = -amp * 0.38 * Math.sin(ph + side * Math.PI) + idle * 0.04;
      let el = 0.22 + amp * 0.18 * Math.max(0, Math.sin(ph + side * Math.PI + Math.PI));
      let out = 0.1;
      if (cart) {
        sh = 0.42;
        el = 0.95;
        out = 0.05;
      } else if (basket && side === 1) {
        sh = 0.02 + amp * 0.04 * Math.sin(ph);
        el = 0.12;
        out = 0.16;
      } else if (side === 1 && browsing) {
        sh = sh * (1 - reach) + reach * (p.action === "conceal" ? 0.25 : 1.25);
        el = el * (1 - reach) + reach * (p.action === "conceal" ? 1.7 : 0.35);
      } else if (side === 1 && p.action === "pay") {
        sh = 0.55 + 0.1 * Math.sin(t * 2);
        el = 0.7;
      } else if (p.action === "staff") {
        sh = 0.25 + 0.15 * Math.sin(t * 1.3 + side * 2);
        el = 1.0 + 0.2 * Math.sin(t * 1.7 + side);
      }
      const j = i * 2 + side;
      this.a.copy(this.body).multiply(this.b.makeTranslation(0, 1.4, sgn * 0.215)).multiply(this.c.makeRotationX(-sgn * out)).multiply(this.b.makeRotationZ(sh));
      P.upper.setMatrixAt(j, this.a);
      this.a.multiply(this.b.makeTranslation(0, -0.29, 0)).multiply(this.c.makeRotationZ(el));
      P.fore.setMatrixAt(j, this.a);
      this.a.multiply(this.b.makeTranslation(0, -0.25, 0));
      P.hand.setMatrixAt(j, this.a);
      P.upper.setColorAt(j, this.tint(L.top, p));
      P.fore.setColorAt(j, this.tint(L.sleeves ? L.top : L.skin, p));
      P.hand.setColorAt(j, this.tint(L.skin, p));
      if (basket && side === 1) {
        // The basket hangs from this hand, upright and square to the body.
        this.v.setFromMatrixPosition(this.a);
        this.c.compose(this.v, this.q, this.s.set(UNITS, UNITS, UNITS));
        P.basket.setMatrixAt(i, this.c);
        P.basket.setColorAt(i, this.tint(BASKET, p));
      }
    }
    if (!basket) P.basket.setMatrixAt(i, HIDE);

    if (cart) {
      this.c.compose(this.v.set(p.x, 0, p.z), this.q, this.s.set(UNITS, UNITS, UNITS)).multiply(this.b.makeTranslation(0.86, 0, 0));
      P.cart.setMatrixAt(i, this.c);
      P.cartWire.setMatrixAt(i, this.c);
      P.goods.setMatrixAt(i, p.items > 0 ? this.c : HIDE);
    } else {
      P.cart.setMatrixAt(i, HIDE);
      P.cartWire.setMatrixAt(i, HIDE);
      P.goods.setMatrixAt(i, HIDE);
    }
    const blob = cart ? 1.5 : 1;
    this.c.compose(this.v.set(p.x, 0, p.z), this.q, this.s.set(k * blob, 1, k));
    if (cart) this.c.multiply(this.b.makeTranslation(0.25, 0, 0));
    P.blob.setMatrixAt(i, this.c);
  }
}

const BASKET = new THREE.Color(0xc0392b).lerp(new THREE.Color(0x2d6cdf), 0.85);
