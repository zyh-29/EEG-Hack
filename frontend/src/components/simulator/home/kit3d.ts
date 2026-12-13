/**
 * Small modelling kit for the procedural house: cached materials, primitive
 * helpers (in feet, bottom-anchored), and a baker that merges a built tree
 * into one mesh per material so the static house costs few draw calls.
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export interface MatOpts {
  rough?: number;
  metal?: number;
  emissive?: number;
  map?: THREE.Texture;
  transparent?: number;
  /** Blocks labels behind it (walls, floors, roof). */
  occluder?: boolean;
  side?: THREE.Side;
}

export class Kit {
  readonly mats = new Map<string, THREE.MeshStandardMaterial>();
  readonly textures: THREE.Texture[] = [];
  private geos = new Map<string, THREE.BufferGeometry>();

  mat(hex: number, o: MatOpts = {}): THREE.MeshStandardMaterial {
    const key = `${hex}|${o.rough ?? 0.8}|${o.metal ?? 0}|${o.emissive ?? 0}|${o.map?.uuid ?? ""}|${o.transparent ?? 1}|${o.occluder ? 1 : 0}|${o.side ?? 0}`;
    let m = this.mats.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color: hex, roughness: o.rough ?? 0.8, metalness: o.metal ?? 0, map: o.map ?? null, side: o.side ?? THREE.FrontSide });
      if (o.emissive) {
        m.emissive.set(hex);
        m.emissiveIntensity = o.emissive;
      }
      if (o.transparent !== undefined && o.transparent < 1) {
        m.transparent = true;
        m.opacity = o.transparent;
        m.depthWrite = false;
      }
      if (o.map) m.userData.uvFt = o.map.userData.ft ?? 4;
      if (o.occluder) m.userData.occluder = true;
      this.mats.set(key, m);
    }
    return m;
  }

  tex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  geo(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
    let g = this.geos.get(key);
    if (!g) {
      g = make();
      this.geos.set(key, g);
    }
    return g;
  }

  private add(parent: THREE.Object3D, geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  /** Box with its bottom at y, centred on x/z. */
  box(parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) {
    const g = this.geo(`b${f(w)},${f(h)},${f(d)}`, () => new THREE.BoxGeometry(w, h, d));
    return this.add(parent, g, m, x, y + h / 2, z);
  }

  /** Rounded box with its bottom at y. */
  rbox(parent: THREE.Object3D, w: number, h: number, d: number, r: number, x: number, y: number, z: number, m: THREE.Material) {
    const rr = Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001);
    const g = this.geo(`r${f(w)},${f(h)},${f(d)},${f(rr)}`, () => new RoundedBoxGeometry(w, h, d, 2, Math.max(0.001, rr)));
    return this.add(parent, g, m, x, y + h / 2, z);
  }

  /** Cylinder with its bottom at y. */
  cyl(parent: THREE.Object3D, rt: number, rb: number, h: number, x: number, y: number, z: number, m: THREE.Material, seg = 16) {
    const g = this.geo(`c${f(rt)},${f(rb)},${f(h)},${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg));
    return this.add(parent, g, m, x, y + h / 2, z);
  }

  /** Sphere centred at (x, y, z). */
  sphere(parent: THREE.Object3D, r: number, x: number, y: number, z: number, m: THREE.Material, seg = 14) {
    const g = this.geo(`s${f(r)},${seg}`, () => new THREE.SphereGeometry(r, seg, Math.max(6, Math.round(seg * 0.7))));
    return this.add(parent, g, m, x, y, z);
  }

  /** Capsule hanging down from (x, y, z): a limb of length len. */
  limb(parent: THREE.Object3D, r: number, len: number, m: THREE.Material, x = 0, y = 0, z = 0) {
    const g = this.geo(`l${f(r)},${f(len)}`, () => new THREE.CapsuleGeometry(r, Math.max(0.01, len - r * 2), 4, 10));
    return this.add(parent, g, m, x, y - len / 2, z);
  }

  /** Free every cached geometry (after baking, or on dispose). */
  disposeGeometries() {
    for (const g of this.geos.values()) g.dispose();
    this.geos.clear();
  }

  dispose() {
    this.disposeGeometries();
    for (const m of this.mats.values()) m.dispose();
    for (const t of this.textures) t.dispose();
  }
}

const f = (v: number) => v.toFixed(3);

/** Merge every mesh under `src` into one mesh per material (and shadow flag). */
export function bake(src: THREE.Object3D): THREE.Group {
  src.updateMatrixWorld(true);
  const inv = src.matrixWorld.clone().invert();
  const buckets = new Map<string, { mat: THREE.Material; cast: boolean; geos: THREE.BufferGeometry[] }>();
  const mtx = new THREE.Matrix4();
  src.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as THREE.Material;
    const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal" && k !== "uv") g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    g.morphAttributes = {};
    g.clearGroups();
    mtx.multiplyMatrices(inv, mesh.matrixWorld);
    g.applyMatrix4(mtx);
    const key = `${mat.uuid}|${mesh.castShadow ? 1 : 0}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { mat, cast: mesh.castShadow, geos: [] }));
    b.geos.push(g);
  });
  const out = new THREE.Group();
  for (const b of buckets.values()) {
    const geo = mergeGeometries(b.geos, false);
    b.geos.forEach((g) => g.dispose());
    if (!geo) continue;
    const ft = b.mat.userData.uvFt as number | undefined;
    if (ft) worldUV(geo, ft);
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, b.mat);
    mesh.castShadow = b.cast;
    mesh.receiveShadow = true;
    if (b.mat.userData.occluder) mesh.userData.occluder = true;
    out.add(mesh);
  }
  return out;
}

/** Box-project UVs from positions, so textures keep their real-world size. */
function worldUV(geo: THREE.BufferGeometry, ft: number) {
  const p = geo.attributes.position;
  const n = geo.attributes.normal;
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const nx = Math.abs(n.getX(i));
    const ny = Math.abs(n.getY(i));
    const nz = Math.abs(n.getZ(i));
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    if (ny >= nx && ny >= nz) uv.setXY(i, x / ft, -z / ft);
    else if (nx >= nz) uv.setXY(i, z / ft, y / ft);
    else uv.setXY(i, x / ft, y / ft);
  }
  uv.needsUpdate = true;
}
