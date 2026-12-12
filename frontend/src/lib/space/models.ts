import * as THREE from "three";
import type { SpaceObject } from "@/types";

/**
 * Plain models for everything the space can contain. Each is built inside a
 * unit box (x, z in -0.5..0.5, y in 0..1, front facing +z) and scaled to the
 * object's measured size.
 */

type Part = [geometry: THREE.BufferGeometry, x: number, y: number, z: number, tone?: Tone];
type Tone = "body" | "dark" | "glow";

const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const cyl = (top: number, bottom: number, h: number, sides = 28) => new THREE.CylinderGeometry(top, bottom, h, sides);
const ball = (r: number) => new THREE.SphereGeometry(r, 24, 16);

function legs(h: number, inset = 0.44, t = 0.06): Part[] {
  return [-inset, inset].flatMap((x) => [-inset, inset].map((z): Part => [box(t, h, t), x, h / 2, z, "dark"]));
}

const slab = (screen = false): Part[] => [
  [box(1, 0.8, 1), 0, 0.4, 0],
  [box(0.92, 0.2, 0.94), 0, 0.9, 0, screen ? "glow" : "body"],
];

const MODELS: Record<string, () => Part[]> = {
  laptop: () => {
    const lid = box(1, 0.95, 0.04).rotateX(-0.28);
    const screen = box(0.92, 0.82, 0.02).rotateX(-0.28);
    return [
      [box(1, 0.07, 0.95), 0, 0.035, 0.02],
      [box(0.86, 0.02, 0.42), 0, 0.08, -0.06, "dark"],
      [lid, 0, 0.52, -0.56],
      [screen, 0, 0.53, -0.53, "glow"],
    ];
  },
  monitor: () => [
    [box(1, 0.72, 0.16), 0, 0.64, 0],
    [box(0.95, 0.66, 0.02), 0, 0.64, 0.09, "glow"],
    [box(0.09, 0.3, 0.16), 0, 0.15, -0.05, "dark"],
    [box(0.42, 0.03, 0.9), 0, 0.015, 0, "dark"],
  ],
  keyboard: () => [
    [box(1, 0.6, 1), 0, 0.3, 0],
    ...[-0.3, -0.1, 0.1, 0.3].map((z): Part => [box(0.93, 0.4, 0.15), 0, 0.8, z, "dark"]),
  ],
  "computer mouse": () => [[new THREE.SphereGeometry(0.5, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 2, 1), 0, 0, 0]],
  phone: () => slab(true),
  tablet: () => slab(true),
  "remote control": () => [[box(1, 0.8, 1), 0, 0.4, 0], [box(0.6, 0.2, 0.7), 0, 0.9, -0.05, "dark"]],
  book: () => [
    [box(1, 0.14, 1), 0, 0.07, 0],
    [box(0.94, 0.72, 0.95), 0.01, 0.5, 0, "glow"],
    [box(1, 0.14, 1), 0, 0.93, 0],
    [box(0.05, 1, 1), -0.475, 0.5, 0],
  ],
  mug: () => [
    [cyl(0.36, 0.33, 1), -0.1, 0.5, 0],
    [cyl(0.31, 0.31, 0.02), -0.1, 1, 0, "dark"],
    [new THREE.TorusGeometry(0.24, 0.06, 10, 24), 0.28, 0.52, 0],
  ],
  "water bottle": () => [
    [cyl(0.5, 0.5, 0.68), 0, 0.34, 0],
    [cyl(0.2, 0.5, 0.16), 0, 0.76, 0],
    [cyl(0.22, 0.22, 0.14), 0, 0.92, 0, "dark"],
  ],
  "soda can": () => [
    [cyl(0.5, 0.5, 0.9), 0, 0.48, 0],
    [cyl(0.42, 0.5, 0.06), 0, 0.96, 0, "dark"],
  ],
  chair: () => [
    [box(0.9, 0.07, 0.85), 0, 0.47, 0.04],
    [box(0.86, 0.46, 0.08), 0, 0.77, -0.42],
    ...legs(0.44, 0.38, 0.06),
  ],
  table: () => [[box(1, 0.05, 1), 0, 0.975, 0], ...legs(0.95, 0.46, 0.04)],
  couch: () => [
    [box(1, 0.45, 0.95), 0, 0.25, 0],
    [box(1, 0.55, 0.25), 0, 0.72, -0.37],
    [box(0.1, 0.65, 0.95), -0.45, 0.35, 0],
    [box(0.1, 0.65, 0.95), 0.45, 0.35, 0],
  ],
  bed: () => [
    [box(1, 0.5, 1), 0, 0.25, 0, "dark"],
    [box(0.97, 0.35, 0.97), 0, 0.65, 0],
    [box(0.7, 0.2, 0.18), 0, 0.9, -0.36],
  ],
  cabinet: () => [
    [box(1, 1, 0.96), 0, 0.5, -0.02],
    ...[0.2, 0.5, 0.8].map((y): Part => [box(0.94, 0.27, 0.02), 0, y, 0.48, "dark"]),
  ],
  bookshelf: () => [
    [box(1, 1, 0.1), 0, 0.5, -0.45],
    [box(0.05, 1, 1), -0.475, 0.5, 0],
    [box(0.05, 1, 1), 0.475, 0.5, 0],
    ...[0.02, 0.34, 0.66, 0.98].map((y): Part => [box(1, 0.03, 1), 0, y, 0]),
    ...[0.15, 0.47, 0.79].map((y): Part => [box(0.7, 0.2, 0.7), -0.08, y, -0.05, "dark"]),
  ],
  "potted plant": () => [
    [cyl(0.32, 0.22, 0.35), 0, 0.175, 0, "dark"],
    [ball(0.34), 0, 0.68, 0],
    [ball(0.22), 0.22, 0.56, 0.12],
    [ball(0.2), -0.24, 0.6, -0.08],
  ],
  "trash can": () => [[cyl(0.5, 0.38, 0.95), 0, 0.475, 0], [cyl(0.46, 0.46, 0.04), 0, 0.96, 0, "dark"]],
  lamp: () => [
    [cyl(0.3, 0.3, 0.04), 0, 0.02, 0, "dark"],
    [cyl(0.03, 0.03, 0.65), 0, 0.35, 0, "dark"],
    [cyl(0.28, 0.5, 0.35), 0, 0.8, 0, "glow"],
  ],
  backpack: () => [
    [new THREE.CapsuleGeometry(0.38, 0.28, 8, 20).scale(1.25, 0.96, 0.95), 0, 0.5, -0.06],
    [box(0.6, 0.36, 0.22), 0, 0.28, 0.36, "dark"],
  ],
  handbag: () => [
    [box(1, 0.62, 0.8), 0, 0.31, 0],
    [new THREE.TorusGeometry(0.3, 0.035, 10, 24, Math.PI), 0, 0.64, 0, "dark"],
  ],
  headphones: () => [
    [new THREE.TorusGeometry(0.42, 0.06, 10, 28, Math.PI), 0, 0.5, 0],
    [cyl(0.2, 0.2, 0.14).rotateZ(Math.PI / 2), -0.42, 0.4, 0, "dark"],
    [cyl(0.2, 0.2, 0.14).rotateZ(Math.PI / 2), 0.42, 0.4, 0, "dark"],
  ],
  pen: () => [[cyl(0.5, 0.5, 1, 10).rotateZ(Math.PI / 2), 0, 0.5, 0]],
  "teddy bear": () => [
    [ball(0.36), 0, 0.36, 0],
    [ball(0.25), 0, 0.78, 0.04],
    [ball(0.09), -0.19, 0.95, 0],
    [ball(0.09), 0.19, 0.95, 0],
  ],
  // A neutral figure: no likeness, just where someone is and how tall.
  person: () => [
    [new THREE.SphereGeometry(0.068, 24, 18).scale(2.4, 1, 3.6), 0, 0.928, 0],
    [new THREE.CapsuleGeometry(0.16, 0.2, 10, 24).scale(1.9, 0.92, 1.7), 0, 0.665, 0],
    [new THREE.CapsuleGeometry(0.07, 0.34, 8, 18).scale(1.7, 0.96, 2.4), -0.16, 0.24, 0],
    [new THREE.CapsuleGeometry(0.07, 0.34, 8, 18).scale(1.7, 0.96, 2.4), 0.16, 0.24, 0],
    [new THREE.CapsuleGeometry(0.045, 0.28, 8, 16).scale(1.7, 0.92, 2.4), -0.42, 0.63, 0],
    [new THREE.CapsuleGeometry(0.045, 0.28, 8, 16).scale(1.7, 0.92, 2.4), 0.42, 0.63, 0],
  ],
};
MODELS.notebook = MODELS.book;
MODELS.box = () => [[box(1, 1, 1), 0, 0.5, 0], [box(0.12, 0.01, 1.005), 0, 1, 0, "dark"]];
const fallback = (): Part[] => [[box(1, 1, 1), 0, 0.5, 0]];

