import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { ContactShadows } from "./contact";
import { CoverageRing } from "./coverage";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { buildModel, disposeTree, fade, outgrown, type Model } from "./models";
import { Room } from "./room";
import { ShelfPanels } from "./shelves";
import type { SpaceCamera, SpaceObject, SpaceState } from "@/types";

/** "model": the tidy room. "scan": the raw measured surfaces in real colors. */
export type SurfaceStyle = "model" | "scan";
/** "orbit", "top", or a camera's device_id (look through that camera). */
export type Viewpoint = string;

const BACKGROUND = 0x08080a;
/** One color per camera, also used in the panel. */
export const CAMERA_COLORS = ["#7c8cff", "#4ade80", "#fbbf24", "#f472b6", "#38bdf8"];
const WALKING_SPEED = 0.25; // m/s
const PATH_SECONDS = 1.6;
const TINY = new THREE.Vector3(0.004, 0.004, 0.004);
const posture = (o: SpaceObject) => (o.size[1] < 1.35 ? "sits" : "stands");
// Nobody walks through furniture (the same rule as the backend's layout.walk_around).
const BODY = 0.22; // m from a standing person's middle to anything they walk past
const SEAT_GAP = 0.22; // m from a table's edge to a seated person's middle
const SEATS = new Set(["chair", "couch", "bed"]);
const ON_FURNITURE = new Set(["monitor", "lamp"]); // stand on desks, not on the floor
const CUTAWAY = 1.9; // m; ceilings and upper walls are left out of the scan, like a dollhouse

interface Entity {
  data: SpaceObject;
  builtAs: string;
  root: THREE.Group;
  model: THREE.Group;
  built: Model;
  paint: number; // version of its picture that is shown or loading
  stride: number; // radians; how far through a step a walking person is
  target: THREE.Vector3;
  receivedAt: number;
  opacity: number;
  leaving: boolean;
  label: HTMLButtonElement;
  path?: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
}

interface CameraMark {
  root: THREE.Group;
  data: SpaceCamera;
  shape: string;
  target: THREE.Vector3;
  rotation: THREE.Quaternion;
  label: HTMLDivElement;
}

/**
 * The 3D view itself. Plain three.js, outside React: React hands over each new
 * state, and this eases everything toward it so motion stays smooth even though
 * the backend updates only a few times per second.
 */
export const defaultLayers = {
  cameras: true, directions: true, axes: false, ground: false, supports: false, boxes: false,
};
export type Layers = typeof defaultLayers;

export class SpaceScene {
  private debug = new THREE.Group();
  private layers = defaultLayers;

