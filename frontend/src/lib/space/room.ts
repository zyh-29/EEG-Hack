import * as THREE from "three";
import { buildModel, disposeTree, fade, outgrown, type Model } from "./models";
import type { SpaceLayout } from "@/types";

const WALL_HEIGHT = 1.7; // m; walls fade out upward so they never hide the room
const CELL = 0.5; // m
const FLOOR = 0x2b2d36;

interface WallMark {
  root: THREE.Group;
  face: THREE.MeshBasicMaterial;
  edge: THREE.MeshBasicMaterial;
  center: THREE.Vector3;
  length: number;
  yaw: number;
  opacity: number;
  leaving: boolean;
}

interface TableMark {
  root: THREE.Group;
  model: Model;
  position: THREE.Vector3;
  size: THREE.Vector3;
  yaw: number;
  opacity: number;
  leaving: boolean;
}

const turnTo = (from: number, to: number, period = Math.PI * 2) =>
  THREE.MathUtils.euclideanModulo(to - from + period / 2, period) - period / 2;

/** Flat floor, straight walls and plain tables. Everything eases to its new
 * place when the scan improves, so the room never jumps. */
export class Room {
  readonly group = new THREE.Group();
  /** Walls and tables; hidden while the raw scan is shown. */
  readonly solid = new THREE.Group();
  private floor: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>;
  private grid: THREE.GridHelper;
  private walls = new Map<number, WallMark>();
  private tables = new Map<number, TableMark>();
  private layout: SpaceLayout | null = null;
  private settled = false;

