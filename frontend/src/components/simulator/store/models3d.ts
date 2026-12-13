/**
 * Procedural building blocks for the 3D store: a geometry batcher that merges
 * many small parts into one draw call, canvas textures (floor, product labels,
 * pegboard, price strips, signs) and a few shared shapes. No model files.
 */
import * as THREE from "three";

export const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

/** Small seeded random generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function color(css: string): THREE.Color {
  const c = new THREE.Color();
  try {
    c.setStyle(css);
  } catch {
    c.set(0x888888);
  }
  return c;
}

/* ---------------- Batching ---------------- */

const tmpV = new THREE.Vector3();
const tmpN = new THREE.Vector3();
const tmpNM = new THREE.Matrix3();

/**
 * Collects transformed copies of geometries with a per-part colour, then merges
 * them into one indexed BufferGeometry (position, normal, uv, color).
 */
export class Batch {
  private pos: number[] = [];
  private nor: number[] = [];
  private uv: number[] = [];
  private col: number[] = [];
  private idx: number[] = [];

  get empty(): boolean {
    return this.idx.length === 0;
  }

  add(geo: THREE.BufferGeometry, m: THREE.Matrix4, c: THREE.Color, uvScale?: [number, number]): void {
    const p = geo.attributes.position as THREE.BufferAttribute;
    const n = geo.attributes.normal as THREE.BufferAttribute | undefined;
    const u = geo.attributes.uv as THREE.BufferAttribute | undefined;
    const base = this.pos.length / 3;
    tmpNM.getNormalMatrix(m);
    for (let i = 0; i < p.count; i++) {
      tmpV.fromBufferAttribute(p, i).applyMatrix4(m);
      this.pos.push(tmpV.x, tmpV.y, tmpV.z);
      if (n) tmpN.fromBufferAttribute(n, i).applyMatrix3(tmpNM).normalize();
      else tmpN.set(0, 1, 0);
      this.nor.push(tmpN.x, tmpN.y, tmpN.z);
      if (u) this.uv.push(u.getX(i) * (uvScale?.[0] ?? 1), u.getY(i) * (uvScale?.[1] ?? 1));
      else this.uv.push(0, 0);
      this.col.push(c.r, c.g, c.b);
    }
    if (geo.index) for (let i = 0; i < geo.index.count; i++) this.idx.push(base + geo.index.getX(i));
    else for (let i = 0; i < p.count; i++) this.idx.push(base + i);
  }

  /** An axis-aligned (or yawed) box by centre and size. */
  box(cx: number, cy: number, cz: number, w: number, h: number, d: number, c: THREE.Color, yaw = 0, uvScale?: [number, number]): void {
    M.compose(tmpPos.set(cx, cy, cz), tmpQ.setFromAxisAngle(UP, yaw), tmpScl.set(w, h, d));
    this.add(UNIT_BOX, M, c, uvScale);
  }

  /** Same as box() but from min corner (x, z) and floor height y0. */
  slab(x0: number, z0: number, w: number, d: number, y0: number, h: number, c: THREE.Color, uvScale?: [number, number]): void {
    this.box(x0 + w / 2, y0 + h / 2, z0 + d / 2, w, h, d, c, 0, uvScale);
  }

  /** A vertical cylinder standing on y0. */
  cyl(cx: number, y0: number, cz: number, r: number, h: number, c: THREE.Color, rTop = r): void {
    const g = rTop === r ? UNIT_CYL : cylGeo(rTop / r);
    M.compose(tmpPos.set(cx, y0 + h / 2, cz), tmpQ.identity(), tmpScl.set(r * 2, h, r * 2));
    this.add(g, M, c);
  }