const COLORS = {
  person: { body: 0xf1f2f6, dark: 0xc9ccd6, glow: 0xffffff },
  item: { body: 0x8d9aff, dark: 0x4d57a8, glow: 0xc9d0ff },
  furniture: { body: 0x8b8f9b, dark: 0x5c606b, glow: 0xb9bfce },
} satisfies Record<SpaceObject["kind"], Record<Tone, number>>;

/** Built in local meters, so call `setSize` to fit the measured object. */
export function buildModel(name: string, kind: SpaceObject["kind"]): { group: THREE.Group; materials: THREE.MeshStandardMaterial[] } {
  const group = new THREE.Group();
  const colors = COLORS[kind];
  const materials = {} as Record<Tone, THREE.MeshStandardMaterial>;
  for (const tone of ["body", "dark", "glow"] as const) {
    materials[tone] = new THREE.MeshStandardMaterial({
      color: colors[tone],
      roughness: tone === "glow" ? 0.35 : 0.7,
      metalness: 0.05,
      emissive: tone === "glow" ? colors.glow : 0x000000,
      emissiveIntensity: tone === "glow" ? 0.12 : 0,
      transparent: true,
    });
  }
  for (const [geometry, x, y, z, tone = "body"] of (MODELS[name] ?? fallback)()) {
    const mesh = new THREE.Mesh(geometry, materials[tone]);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return { group, materials: Object.values(materials) };
}

export function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose();
    const m = mesh.material;
    for (const x of Array.isArray(m) ? m : m ? [m] : []) x.dispose();
  });
}