  constructor() {
    this.floor = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: FLOOR, roughness: 0.9 }),
    );
    this.floor.position.y = -0.008; // things stand at 0: close enough that none seems to hover
    this.floor.receiveShadow = true;
    this.floor.visible = false;
    this.grid = new THREE.GridHelper(60, 60 / CELL, 0x30323f, 0x2a2c38);
    this.grid.position.y = -0.003;
    this.group.add(this.floor, this.grid, this.solid);
  }

  /** Tabletops from the scan that no detected table accounts for (and stands under items). */
  get scannedTables(): SpaceLayout["tables"] {
    return this.layout?.tables ?? [];
  }

  /** Center and half diagonal of the floor. */
  get extent(): { center: THREE.Vector3; radius: number } | null {
    if (!this.layout) return null;
    const [x, z] = this.layout.floor_center;
    return { center: new THREE.Vector3(x, 0.4, z), radius: Math.hypot(...this.layout.floor_size) / 2 };
  }

  update(layout: SpaceLayout | null): void {
    this.layout = layout;
    if (!layout) this.settled = false;
    // A hint of the real floor: enough to recognize the room, calm enough for things to stand out.
    this.floor.material.color.set(FLOOR);
    if (layout?.floor_color) this.floor.material.color.lerp(new THREE.Color(layout.floor_color), 0.3);
    for (const w of this.walls.values()) w.leaving = true;
    for (const t of this.tables.values()) t.leaving = true;
    for (const w of layout?.walls ?? []) {
      const a = new THREE.Vector3(w.start[0], 0, w.start[1]);
      const b = new THREE.Vector3(w.end[0], 0, w.end[1]);
      const mark = this.walls.get(w.id) ?? this.addWall(w.id);
      mark.center = a.clone().add(b).multiplyScalar(0.5);
      mark.length = a.distanceTo(b);
      mark.yaw = Math.atan2(-(b.z - a.z), b.x - a.x);
      mark.leaving = false;
    }
    for (const t of layout?.tables ?? []) {
      let mark = this.tables.get(t.id);
      if (!mark || outgrown(mark.model, t.size)) {
        const before = mark;
        if (before) this.drop(this.tables, t.id, before.root);
        mark = this.addTable(t.id, t.size, before?.opacity ?? 0, t.inferred);
        if (before) mark.root.position.copy(before.root.position);
        if (before) mark.root.rotation.copy(before.root.rotation);
      }
      mark.model.setColor(t.color);
      mark.position.set(...t.position);
      mark.size.set(...t.size);
      mark.yaw = t.yaw;
      mark.leaving = false;
    }
  }

  animate(ease: (rate: number) => number, eye: THREE.Vector3): void {
    const l = this.layout;
    this.floor.visible = !!l;
    if (l) {
      const rate = this.settled ? ease(4) : 1;
      this.floor.position.lerp(new THREE.Vector3(l.floor_center[0], this.floor.position.y, l.floor_center[1]), rate);
      this.floor.scale.lerp(new THREE.Vector3(l.floor_size[0] + 0.1, 1, l.floor_size[1] + 0.1), rate);
      this.floor.rotation.y += turnTo(this.floor.rotation.y, l.yaw, Math.PI) * rate;
      this.grid.rotation.y = this.floor.rotation.y;
      this.settled = true;
    }
    for (const [id, w] of this.walls) {
      const fresh = w.opacity === 0;
      w.root.position.lerp(w.center, fresh ? 1 : ease(4));
      w.root.scale.x += (w.length - w.root.scale.x) * (fresh ? 1 : ease(4));
      w.root.rotation.y += turnTo(w.root.rotation.y, w.yaw, Math.PI) * (fresh ? 1 : ease(4));
      // A wall between the viewer and the room gets out of the way.
      const normal = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), w.root.rotation.y);
      const side = (p: THREE.Vector3) => p.clone().sub(w.root.position).dot(normal);
      const near = side(eye) * side(this.floor.position) < 0;
      w.opacity = Math.max(0.001, w.opacity + ((w.leaving ? 0 : near ? 0.12 : 1) - w.opacity) * ease(4));
      w.face.opacity = w.opacity;
      w.edge.opacity = w.opacity * 0.9;
      if (w.leaving && w.opacity < 0.02) this.drop(this.walls, id, w.root);
    }
    for (const [id, t] of this.tables) {
      const rate = t.opacity === 0 ? 1 : ease(4);
      t.root.position.lerp(t.position, rate);
      t.root.scale.lerp(t.size.clone().divide(t.model.size), rate);
      t.root.rotation.y += turnTo(t.root.rotation.y, t.yaw, Math.PI) * rate;
      t.opacity = Math.max(0.001, t.opacity + ((t.leaving ? 0 : 1) - t.opacity) * ease(4));
      fade(t.model.materials, t.opacity);
      if (t.leaving && t.opacity < 0.02) this.drop(this.tables, id, t.root);
    }
  }

  private drop(from: Map<number, unknown>, id: number, root: THREE.Object3D): void {
    this.solid.remove(root);
    disposeTree(root);
    from.delete(id);
  }

  private addWall(id: number): WallMark {
    const geometry = new THREE.PlaneGeometry(1, WALL_HEIGHT).translate(0, WALL_HEIGHT / 2, 0);
    const color = new THREE.Color(0x8f95ad);
    const rgba: number[] = [];
    const y = geometry.attributes.position;
    for (let i = 0; i < y.count; i++) rgba.push(color.r, color.g, color.b, y.getY(i) > 0.1 ? 0 : 0.55);
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(rgba, 4));
    const common = { transparent: true, opacity: 0, depthWrite: false, toneMapped: false };
    const face = new THREE.MeshBasicMaterial({ ...common, vertexColors: true, side: THREE.DoubleSide });
    const edge = new THREE.MeshBasicMaterial({ ...common, color: 0xaab0cc });
    const root = new THREE.Group();
    root.add(
      new THREE.Mesh(geometry, face),
      new THREE.Mesh(new THREE.BoxGeometry(1, 0.025, 0.04).translate(0, 0.0125, 0), edge),
    );
    const mark = { root, face, edge, center: new THREE.Vector3(), length: 1, yaw: 0, opacity: 0, leaving: false };
    this.solid.add(root);
    this.walls.set(id, mark);
    return mark;
  }

  /** `inferred`: no table was seen, but something has to hold up what stands there. */
  private addTable(id: number, size: [number, number, number], opacity: number, inferred = false): TableMark {
    const model = buildModel(inferred ? "stand" : "table", "furniture", size);
    const root = model.group;
    const mark = {
      root,
      model,
      position: new THREE.Vector3(),
      size: new THREE.Vector3(...size),
      yaw: 0,
      opacity,
      leaving: false,
    };
    this.solid.add(root);
    this.tables.set(id, mark);
    return mark;
  }
}