  build(): THREE.BufferGeometry | null {
    if (this.empty) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

export const UP = new THREE.Vector3(0, 1, 0);
const M = new THREE.Matrix4();
const tmpPos = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpScl = new THREE.Vector3();
export const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const UNIT_CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 14);
const cylCache = new Map<number, THREE.CylinderGeometry>();
function cylGeo(topRatio: number) {
  const k = Math.round(topRatio * 100);
  let g = cylCache.get(k);
  if (!g) {
    g = new THREE.CylinderGeometry(0.5 * (k / 100), 0.5, 1, 14);
    cylCache.set(k, g);
  }
  return g;
}

/**
 * A flat board with its texture on the front and back. The four thin edges take one
 * plain spot of the texture; a normal box squeezes the whole picture onto them.
 */
export function boardGeometry(w: number, h: number, d: number): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.attributes.uv;
  // Faces go +x, -x, +y, -y, +z, -z with four corners each.
  for (let i = 0; i < 16; i++) uv.setXY(i, 0.5, 0.04);
  return g;
}

/** Turn a batch into a mesh with the given material (null if empty). */
export function batchMesh(b: Batch, mat: THREE.Material, opts: { cast?: boolean; receive?: boolean } = {}): THREE.Mesh | null {
  const g = b.build();
  if (!g) return null;
  const m = new THREE.Mesh(g, mat);
  m.castShadow = !!opts.cast;
  m.receiveShadow = opts.receive ?? true;
  return m;
}

/* ---------------- Textures ---------------- */

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

function tex(c: HTMLCanvasElement, repeat = false): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

const PACK_COLORS = [
  "#d62828", "#f77f00", "#fcbf49", "#2a9d8f", "#264653", "#e76f51", "#457b9d", "#1d3557", "#8ecae6", "#6a994e",
  "#386641", "#bc4749", "#ffb703", "#fb8500", "#023047", "#7209b7", "#f72585", "#4cc9f0", "#e9c46a", "#ffffff",
  "#f1faee", "#a8dadc", "#3a0ca3", "#9d0208", "#606c38", "#dda15e", "#bc6c25", "#0081a7", "#00afb9", "#f07167",
];

