/**
 * Small helpers for building procedural models: a "kit" collects primitive
 * parts and merges them into one mesh per material, so a detailed model costs
 * a handful of draw calls instead of hundreds.
 */

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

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

/** Dispose every geometry, material and texture under root. */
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

export type Mat = THREE.MeshStandardMaterial;
export const std = (color: THREE.ColorRepresentation, extra: THREE.MeshStandardMaterialParameters = {}): Mat =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0, ...extra });

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

/** Normalise a geometry for merging: non-indexed, position/normal/uv only. */
function clean(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.index ? g.toNonIndexed() : g.clone();
  for (const name of Object.keys(out.attributes)) if (name !== "position" && name !== "normal" && name !== "uv") out.deleteAttribute(name);
  if (!out.attributes.uv) {
    const n = out.attributes.position.count;
    out.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(n * 2), 2));
  }
  if (!out.attributes.normal) out.computeVertexNormals();
  out.groups = [];
  return out;
}

export class Kit {
  private parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  /** Add a geometry (consumed) with a transform. Rotations are XYZ Euler radians. */
  add(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): this {
    _m.compose(_v.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy, sz));
    return this.addMatrix(geo, mat, _m);
  }

  addMatrix(geo: THREE.BufferGeometry, mat: THREE.Material, m: THREE.Matrix4): this {
    const g = clean(geo);
    geo.dispose();
    g.applyMatrix4(m);
    let list = this.parts.get(mat);
    if (!list) this.parts.set(mat, (list = []));
    list.push(g);
    return this;
  }

  box(w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): this {
    return this.add(new THREE.BoxGeometry(w, h, d), mat, x, y, z, rx, ry, rz);
  }

  /** Cylinder along Y. */
  cyl(r0: number, r1: number, h: number, seg: number, mat: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): this {
    return this.add(new THREE.CylinderGeometry(r0, r1, h, seg), mat, x, y, z, rx, ry, rz);
  }

  sphere(r: number, mat: THREE.Material, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, seg = 12): this {
    return this.add(new THREE.SphereGeometry(r, seg, Math.max(6, seg >> 1)), mat, x, y, z, 0, 0, 0, sx, sy, sz);
  }

  /** A tapered rod from a to b. */
  rod(a: THREE.Vector3Like, b: THREE.Vector3Like, r0: number, r1: number, mat: THREE.Material, seg = 8): this {
    const dir = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
    const len = dir.length();
    if (len < 1e-5) return this;
    _q.setFromUnitVectors(_up, dir.normalize());
    _m.compose(_v.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), _q, _s.set(1, 1, 1));
    return this.addMatrix(new THREE.CylinderGeometry(r1, r0, len, seg), mat, _m);
  }

  /** A square bar from a to b (cheaper than a rod, for steel members). */
  bar(a: THREE.Vector3Like, b: THREE.Vector3Like, w: number, d: number, mat: THREE.Material): this {
    const dir = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
    const len = dir.length();
    if (len < 1e-5) return this;
    _q.setFromUnitVectors(_up, dir.normalize());
    _m.compose(_v.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), _q, _s.set(1, 1, 1));
    return this.addMatrix(new THREE.BoxGeometry(w, len, d), mat, _m);
  }

  get empty() {
    return this.parts.size === 0;
  }

  /** One merged geometry for everything added (ignores materials). */
  geometry(): THREE.BufferGeometry {
    const all = [...this.parts.values()].flat();
    const g = mergeGeometries(all, false)!;
    all.forEach((x) => x.dispose());
    this.parts.clear();
    return g;
  }

  /** Merge into one mesh per material. */
  build(cast = true, receive = false): THREE.Group {
    const g = new THREE.Group();
    for (const [mat, list] of this.parts) {
      const geo = list.length === 1 ? list[0] : mergeGeometries(list, false)!;
      if (list.length > 1) list.forEach((x) => x.dispose());
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = cast;
      mesh.receiveShadow = receive;
      g.add(mesh);
    }
    this.parts.clear();
    return g;
  }
}

/** Instanced mesh of one geometry, filled from a list of transforms. */
export function instanced(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  list: { m: THREE.Matrix4; c?: THREE.ColorRepresentation }[],
  cast = true,
  receive = true,
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length));
  const col = new THREE.Color();
  list.forEach((it, i) => {
    mesh.setMatrixAt(i, it.m);
    if (it.c != null) mesh.setColorAt(i, col.set(it.c));
  });
  mesh.count = list.length;
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  mesh.computeBoundingSphere();
  return mesh;
}

/** A transform matrix from position, Y rotation and scale. */
export function mat4(x: number, y: number, z: number, ry = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(_up, ry), new THREE.Vector3(sx, sy, sz));
}

/** A transform that stretches a unit Y-bar from a to b with the given cross-section. */
export function barMatrix(a: THREE.Vector3Like, b: THREE.Vector3Like, w: number, d: number): THREE.Matrix4 {
  const dir = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
  const len = dir.length();
  const q = new THREE.Quaternion().setFromUnitVectors(_up, dir.normalize());
  return new THREE.Matrix4().compose(new THREE.Vector3((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2), q, new THREE.Vector3(w, len, d));
}