  setLayers(layers: Layers, state: SpaceState) {
    this.layers = layers;
    disposeTree(this.debug);
    this.debug.clear();
    if (layers.axes) this.debug.add(new THREE.AxesHelper(1));
    if (layers.ground) this.debug.add(new THREE.GridHelper(12, 24));
    const box = (p: number[], size: number[], yaw: number, color: number) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial({ color, wireframe: true }));
      mesh.rotation.y = yaw;
      mesh.position.set(p[0], p[1] + size[1] / 2, p[2]);
      this.debug.add(mesh);
    };
    if (layers.boxes) for (const o of state.objects) box(o.position, o.size, o.yaw, 0xfbbf24);
    if (layers.supports) for (const s of state.supports ?? []) {
      box([s.position[0], s.size[1], s.position[2]], [s.size[0], 0.01, s.size[2]], s.yaw, 0x4ade80);
    }
  }

  onSelect: (id: number | null) => void = () => {};
  /** The user moved the view by hand. */
  onSteer: () => void = () => {};
  /** Gets the picture of a thing. */
  loadPaint: (id: number) => Promise<Blob | null> = async () => null;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(45, 1, 0.02, 200);
  private controls: OrbitControls;
  private labels: HTMLDivElement;
  private composer: EffectComposer | null = null; // soft contact shadows; null where too slow
  private contact: ContactShadows | null = null;
  private slow = 0; // frames in a row that took too long
  private shelves: ShelfPanels;
  private entities = new Map<number, Entity>();
  private cameras = new Map<string, CameraMark>();
  private room = new Room();
  private coverage = new CoverageRing();
  private surface: THREE.Mesh | null = null;
  private surfaceData: { positions: Float32Array; indices: Uint32Array; colors: Uint8Array } | null = null;
  private style: SurfaceStyle = "model";
  private viewpoint: Viewpoint = "orbit";
  private selected: number | null = null;
  private framed = false;
  private scanning = false;
  private steered = false; // the user took over the view; stop re-framing it
  private flight: { position: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private sun = new THREE.DirectionalLight(0xfff6ea, 2.1);
  private lastFrame = performance.now();
  private observer: ResizeObserver;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.domElement.className = "block size-full touch-none";
    host.append(this.renderer.domElement);

    this.labels = document.createElement("div");
    this.labels.className = "pointer-events-none absolute inset-0 overflow-hidden";
    host.append(this.labels);
    this.shelves = new ShelfPanels(this.labels);
    this.scene.add(this.shelves.group);

    this.scene.background = new THREE.Color(BACKGROUND);
    this.scene.fog = new THREE.Fog(BACKGROUND, 8, 22);
    // Soft light from all around, so edges and curves read even in shadow.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.36;
    pmrem.dispose();
    this.scene.add(new THREE.HemisphereLight(0xeaf0ff, 0x1a1b22, 0.6));
    this.sun.position.set(3, 7, 4);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.intensity = 0.55;
    this.sun.shadow.radius = 4;
    Object.assign(this.sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.5, far: 25 });
    this.scene.add(this.sun, this.sun.target);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(60, 64).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x15151b, roughness: 1 }),
    );
    ground.position.y = -0.04;
    ground.receiveShadow = true;
    this.scene.add(ground, this.room.group, this.debug);
    this.room.solid.add(this.coverage.group); // the Model view only

    this.camera.position.set(2.5, 2.4, 3.5);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.45;
    this.controls.minDistance = 0.2;
    this.controls.maxDistance = 25;
    this.controls.addEventListener("start", () => {
      this.flight = null;
      this.steered = true;
      this.onSteer();
    });

    if (window.matchMedia("(min-width: 900px)").matches) this.addContactShadows();
    this.renderer.domElement.addEventListener("click", this.pick);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(host);
    this.resize();
    this.renderer.setAnimationLoop(this.frame);
  }

  dispose(): void {
    this.dropContactShadows();
    this.scene.environment?.dispose();
    this.renderer.setAnimationLoop(null);
    this.observer.disconnect();
    this.controls.dispose();
    disposeTree(this.scene);
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labels.remove();
  }

  // --- data in ---------------------------------------------------------------
  update(state: SpaceState, names: Map<string, string>): void {
    const now = performance.now();
    const seen = new Set<number>();
    for (const o of state.objects) {
      seen.add(o.id);
      let e = this.entities.get(o.id);
      if (!e || e.builtAs !== o.name || (o.kind !== "person" && outgrown(e.built, o.size)) || (o.kind === "person" && posture(e.data) !== posture(o))) {
        const previous = e;
        if (previous) this.removeEntity(previous);
        e = this.addEntity(o, previous);
      }
      if (o.color !== e.data.color || !e.data) e.built.setColor(o.color);
      e.data = o;
      if (o.paint && o.paint !== e.paint) this.paint(e, o);
      e.target.set(...o.position);
      e.receivedAt = now;
      e.leaving = false;
    }
    for (const [id, e] of this.entities) if (!seen.has(id)) e.leaving = true;

    this.shelves.update(state.shelves ?? []);
    this.room.update(state.layout);
    // The unscanned sides only matter to someone walking around with the camera.
    if (!state.cameras.some((c) => c.placed)) this.scanning = false;
    else if (state.cameras.some((c) => c.placed && c.moving)) this.scanning = true;
    this.coverage.update(this.scanning ? (state.coverage ?? null) : null);

    const present = new Set<string>();
    state.cameras.forEach((c, i) => {
      if (!c.placed || !c.position) return;
      present.add(c.device_id);
      this.updateCamera(c, names.get(c.device_id) ?? c.device_id, CAMERA_COLORS[i % CAMERA_COLORS.length]);
    });
    for (const [id, mark] of this.cameras) {
      if (present.has(id)) continue;
      this.scene.remove(mark.root);
      disposeTree(mark.root);
      mark.label.remove();
      this.cameras.delete(id);
    }
    if (this.viewpoint === "orbit" && !this.steered && state.layout) {
      this.goHome(!this.framed); // keep the whole scene in frame while it grows
      this.framed = true;
    }
  }

  /** Binary from /api/space/surface: uint32 n, uint32 m, n*3 float32, m*3 uint32, n*3 uint8. */
  setSurface(buffer: ArrayBuffer): void {
    if (buffer.byteLength < 8) {
      this.surfaceData = null;
      this.framed = false;
      this.steered = false;
    } else {
      const head = new DataView(buffer);
      const n = head.getUint32(0, true);
      const m = head.getUint32(4, true);
      this.surfaceData = {
        positions: new Float32Array(buffer, 8, n * 3),
        indices: new Uint32Array(buffer, 8 + n * 12, m * 3),
        colors: new Uint8Array(buffer, 8 + (n + m) * 12, n * 3),
      };
    }
    this.drawSurface();
  }

  setStyle(style: SurfaceStyle): void {
    if (style === this.style) return;
    this.style = style;
    this.room.solid.visible = style === "model";
    this.drawSurface();
  }

  setSelected(id: number | null): void {
    this.selected = id;
  }

  /** Fly to one object, close enough to see what it is next to. */
  focus(o: SpaceObject): void {
    const target = new THREE.Vector3(...o.position);
    target.y += o.size[1] / 2;
    const away = this.camera.position.clone().sub(target).setY(0);
    if (away.lengthSq() < 0.01) away.set(0.6, 0, 1);
    const distance = THREE.MathUtils.clamp(Math.max(...o.size) * 4, 1.1, 3) * Math.min(1.3, this.stepBack());
    this.steered = true; // don't re-frame the whole room right after
    this.flight = { position: target.clone().addScaledVector(away.normalize(), distance).setY(target.y + distance * 0.7), target };
  }

  setViewpoint(v: Viewpoint): void {
    this.viewpoint = v;
    this.steered = false;
    const through = this.cameras.has(v);
    this.controls.enabled = !through;
    if (through) return;
    this.camera.fov = 45;
    this.camera.updateProjectionMatrix();
    if (v === "top") {
      const { center, radius } = this.extent();
      this.flight = {
        position: center.clone().add(new THREE.Vector3(0, radius * 3, radius * 0.03)),
        target: center.clone().setY(0),
      };
    } else {
      this.goHome(false);
    }
  }

  // --- building ----------------------------------------------------------------
  private addEntity(o: SpaceObject, previous?: Entity): Entity {
    const built = buildModel(o.name, o.kind, o.size, o.color);
    const model = built.group;
    const root = new THREE.Group();
    root.add(model);
    root.position.copy(previous?.root.position ?? new THREE.Vector3(...o.position));
    model.rotation.y = previous?.model.rotation.y ?? o.yaw;
    root.userData.id = o.id;
    const label = document.createElement("button");
    label.type = "button";
    label.tabIndex = -1; // the same objects are listed, focusable, in the panel
    label.className =
      "pointer-events-auto absolute top-0 left-0 rounded-md border px-1.5 py-0.5 text-[11px] leading-tight whitespace-nowrap backdrop-blur-sm will-change-transform";
    label.addEventListener("click", () => this.onSelect(o.id));
    this.labels.append(label);
    const e: Entity = {
      data: o,
      builtAs: o.name,
      root,
      model,
      built,
      paint: 0,
      stride: 0,
      target: new THREE.Vector3(...o.position),
      receivedAt: performance.now(),
      opacity: previous?.opacity ?? 0,
      leaving: false,
      label,
    };
    if (o.kind === "person") {
      e.path = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0, 0.5),
        new THREE.MeshBasicMaterial({ color: 0x7c8cff, transparent: true, opacity: 0, depthWrite: false }),
      );
      e.path.position.y = 0.01;
      root.add(e.path);
    }
    this.scene.add(root);
    this.entities.set(o.id, e);
    return e;
  }

  /** Fetch the picture of a thing and put it on its model. */
  private paint(e: Entity, o: SpaceObject): void {
    const version = (e.paint = o.paint ?? 0);
    const face = o.paint_face ?? "top";
    void this.loadPaint(o.id).then((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      new THREE.TextureLoader().load(
        url,
        (texture) => {
          URL.revokeObjectURL(url);
          if (this.entities.get(o.id) === e && e.paint === version) e.built.setPaint(texture, face);
          else texture.dispose();
        },
        undefined,
        () => URL.revokeObjectURL(url),
      );
    });
  }

  private walk(e: Entity, speed: number, dt: number, ease: (rate: number) => number): void {
    const { limbs } = e.built;
    if (!limbs?.leg.length) return;
    e.stride += dt * (2.5 + speed * 4.2);
    const swing = speed ? Math.min(0.55, 0.25 + speed * 0.25) : 0;
    limbs.leg.forEach((leg, i) => {
      const phase = Math.sin(e.stride + i * Math.PI) * swing;
      leg.rotation.x += (-phase - leg.rotation.x) * ease(10);
      const shin = leg.children[1];
      if (shin) shin.rotation.x += (Math.max(0, Math.sin(e.stride + i * Math.PI - 1.2)) * swing * 1.3 - shin.rotation.x) * ease(10);
      limbs.arm[i].rotation.x += (phase * 0.8 - limbs.arm[i].rotation.x) * ease(10);
    });
  }

  /** Keep a person out of every piece of furniture while they move: the backend's
   * position is outside, but easing toward it, or running ahead along the walking
   * direction, can cut through a table's corner. */
  private walkAround(e: Entity): void {
    const sitting = posture(e.data) === "sits";
    const blocks: { position: number[]; size: number[]; yaw: number; room: number }[] = [];
    for (const o of this.entities.values()) {
      const d = o.data;
      if (d.kind !== "furniture" || ON_FURNITURE.has(d.name) || (sitting && SEATS.has(d.name))) continue;
      blocks.push({ position: d.position, size: d.size, yaw: d.yaw, room: d.name === "table" ? SEAT_GAP : BODY });
    }
    for (const t of this.room.scannedTables) blocks.push({ position: t.position, size: t.size, yaw: t.yaw, room: SEAT_GAP });
    const p = e.root.position;
    for (let round = 0; round < 4; round++) {
      let inside = false;
      for (const b of blocks) {
        const c = Math.cos(b.yaw);
        const s = Math.sin(b.yaw);
        const dx = p.x - b.position[0];
        const dz = p.z - b.position[2];
        const local = [c * dx - s * dz, s * dx + c * dz];
        const half = [b.size[0] / 2 + b.room, b.size[2] / 2 + b.room];
        const gap = [half[0] - Math.abs(local[0]), half[1] - Math.abs(local[1])];
        if (gap[0] <= 1e-6 || gap[1] <= 1e-6) continue;
        inside = true;
        const axis = gap[0] < gap[1] ? 0 : 1;
        local[axis] = (Math.sign(local[axis]) || 1) * half[axis];
        p.x = b.position[0] + c * local[0] + s * local[1];
        p.z = b.position[2] - s * local[0] + c * local[1];
      }
      if (!inside) return;
    }
  }

  private removeEntity(e: Entity): void {
    this.scene.remove(e.root);
    disposeTree(e.root);
    e.label.remove();
    this.entities.delete(e.data.id);
  }

  private updateCamera(c: SpaceCamera, name: string, color: string): void {
    const shape = `${color}|${c.fov_y?.toFixed(0)}|${c.aspect?.toFixed(2)}`;
    let mark = this.cameras.get(c.device_id);
    if (mark && mark.shape !== shape) {
      this.scene.remove(mark.root);
      disposeTree(mark.root);
      mark.label.remove();
      mark = undefined;
    }
    const rotation = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(
        new THREE.Vector3(...c.right!),
        new THREE.Vector3(...c.up!),
        new THREE.Vector3(...c.forward!).negate(),
      ),
    );
    const position = new THREE.Vector3(...c.position!);
    if (!mark) {
      const root = new THREE.Group();
      root.add(
        new THREE.Mesh(
          new THREE.BoxGeometry(...((c.aspect ?? 1) < 1 ? [0.07, 0.14] : [0.14, 0.07]), 0.012),
          new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35, roughness: 0.4 }),
        ),
      );
      const reach = 0.42;
      const h = reach * Math.tan(THREE.MathUtils.degToRad((c.fov_y ?? 50) / 2));
      const w = h * (c.aspect ?? 1);
      const corners = [[-w, h], [w, h], [w, -h], [-w, -h]].map(([x, y]) => new THREE.Vector3(x, y, -reach));
      const o = new THREE.Vector3();
      const lines = corners.flatMap((p, i) => [o, p, p, corners[(i + 1) % 4]]);
      root.add(
        new THREE.LineSegments(
          new THREE.BufferGeometry().setFromPoints(lines),
          new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.8 }),
        ),
      );
      const faces = corners.flatMap((p, i) => [o, p, corners[(i + 1) % 4]]);
      root.add(
        new THREE.Mesh(
          new THREE.BufferGeometry().setFromPoints(faces),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false }),
        ),
      );
      root.position.copy(position);
      root.quaternion.copy(rotation);
      this.scene.add(root);
      const label = document.createElement("div");
      label.className = "absolute top-0 left-0 text-[11px] font-medium whitespace-nowrap drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]";
      label.style.color = color;
      this.labels.append(label);
      mark = { root, data: c, shape, target: position, rotation, label };
      this.cameras.set(c.device_id, mark);
    }
    mark.data = c;
    mark.target = position;
    mark.rotation = rotation;
    mark.label.textContent = name;
  }

  private drawSurface(): void {
    if (this.surface) {
      this.scene.remove(this.surface);
      disposeTree(this.surface);
      this.surface = null;
    }
    const d = this.surfaceData;
    if (!d || !d.indices.length || this.style !== "scan") return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(d.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(d.indices, 1));
    geometry.computeVertexNormals();

    const n = d.positions.length / 3;
    const colors = new Float32Array(n * 3);
    const color = new THREE.Color();
    for (let i = 0; i < n; i++) {
      color.setRGB(d.colors[i * 3] / 255, d.colors[i * 3 + 1] / 255, d.colors[i * 3 + 2] / 255, THREE.SRGBColorSpace);
      color.toArray(colors, i * 3);
    }
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    const kept: number[] = [];
    for (let t = 0; t < d.indices.length; t += 3) {
      const corners = [d.indices[t], d.indices[t + 1], d.indices[t + 2]];
      if (corners.every((i) => d.positions[i * 3 + 1] < CUTAWAY)) kept.push(...corners);
    }
    geometry.setIndex(kept);
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide }),
    );
    mesh.receiveShadow = true;
    this.surface = mesh;
    this.scene.add(mesh);
  }

  // --- viewpoint -----------------------------------------------------------------
  private extent(): { center: THREE.Vector3; radius: number } {
    const points = [...this.entities.values()].filter((e) => !e.leaving).map((e) => e.target);
    for (const m of this.cameras.values()) points.push(m.target);
    const room = this.room.extent;
    if (room) {
      if (points.length < 4) return { center: room.center, radius: THREE.MathUtils.clamp(room.radius * 0.8, 0.9, 5) };
      // Where things are, with some of the room around them.
      const middle = points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(points.length);
      const spread = points.map((p) => Math.hypot(p.x - middle.x, p.z - middle.z)).sort((a, b) => a - b);
      const things = spread[Math.floor((spread.length - 1) * 0.85)] + 0.6;
      const radius = THREE.MathUtils.clamp((things + room.radius * 0.8) / 2, 0.9, 5);
      return { center: middle.lerp(room.center, 0.25).setY(0.4), radius };
    }
    const d = points.length < 5 ? this.surfaceData : null; // few objects: frame the surfaces
    const step = d ? Math.max(1, Math.floor(d.positions.length / 3 / 400)) : 1;
    for (let i = 0; d && i < d.positions.length / 3; i += step) {
      if (d.positions[i * 3 + 1] < CUTAWAY) points.push(new THREE.Vector3().fromArray(d.positions, i * 3));
    }
    if (!points.length) return { center: new THREE.Vector3(0, 0.6, 0), radius: 1.5 };
    // Ignore the outer tails: one far-off wall shouldn't shrink everything else.
    const range = (axis: "x" | "y" | "z") => {
      const v = points.map((p) => p[axis]).sort((a, b) => a - b);
      return [v[Math.floor(v.length * 0.08)], v[Math.ceil((v.length - 1) * 0.92)]];
    };
    const [x, y, z] = [range("x"), range("y"), range("z")];
    return {
      center: new THREE.Vector3((x[0] + x[1]) / 2, (y[0] + y[1]) / 2, (z[0] + z[1]) / 2),
      radius: THREE.MathUtils.clamp(Math.hypot(x[1] - x[0], z[1] - z[0]) / 2, 0.6, 5),
    };
  }

  /** How much farther to stand in a tall, narrow window to still fit the width. */
  private stepBack(): number {
    return THREE.MathUtils.clamp(0.8 / this.camera.aspect, 1, 1.6);
  }

  /** Behind and above the cameras, looking where they look. */
  private goHome(jump: boolean): void {
    const { center, radius } = this.extent();
    const look = new THREE.Vector3();
    for (const m of this.cameras.values()) look.add(new THREE.Vector3(0, 0, -1).applyQuaternion(m.rotation).setY(0));
    if (look.lengthSq() < 0.01) look.set(0, 0, -1);
    look.normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.45);
    const position = center.clone().addScaledVector(look, -2.1 * radius * this.stepBack()).setY(center.y + 1.5 * radius * this.stepBack());
    if (jump) {
      this.camera.position.copy(position);
      this.controls.target.copy(center);
    } else {
      this.flight = { position, target: center };
    }
  }

  private pick = (event: MouseEvent): void => {
    const r = this.renderer.domElement.getBoundingClientRect();
    const at = new THREE.Vector2(((event.clientX - r.left) / r.width) * 2 - 1, -((event.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(at, this.camera);
    const hits = ray.intersectObjects([...this.entities.values()].map((e) => e.model), true);
    let o: THREE.Object3D | null = hits[0]?.object ?? null;
    while (o && o.userData.id === undefined) o = o.parent;
    this.onSelect(o ? (o.userData.id as number) : null);
  };

  private resize = (): void => {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.camera.aspect = w / h;
    // Center the scene in the part the side panel doesn't cover.
    if (w > 900) this.camera.setViewOffset(w, h, -120, 0, w, h);
    // Phones: the controls cover the top, so center it in what is left below them.
    else if (w < h) this.camera.setViewOffset(w, h, 0, -0.07 * h, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  };

  // --- every frame -----------------------------------------------------------------
  private frame = (): void => {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    const ease = (rate: number) => 1 - Math.exp(-rate * dt);

    for (const e of [...this.entities.values()]) {
      const { velocity, size, yaw, visible, id } = e.data;
      const goal = e.target.clone();
      const speed = Math.hypot(velocity[0], velocity[2]);
      const walking = e.data.kind === "person" && visible && speed > WALKING_SPEED;
      if (walking) goal.addScaledVector(new THREE.Vector3(...velocity), Math.min(0.6, (now - e.receivedAt) / 1000));
      e.root.position.lerp(goal, ease(e.data.kind === "person" ? 7 : 5));
      if (e.data.kind === "person") this.walkAround(e);
      const heading = walking ? Math.atan2(velocity[0], velocity[2]) : yaw;
      const turn = THREE.MathUtils.euclideanModulo(heading - e.model.rotation.y + Math.PI, Math.PI * 2) - Math.PI;
      e.model.rotation.y += turn * ease(5);
      if (e.data.kind !== "person") e.model.scale.lerp(new THREE.Vector3(...size).max(TINY).divide(e.built.size), ease(5));
      this.walk(e, walking ? speed : 0, dt, ease);
      e.opacity += ((e.leaving ? 0 : visible || e.data.kind === "furniture" ? 1 : 0.45) - e.opacity) * ease(6);
      fade(e.built.materials, e.opacity);
      const chosen = id === this.selected;
      const [body, shade] = e.built.materials;
      for (const m of [body, shade]) {
        m.emissive.setHex(chosen ? 0x3b82ff : 0x000000);
        m.emissiveIntensity = chosen ? 0.35 + 0.15 * Math.sin(now / 320) : 0;
      }
      if (e.path) {
        e.path.material.opacity += ((walking ? 0.4 : 0) * e.opacity - e.path.material.opacity) * ease(5);
        if (walking) {
          e.path.rotation.y = heading;
          e.path.scale.set(0.34, 1, speed * PATH_SECONDS);
        }
      }
      if (e.leaving && e.opacity < 0.03) this.removeEntity(e);
    }
    for (const m of this.cameras.values()) {
      m.root.position.lerp(m.target, ease(6));
      m.root.quaternion.slerp(m.rotation, ease(6));
    }
    this.room.animate(ease, this.camera.position);
    this.coverage.animate(ease, now);
    this.shelves.animate(ease, now);
    this.moveView(ease);
    this.placeLabels();
    if (this.composer) {
      this.composer.render(dt);
      // An older computer: smooth motion matters more than soft shadows.
      this.slow = dt > 0.045 ? this.slow + 1 : Math.max(0, this.slow - 2);
      if (this.slow > 90) this.dropContactShadows();
    } else this.renderer.render(this.scene, this.camera);
  };

  /** Things darken the surface right where they touch it, so they sit instead of float. */
  private addContactShadows(): void {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const target = new THREE.WebGLRenderTarget(Math.max(1, size.x), Math.max(1, size.y), { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, target);
    this.contact = new ContactShadows(this.scene, this.camera, Math.max(1, size.x), Math.max(1, size.y));
    this.contact.updateGtaoMaterial({ radius: 0.22, distanceExponent: 1.4, thickness: 0.6, scale: 1.15, samples: 12 });
    this.contact.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 5, rings: 2, samples: 12 });
    this.contact.blendIntensity = 0.9;
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(this.contact);
    this.composer.addPass(new OutputPass());
  }

  private dropContactShadows(): void {
    this.contact?.dispose();
    this.composer?.dispose();
    this.composer = this.contact = null;
  }

  private moveView(ease: (rate: number) => number): void {
    const through = this.cameras.get(this.viewpoint);
    for (const m of this.cameras.values()) {
      m.root.visible = m !== through && (this.layers.cameras || this.layers.directions);
      m.root.children[0].visible = this.layers.cameras;
      m.root.children[1].visible = m.root.children[2].visible = this.layers.directions;
    }
    if (through) {
      this.camera.position.lerp(through.root.position, ease(6));
      this.camera.quaternion.slerp(through.root.quaternion, ease(6));
      // Fit the real camera's whole picture into this window.
      const real = THREE.MathUtils.degToRad(through.data.fov_y ?? 50);
      const aspect = through.data.aspect ?? 1;
      const half = Math.tan(real / 2) * Math.max(1, aspect / this.camera.aspect);
      const fov = THREE.MathUtils.radToDeg(2 * Math.atan(half));
      this.camera.fov += (fov - this.camera.fov) * ease(6);
      this.camera.updateProjectionMatrix();
    } else {
      if (this.flight) {
        this.camera.position.lerp(this.flight.position, ease(4));
        this.controls.target.lerp(this.flight.target, ease(4));
        if (this.camera.position.distanceTo(this.flight.position) < 0.01) this.flight = null;
      }
      this.controls.update();
    }
    const distance = this.camera.position.distanceTo(this.controls.target);
    const fog = this.scene.fog as THREE.Fog;
    fog.near = distance + 5;
    fog.far = distance + 16;
    this.sun.target.position.set(this.controls.target.x, 0, this.controls.target.z);
    this.sun.position.copy(this.sun.target.position).add(new THREE.Vector3(3, 7, 4));
  }

  /** Labels are HTML (crisp, clickable). Only what a camera sees right now is
   * labeled, and furniture speaks for itself; everything is in the side list. A
   * label that would cover another one is hidden. */
  private placeLabels(): void {
    const { clientWidth: w, clientHeight: h } = this.host;
    const taken: [number, number, number, number][] = [];
    const order = { person: 0, item: 1, furniture: 2 };
    const all = [...this.entities.values()].sort(
      (a, b) =>
        Number(b.data.id === this.selected) - Number(a.data.id === this.selected) ||
        Number(b.data.visible) - Number(a.data.visible) ||
        order[a.data.kind] - order[b.data.kind] ||
        a.data.id - b.data.id,
    );
    const spot = (p: THREE.Vector3) => {
      p.project(this.camera);
      return p.z < 1 && Math.abs(p.x) < 1.05 && Math.abs(p.y) < 1.05 ? [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h] : null;
    };
    this.shelves.placeLabels(spot, taken);
    for (const e of all) {
      const chosen = e.data.id === this.selected;
      const quiet = !chosen && (!e.data.visible || e.data.kind === "furniture");
      const at = e.leaving || quiet ? null : spot(e.root.position.clone().setY(e.root.position.y + e.data.size[1] + 0.03));
      const text = e.data.name;
      if (e.label.textContent !== text) e.label.textContent = text;
      const lw = text.length * 6.4 + 14;
      const x = at ? at[0] - lw / 2 : 0;
      const y = at ? at[1] - 24 : 0;
      const free = at && (chosen || !taken.some(([tx, ty, tw, th]) => x < tx + tw && x + lw > tx && y < ty + th && y + 20 > ty));
      e.label.style.display = free ? "" : "none";
      if (!free) continue;
      taken.push([x, y, lw, 20]);
      e.label.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      e.label.style.opacity = e.data.visible ? "1" : "0.55";
      e.label.style.borderColor = chosen ? "#7c8cff" : "rgba(255,255,255,0.12)";
      e.label.style.background = chosen ? "rgba(124,140,255,0.35)" : "rgba(15,15,18,0.72)";
    }
    for (const m of this.cameras.values()) {
      const at = m.root.visible && this.layers.cameras ? spot(m.root.position.clone().add(new THREE.Vector3(0, 0.1, 0))) : null;
      m.label.style.display = at ? "" : "none";
      if (at) m.label.style.transform = `translate(${at[0].toFixed(1)}px, ${(at[1] - 18).toFixed(1)}px) translateX(-50%)`;
    }
  }
}