/** 8 x 8 tiles of made-up packaging: a background, a band, a logo blob and some "text". */
export const ATLAS_TILES = 8;
export function productAtlas(): THREE.CanvasTexture {
  const T = 128;
  const [c, ctx] = canvas(T * ATLAS_TILES, T * ATLAS_TILES);
  for (let i = 0; i < ATLAS_TILES * ATLAS_TILES; i++) {
    const r = rng(i * 7919 + 13);
    const x = (i % ATLAS_TILES) * T;
    const y = Math.floor(i / ATLAS_TILES) * T;
    const pick = () => PACK_COLORS[Math.floor(r() * PACK_COLORS.length)];
    const bg = pick();
    let band = pick();
    if (band === bg) band = "#ffffff";
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, T, T);
    ctx.clip();
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, T, T);
    // A band or a diagonal swoosh.
    ctx.fillStyle = band;
    if (r() < 0.5) ctx.fillRect(x, y + T * (0.18 + r() * 0.4), T, T * (0.12 + r() * 0.18));
    else {
      ctx.beginPath();
      ctx.moveTo(x, y + T * 0.7);
      ctx.quadraticCurveTo(x + T * 0.5, y + T * (0.35 + r() * 0.3), x + T, y + T * 0.5);
      ctx.lineTo(x + T, y + T);
      ctx.lineTo(x, y + T);
      ctx.fill();
    }
    // Logo: a circle or rounded badge with a darker letter-ish mark.
    const lx = x + T * (0.3 + r() * 0.4);
    const ly = y + T * (0.3 + r() * 0.2);
    ctx.fillStyle = r() < 0.5 ? "#ffffff" : pick();
    ctx.beginPath();
    if (r() < 0.5) ctx.arc(lx, ly, T * 0.16, 0, Math.PI * 2);
    else ctx.roundRect(lx - T * 0.24, ly - T * 0.11, T * 0.48, T * 0.22, T * 0.06);
    ctx.fill();
    ctx.fillStyle = "rgba(0,0,0,0.75)";
    ctx.font = `900 ${T * 0.17}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String.fromCharCode(65 + Math.floor(r() * 26)) + String.fromCharCode(97 + Math.floor(r() * 26)), lx, ly + 1);
    // Text lines and a small white info box.
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    for (let k = 0; k < 3; k++) ctx.fillRect(x + T * 0.15, y + T * (0.66 + k * 0.08), T * (0.4 + r() * 0.4), T * 0.035);
    if (r() < 0.6) {
      ctx.fillStyle = "rgba(255,255,255,0.9)";
      ctx.fillRect(x + T * 0.68, y + T * 0.78, T * 0.22, T * 0.14);
    }
    // A thin darker edge, so neighbours read as separate items.
    ctx.strokeStyle = "rgba(0,0,0,0.25)";
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 1.5, y + 1.5, T - 3, T - 3);
    ctx.restore();
  }
  const t = tex(c);
  t.anisotropy = 4;
  return t;
}

/** Pegboard: a light panel with a grid of holes. Repeats every unit. */
export function pegboardTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(64, 64);
  ctx.fillStyle = "#f4f4f2";
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = "#9a9a98";
  for (let y = 8; y < 64; y += 16) for (let x = 8; x < 64; x += 16) {
    ctx.beginPath();
    ctx.arc(x, y, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
  return tex(c, true);
}

/** Shelf-edge price channel: white tags with a price and barcode, every half unit. */
export function priceStripTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 32);
  ctx.fillStyle = "#e9e9ea";
  ctx.fillRect(0, 0, 128, 32);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(6, 3, 52, 26);
  ctx.fillStyle = "#fff2a8";
  ctx.fillRect(70, 3, 52, 26);
  ctx.fillStyle = "#222";
  ctx.font = "800 13px system-ui, sans-serif";
  ctx.fillText("$3.49", 9, 17);
  ctx.fillText("$7.99", 73, 17);
  for (let i = 0; i < 18; i++) {
    ctx.fillRect(10 + i * 2.4, 21, i % 3 === 0 ? 1.6 : 0.8, 6);
    ctx.fillRect(74 + i * 2.4, 21, i % 2 === 0 ? 1.6 : 0.8, 6);
  }
  return tex(c, true);
}

/** Conveyor belt: dark rubber with faint ribs. Repeats; scroll offset to animate. */
export function beltTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(32, 64);
  ctx.fillStyle = "#1b1b1d";
  ctx.fillRect(0, 0, 32, 64);
  ctx.fillStyle = "#2c2c30";
  for (let y = 0; y < 64; y += 8) ctx.fillRect(0, y, 32, 2);
  return tex(c, true);
}

export interface FloorZone {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: "wood" | "mat" | "tint" | "dark";
  hue?: number;
}

/**
 * The whole floor in one canvas: polished vinyl tiles with speckle and tile-to-tile
 * variation, plus wood in apparel and the café, mats at the doors and a faint
 * department tint so the plan's colours still read.
 */
export function floorTexture(w: number, h: number, zones: FloorZone[], dark: boolean, maxSize: number): THREE.CanvasTexture {
  const px = Math.max(8, Math.min(24, Math.floor(maxSize / Math.max(w, h))));
  const [c, ctx] = canvas(w * px, h * px);
  const r = rng(99);
  const base = dark ? [176, 174, 170] : [214, 212, 206];
  ctx.fillStyle = `rgb(${base.join(",")})`;
  ctx.fillRect(0, 0, c.width, c.height);
  // 0.6-unit vinyl tiles, each a touch lighter or darker.
  const tile = 1.2 * px;
  for (let ty = 0; ty < c.height; ty += tile) {
    for (let tx = 0; tx < c.width; tx += tile) {
      const d = (r() - 0.5) * 10;
      ctx.fillStyle = `rgb(${base[0] + d},${base[1] + d},${base[2] + d - 1})`;
      ctx.fillRect(tx, ty, tile, tile);
    }
  }
  // Speckle.
  for (let i = 0; i < (c.width * c.height) / 18; i++) {
    const v = r() < 0.5 ? 255 : 90;
    ctx.fillStyle = `rgba(${v},${v},${v},${0.08 + r() * 0.1})`;
    ctx.fillRect(r() * c.width, r() * c.height, 1.2, 1.2);
  }
  // Grout lines.
  ctx.strokeStyle = "rgba(0,0,0,0.07)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= c.width; x += tile) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, c.height);
  }
  for (let y = 0; y <= c.height; y += tile) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(c.width, y + 0.5);
  }
  ctx.stroke();
  for (const z of zones) {
    const x0 = z.x * px;
    const y0 = z.y * px;
    const zw = z.w * px;
    const zh = z.h * px;
    if (z.kind === "tint") {
      ctx.fillStyle = `hsla(${z.hue ?? 0}, 60%, 50%, ${dark ? 0.07 : 0.06})`;
      ctx.fillRect(x0, y0, zw, zh);
    } else if (z.kind === "wood") {
      // Planks along x with staggered joints.
      const plank = 0.4 * px;
      for (let y = y0, row = 0; y < y0 + zh; y += plank, row++) {
        let x = x0 - ((row * 37) % 5) * px * 0.6;
        while (x < x0 + zw) {
          const len = (2.4 + r() * 2) * px;
          const l = 52 + r() * 10;
          ctx.fillStyle = `hsl(30, 35%, ${dark ? l - 14 : l}%)`;
          const a = Math.max(x, x0);
          const b = Math.min(x + len, x0 + zw);
          if (b > a) ctx.fillRect(a, y, b - a, Math.min(plank, y0 + zh - y));
          ctx.fillStyle = "rgba(60,30,10,0.25)";
          if (x + len < x0 + zw) ctx.fillRect(x + len - 0.5, y, 1, plank);
          x += len;
        }
        ctx.fillStyle = "rgba(60,30,10,0.18)";
        ctx.fillRect(x0, y, zw, 1);
      }
    } else if (z.kind === "mat") {
      ctx.fillStyle = "#3a3c40";
      ctx.fillRect(x0, y0, zw, zh);
      ctx.strokeStyle = "rgba(255,255,255,0.08)";
      for (let x = x0 + 3; x < x0 + zw; x += 4) {
        ctx.beginPath();
        ctx.moveTo(x, y0 + 3);
        ctx.lineTo(x, y0 + zh - 3);
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = "rgba(60,62,68,0.35)";
      ctx.fillRect(x0, y0, zw, zh);
    }
  }
  return tex(c);
}

/** A sign face: coloured panel, big text and an optional second line. */
export function signTexture(text: string, opts: { bg: string; fg: string; sub?: string; h?: number; bold?: number }): { tex: THREE.CanvasTexture; aspect: number } {
  const H = opts.h ?? 128;
  const font = `${opts.bold ?? 800} ${H * (opts.sub ? 0.46 : 0.58)}px -apple-system, system-ui, sans-serif`;
  const subFont = `600 ${H * 0.22}px -apple-system, system-ui, sans-serif`;
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = font;
  let w = probe.measureText(text).width;
  if (opts.sub) {
    probe.font = subFont;
    w = Math.max(w, probe.measureText(opts.sub).width);
  }
  const W = Math.ceil(w + H * 0.8);
  const [c, ctx] = canvas(W, H);
  ctx.fillStyle = opts.bg;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(255,255,255,0.12)";
  ctx.fillRect(0, 0, W, H * 0.06);
  ctx.fillStyle = opts.fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = font;
  ctx.fillText(text, W / 2, opts.sub ? H * 0.38 : H * 0.53);
  if (opts.sub) {
    ctx.font = subFont;
    ctx.globalAlpha = 0.85;
    ctx.fillText(opts.sub, W / 2, H * 0.77);
  }
  return { tex: tex(c), aspect: W / H };
}

/** A café menu board: title and a few lines with prices. */
export function menuTexture(): THREE.CanvasTexture {
  const [c, ctx] = canvas(512, 256);
  ctx.fillStyle = "#1f2321";
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = "#c8a165";
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, 496, 240);
  ctx.fillStyle = "#f3e6cf";
  ctx.font = "800 44px Georgia, serif";
  ctx.textAlign = "center";
  ctx.fillText("CAFÉ", 256, 60);
  ctx.font = "500 22px system-ui, sans-serif";
  ctx.textAlign = "left";
  const items = [["Latte", "4.25"], ["Cold brew", "3.95"], ["Pretzel", "2.99"], ["Pizza slice", "3.49"], ["Smoothie", "4.99"]];
  items.forEach(([n, p], i) => {
    const col = i < 3 ? 40 : 280;
    const y = 110 + (i % 3) * 40;
    ctx.fillText(n, col, y);
    ctx.fillText(p, col + 150, y);
  });
  return tex(c);
}

/** A screen: dark glass with a lit UI. */
/** The kiosk's start screen: a title, a search box and a small map with a route. */
export function kioskTexture(accent: string): THREE.CanvasTexture {
  const [c, ctx] = canvas(192, 256);
  ctx.fillStyle = "#f5f5f7";
  ctx.fillRect(0, 0, 192, 256);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 192, 64);
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 26px -apple-system, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("Find an item", 96, 33);
  ctx.fillRect(14, 78, 164, 30);
  ctx.strokeStyle = "#b9bcc4";
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 78, 164, 30);
  ctx.fillStyle = "#d5d8de";
  for (let i = 0; i < 5; i++) ctx.fillRect(24 + i * 32, 130, 16, 66);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(96, 236);
  ctx.lineTo(96, 212);
  ctx.lineTo(144, 212);
  ctx.lineTo(144, 160);
  ctx.stroke();
  ctx.fillStyle = "#ff3b30";
  ctx.beginPath();
  ctx.arc(144, 154, 8, 0, Math.PI * 2);
  ctx.fill();
  return tex(c);
}

export function screenTexture(kind: "pos" | "self" | "case"): THREE.CanvasTexture {
  const [c, ctx] = canvas(128, 96);
  ctx.fillStyle = kind === "case" ? "#0d2238" : "#0b1520";
  ctx.fillRect(0, 0, 128, 96);
  ctx.fillStyle = kind === "self" ? "#2f80ed" : "#1fae6b";
  ctx.fillRect(0, 0, 128, 16);
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  for (let i = 0; i < 4; i++) ctx.fillRect(10, 26 + i * 14, 60 + ((i * 23) % 40), 6);
  ctx.fillStyle = kind === "self" ? "#27ae60" : "#f2c94c";
  ctx.fillRect(80, 70, 38, 18);
  return tex(c);
}

/* ---------------- Shared shapes ---------------- */

/** A bottle, base at 0, height 1, radius 0.5: body, shoulder, neck, cap. */
export function bottleGeometry(): THREE.BufferGeometry {
  const pts = [
    [0, 0], [0.5, 0.02], [0.5, 0.62], [0.36, 0.76], [0.19, 0.86], [0.2, 1], [0, 1],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  return new THREE.LatheGeometry(pts, 8);
}

/** A can (or a carton-ish tub): cylinder, base at 0. */
export function canGeometry(): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(0.5, 0.5, 1, 10).translate(0, 0.5, 0);
}

/** A box, base at 0. */
export function boxGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
}

/** A T-shirt / top silhouette hanging from y=0 down, width 1 along x, thin in z. */
export function garmentGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.12, 0);
  s.lineTo(-0.36, -0.04);
  s.lineTo(-0.5, -0.3);
  s.lineTo(-0.38, -0.36);
  s.lineTo(-0.3, -0.22);
  s.lineTo(-0.3, -1);
  s.lineTo(0.3, -1);
  s.lineTo(0.3, -0.22);
  s.lineTo(0.38, -0.36);
  s.lineTo(0.5, -0.3);
  s.lineTo(0.36, -0.04);
  s.lineTo(0.12, 0);
  s.quadraticCurveTo(0, -0.08, -0.12, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.06, bevelEnabled: false, curveSegments: 3 });
  g.translate(0, 0, -0.03);
  return g;
}

/**
 * Patch a standard material so each instance picks its own tile of the label
 * atlas from an instanced `tileOff` attribute.
 */
export function atlasMaterial(map: THREE.Texture, opts: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.55, ...opts });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 tileOff;")
      .replace("#include <uv_vertex>", `#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = vMapUv * ${(1 / ATLAS_TILES).toFixed(5)} + tileOff;\n#endif`);
  };
  m.customProgramCacheKey = () => "atlas";
  return m;
}

/** Offset of atlas tile `n` (0..63) in UV space (canvas row 0 is the top). */
export function tileOffset(n: number): [number, number] {
  const t = ATLAS_TILES;
  const col = n % t;
  const row = Math.floor(n / t) % t;
  return [col / t, 1 - (row + 1) / t];
}
