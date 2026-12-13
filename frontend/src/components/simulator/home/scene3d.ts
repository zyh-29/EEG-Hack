/**
 * The house as a 3D dollhouse. Driven by the same SimState as the 2D plan:
 * this file only draws; it never changes the simulation.
 *
 * World units are feet, like the plan. Plan x -> world X, plan y -> world Z
 * (toward the street), up is Y. The plan's centre sits at the origin.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { buildModel, disposeTree, fade, type Model } from "@/lib/space/models";
import {
  CAMERAS,
  DOORS,
  FURNITURE,
  PLAN_H,
  PLAN_W,
  inRect,
  ROOMS,
  ROOM_BY_ID,
  roomAt,
  type Camera as HouseCamera,
  type FloorId,
  type Furniture,
  type Rect,
} from "./house";
import { ITEMS, PEOPLE, formatClock, type Knowledge, type SimState } from "./sim";
import type { Palette } from "./draw";
import { ExtraViews, type Pose } from "../shared/extra-views";

export type FloorView = "1" | "2" | "both";
export type Preset = "dollhouse" | "top";

/** Height of the upper floor: "exploded" well above a real storey so that,
 * from the dollhouse angle, you can see the ground floor under it. */
export const ELEV2 = 20;
const SLAB = 0.4;
const WALL_IN = 3;
const WALL_OUT = 4.4;
const WALL_T = 0.35;
const CAM_H = WALL_OUT + 0.5;
const M2FT = 3.281;
/** The walls are cut down so you can look in from above. Seen through a house
 * camera they're full height, with the camera up near the ceiling. */
const CEILING = 8.5;
const LENS_H = 7.2;
const DOOR_H = 6.8;

const elev = (floor: FloorId) => (floor === 2 ? ELEV2 : 0);
const wx = (x: number) => x - PLAN_W / 2;
const wz = (y: number) => y - PLAN_H / 2;

/** Where a house camera's lens is, in world units. */
function lensPos(c: HouseCamera): THREE.Vector3 {
  // Clear of the wall, and of tall things right under it (the fridge).
  const tall = FURNITURE.filter((f) => f.floor === c.floor && f.kind === "appliance");
  let d = 0.3;
  while (d < 4 && tall.some((f) => inRect(f.rect, c.x + Math.cos(c.dir) * d, c.y + Math.sin(c.dir) * d))) d += 0.1;
  return new THREE.Vector3(wx(c.x + Math.cos(c.dir) * d), elev(c.floor) + LENS_H, wz(c.y + Math.sin(c.dir) * d));
}

const WATCHED = new Set(CAMERAS.flatMap((c) => c.rooms));

/** How high each surface is, in feet. */
const TOP: Record<string, number> = {
  workbench: 3, mudbench: 1.6, counter: 3, island: 3, dtable: 2.5, sideboard: 2.8, hbvanity: 2.8,
  console: 2.6, shoebench: 1.5, sofa: 1.5, coffeetable: 1.4, tvstand: 1.8, armchair: 1.5, sidetable: 2,
  mayabed: 2, mayadesk: 2.5, mayanight: 2, leobed: 2, leodesk: 2.5, toychest: 2, pbed: 2.1, nightl: 2,
  nightr: 2, dresser: 3, pvanity: 2.8, kbvanity: 2.8, halltable: 2.6, ptable: 1.9, bookshelf: 4.6,
};

// ---------- Theme ----------

type Pair = [light: number, dark: number];
const THEME: Record<string, Pair> = {
  ground: [0xe9ebe4, 0x232326],
  wall: [0xf4f1ec, 0x8a8a90],
  wallTop: [0x9a948c, 0xc8c8cc],
  wood: [0xd9c3a0, 0x6d5a43],
  tile: [0xe3e6ea, 0x4c5058],
  carpet: [0xd7dbe6, 0x4b5060],
  concrete: [0xc9c9c6, 0x4a4a4c],
  slab: [0xbdb6ab, 0x3a3a3e],
};

interface Themed {
  mat: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial | THREE.LineBasicMaterial | THREE.LineDashedMaterial;
  pair?: Pair;
  key?: "accent" | "danger" | "warning";
}

// ---------- Labels ----------

interface Label {
  el: HTMLDivElement;
  pos: THREE.Vector3;
  floor: FloorId | 0;
  show: boolean;
  /** Room and camera names: only when one floor is shown, or they pile up. */
  single?: boolean;
}

// ---------- People ----------

interface Figure {
  id: string;
  root: THREE.Group;
  body: THREE.Group;
  model: Model | null;
  materials: THREE.MeshStandardMaterial[];
  box: THREE.LineSegments;
  label: Label;
  height: number;
  phase: number;
  last: THREE.Vector3;
  heading: number;
  faded: boolean;
}

interface ItemView {
  id: string;
  root: THREE.Group;
  hit: THREE.Mesh;
  floor: FloorId;
}

export interface FrameOptions {
  showTruth: boolean;
  itemId: string | null;
  knowledge: Knowledge | null;
  now: number;
}

export class HouseScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  /** More angles on the same house, next to the main view. */
  readonly views: ExtraViews;
  /** The standard view on show, until someone moves the camera. */
  private framed: Preset | null = null;
  private lensWalls: THREE.MeshStandardMaterial | null = null;
  private floors: Record<FloorId, THREE.Group> = { 1: new THREE.Group(), 2: new THREE.Group() };
  private cones: THREE.Object3D[] = [];
  private translucent: THREE.MeshStandardMaterial[] = [];
  private themed: Themed[] = [];
  private mats = new Map<string, THREE.MeshStandardMaterial>();
  private unitBox = new THREE.BoxGeometry(1, 1, 1);
  private labels: Label[] = [];
  private layer: HTMLDivElement;
  private hoverLabel: Label;
  private pinLabel: Label;
  private people: Figure[] = [];
  private items: ItemView[] = [];
  private pin: THREE.Group;
  private rings: THREE.Mesh[] = [];
  private truthRing: THREE.Mesh;
  private gapLine: THREE.Line;
  private view: FloorView = "both";
  private showCones = true;
  private hovered: string | null = null;
  private pointer: { x: number; y: number } | null = null;
  private down: { x: number; y: number } | null = null;
  private raycaster = new THREE.Raycaster();
  private flight: { t0: number; fromPos: THREE.Vector3; fromTarget: THREE.Vector3; toPos: THREE.Vector3; toTarget: THREE.Vector3 } | null = null;
  private onscreen = true;
  private size = { w: 1, h: 1 };
  private io: IntersectionObserver;
  private ro: ResizeObserver;
  private disposed = false;
  private tmp = new THREE.Vector3();

  constructor(
    private container: HTMLElement,
    palette: Palette,
    private onPick: (itemId: string) => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    const canvas = this.renderer.domElement;
    canvas.className = "block h-full w-full touch-none";
    canvas.setAttribute("aria-label", "3D view of the house");
    container.appendChild(canvas);

    this.layer = document.createElement("div");
    this.layer.className = "pointer-events-none absolute inset-0 overflow-hidden";
    container.appendChild(this.layer);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 600);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 170;
    this.controls.maxPolarAngle = THREE.MathUtils.degToRad(84);
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener("start", () => {
      this.flight = null;
      this.framed = null;
    });
    this.views = new ExtraViews(this.renderer, this.scene, {
      fov: 40,
      near: 0.2,
      far: 600,
      minDistance: 6,
      maxDistance: 170,
      maxPolarAngle: THREE.MathUtils.degToRad(84),
      pose: (angle, aspect) => this.pose(angle, aspect),
    });
    this.controls.addEventListener("change", () => {
      const t = this.controls.target;
      t.x = THREE.MathUtils.clamp(t.x, -PLAN_W / 2 - 6, PLAN_W / 2 + 6);
      t.z = THREE.MathUtils.clamp(t.z, -PLAN_H / 2 - 6, PLAN_H / 2 + 6);
      t.y = THREE.MathUtils.clamp(t.y, -2, ELEV2 + 6);
    });

    this.buildLights();
    this.buildGround();
    for (const floor of [1, 2] as FloorId[]) {
      this.floors[floor].position.y = elev(floor);
      this.scene.add(this.floors[floor]);
      this.buildFloor(floor);
    }
    this.buildStairs();
    for (const cam of CAMERAS) this.buildCamera(cam);
    this.buildPeople();
    this.buildItems();

    // Search marker
    this.pin = this.buildPin();
    this.scene.add(this.pin);
    for (let i = 0; i < 2; i++) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.75, 1, 40).rotateX(-Math.PI / 2),
        this.themedBasic("danger", { transparent: true, depthWrite: false, side: THREE.DoubleSide }),
      );
      ring.renderOrder = 3;
      this.rings.push(ring);
      this.scene.add(ring);
    }
    this.truthRing = new THREE.Mesh(
      new THREE.RingGeometry(0.85, 1.1, 36).rotateX(-Math.PI / 2),
      this.themedBasic("warning", { transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.scene.add(this.truthRing);
    const dashMat = new THREE.LineDashedMaterial({ dashSize: 0.8, gapSize: 0.5, transparent: true, opacity: 0.9 });
    this.themed.push({ mat: dashMat, key: "warning" });
    this.gapLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]), dashMat);
    this.gapLine.frustumCulled = false;
    this.scene.add(this.gapLine);

    this.pinLabel = this.addLabel("", 0, new THREE.Vector3(), "rounded-md bg-danger px-1.5 py-0.5 text-[11px] font-semibold text-white shadow-sm");
    this.hoverLabel = this.addLabel("", 0, new THREE.Vector3(), "rounded-md bg-fg px-1.5 py-0.5 text-[12px] font-medium text-bg shadow");

    this.setTheme(palette);

    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointerleave", this.onLeave);
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointerup", this.onUp);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.io = new IntersectionObserver(([e]) => (this.onscreen = e.isIntersecting));
    this.io.observe(container);
    this.resize();
    this.preset("dollhouse", false);
  }

  // ---------- Public API ----------

  setView(view: FloorView) {
    const changed = view !== this.view;
    this.view = view;
    // Extra views aim at the old floor: drop them, and their panes add them again at once.
    if (changed) this.views.dispose();
    // Follow the shown floor up or down, unless we're already flying to a search result.
    if (changed && !this.flight) {
      const dy = floorTargetY(view) - this.controls.target.y;
      this.flyTo(this.controls.target.clone().setY(this.controls.target.y + dy), this.camera.position.clone().setY(this.camera.position.y + dy), true);
    }
    this.floors[1].visible = view !== "2";
    this.floors[2].visible = view !== "1";
    // Stacked: the upper floor's boards go see-through so the ground floor shows.
    const see = view === "both";
    for (const m of this.translucent) {
      m.transparent = see;
      m.opacity = see ? 0.5 : 1;
      m.depthWrite = !see;
      m.needsUpdate = true;
    }
  }

  setCones(on: boolean) {
    this.showCones = on;
    for (const c of this.cones) c.visible = on;
  }

  /** Move the camera to a standard view of what's shown. */
  preset(p: Preset, animate = true) {
    const { pos, target } = this.standard(p, this.size.w / Math.max(1, this.size.h));
    this.framed = p;
    this.flyTo(target, pos, animate);
  }

  private standard(angle: string, aspect: number): Pose {
    const both = this.view === "both";
    const target = new THREE.Vector3(0, floorTargetY(this.view), 0);
    const dir = {
      top: [0, 1, 0.0001],
      front: [0, 0.42, 1],
      back: [0, 0.42, -1],
      left: [-1, 0.42, 0],
      right: [1, 0.42, 0],
    }[angle] ?? (both ? [0.3, 0.78, 1] : [0.32, 0.95, 0.75]);
    // Level views have the near wall closer to the camera: stand further back.
    const level = angle !== "top" && angle !== "dollhouse";
    const dist = (both ? 72 : 56) * (level ? 1.2 : 1) * Math.max(1, 1.45 / aspect);
    return { target, pos: target.clone().add(new THREE.Vector3(...dir).normalize().multiplyScalar(dist)) };
  }

  /** Where an extra view stands. */
  private pose(angle: string, aspect: number): Pose | null {
    const [kind, id] = angle.split(":");
    if (kind === "cam") {
      const c = CAMERAS.find((x) => x.id === id);
      if (!c) return null;
      const pos = lensPos(c);
      const target = pos.clone().add(new THREE.Vector3(Math.cos(c.dir), -0.42, Math.sin(c.dir)));
      // The plan's field of view is side to side; the 3D camera wants top to bottom.
      const fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(c.fov / 2) / aspect));
      return { pos, target, fov: Math.min(fov, 90), locked: true };
    }
    if (kind === "person") {
      const f = this.people.find((x) => x.id === id);
      // On a hidden floor: show the house until they're back.
      if (!f?.root.visible) return { ...this.standard("dollhouse", aspect), locked: true };
      const target = f.root.position.clone();
      target.y += 2.5;
      // From above and outside the room, and under the upper floor when they're downstairs.
      const back = Math.max(1, 1 / aspect);
      return { target, pos: target.clone().add(new THREE.Vector3(0, 12.5, 14 * Math.min(back, 1.8))), locked: true };
    }
    return this.standard(angle, aspect);
  }

  /** Frame Recall's last-known spot for a searched item. */
  focus(k: Knowledge) {
    this.framed = null;
    const target = this.knownPoint(k);
    const offset = this.camera.position.clone().sub(this.controls.target);
    // Keep the user's viewing direction, but look down enough to see past walls.
    offset.y = Math.max(offset.y, 0.6 * offset.length());
    offset.normalize().multiplyScalar(30 * Math.max(1, 1.3 / (this.size.w / Math.max(1, this.size.h))));
    this.flyTo(target, target.clone().add(offset), true);
  }

  setTheme(p: Palette) {
    const dark = p.dark;
    this.renderer.setClearColor(new THREE.Color(p.surface || (dark ? "#1c1c1e" : "#ffffff")));
    for (const t of this.themed) {
      if (t.pair) t.mat.color.setHex(t.pair[dark ? 1 : 0]);
      else if (t.key) t.mat.color.set(cssColor(p[t.key]));
    }
  }

  frame(sim: SimState, o: FrameOptions) {
    if (this.disposed || !this.onscreen || this.size.w < 2) return;
    const now = o.now;
    if (this.flight) {
      const f = this.flight;
      const t = Math.min(1, (now - f.t0) / 900);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.camera.position.lerpVectors(f.fromPos, f.toPos, e);
      this.controls.target.lerpVectors(f.fromTarget, f.toTarget, e);
      if (t >= 1) this.flight = null;
    }
    this.controls.update();

    this.updatePeople(sim);
    this.updateItems(sim, o);
    this.updatePin(sim, o);
    this.updateHover();
    this.views.render();
    this.renderer.render(this.scene, this.camera);
    this.placeLabels();
  }

  dispose() {
    this.disposed = true;
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointermove", this.onMove);
    canvas.removeEventListener("pointerleave", this.onLeave);
    canvas.removeEventListener("pointerdown", this.onDown);
    canvas.removeEventListener("pointerup", this.onUp);
    this.ro.disconnect();
    this.io.disconnect();
    this.controls.dispose();
    this.views.dispose();
    disposeTree(this.scene);
    this.unitBox.dispose();
    for (const m of this.mats.values()) m.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
    this.layer.remove();
  }

  // ---------- Input ----------

  private onMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  private onLeave = () => {
    this.pointer = null;
  };

  private onDown = (e: PointerEvent) => {
    this.down = { x: e.clientX, y: e.clientY };
  };

  private onUp = (e: PointerEvent) => {
    const d = this.down;
    this.down = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    const id = this.pick(e.clientX - r.left, e.clientY - r.top);
    if (id) this.onPick(id);
  };

  private pick(px: number, py: number): string | null {
    const ndc = new THREE.Vector2((px / this.size.w) * 2 - 1, -(py / this.size.h) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.items.filter((i) => i.root.visible).map((i) => i.hit);
    const hit = this.raycaster.intersectObjects(hits, false)[0];
    return (hit?.object.userData.itemId as string | undefined) ?? null;
  }

  private updateHover() {
    const id = this.pointer ? this.pick(this.pointer.x, this.pointer.y) : null;
    this.renderer.domElement.style.cursor = id ? "pointer" : "";
    this.hovered = id;
    const view = id ? this.items.find((i) => i.id === id) : null;
    this.hoverLabel.show = !!view;
    if (view) {
      this.hoverLabel.el.textContent = view.root.userData.name as string;
      this.hoverLabel.pos.copy(view.root.position).y += 1.4;
    }
  }

  // ---------- Layout ----------

  private resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.size = { w, h };
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // New shape (full screen, split view, turned phone): fit the house in again.
    if (this.framed) this.preset(this.framed, false);
  }

  private flyTo(target: THREE.Vector3, pos: THREE.Vector3, animate: boolean) {
    if (!animate) {
      this.flight = null;
      this.controls.target.copy(target);
      this.camera.position.copy(pos);
      this.controls.update();
      return;
    }
    this.flight = {
      t0: performance.now(),
      fromPos: this.camera.position.clone(),
      fromTarget: this.controls.target.clone(),
      toPos: pos,
      toTarget: target,
    };
  }

  private floorShown(floor: FloorId): boolean {
    return this.view === "both" || this.view === String(floor);
  }

  private addLabel(text: string, floor: FloorId | 0, pos: THREE.Vector3, className: string): Label {
    const el = document.createElement("div");
    el.className = `absolute top-0 left-0 whitespace-nowrap will-change-transform ${className}`;
    el.textContent = text;
    el.style.display = "none";
    this.layer.appendChild(el);
    const label = { el, pos, floor, show: true };
    this.labels.push(label);
    return label;
  }

  private placeLabels() {
    const { w, h } = this.size;
    for (const l of this.labels) {
      let show = l.show && (l.floor === 0 || this.floorShown(l.floor)) && !(l.single && (this.view === "both" || w < 320));
      if (show) {
        this.tmp.copy(l.pos).project(this.camera);
        show = this.tmp.z < 1 && Math.abs(this.tmp.x) < 1.1 && Math.abs(this.tmp.y) < 1.1;
        if (show) {
          const x = (this.tmp.x * 0.5 + 0.5) * w;
          const y = (-this.tmp.y * 0.5 + 0.5) * h;
          l.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
        }
      }
      const display = show ? "" : "none";
      if (l.el.style.display !== display) l.el.style.display = display;
    }
  }

  // ---------- Materials ----------

  private mat(hex: string | number, opts: { rough?: number; metal?: number; emissive?: number } = {}): THREE.MeshStandardMaterial {
    const key = `${hex}|${opts.rough ?? 0.8}|${opts.metal ?? 0}|${opts.emissive ?? 0}`;
    let m = this.mats.get(key);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color: hex, roughness: opts.rough ?? 0.8, metalness: opts.metal ?? 0 });
      if (opts.emissive) {
        m.emissive.set(hex);
        m.emissiveIntensity = opts.emissive;
      }
      this.mats.set(key, m);
    }
    return m;
  }

  private themedStd(name: keyof typeof THEME, opts: THREE.MeshStandardMaterialParameters = {}) {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.9, ...opts });
    this.themed.push({ mat: m, pair: THEME[name] });
    return m;
  }

  private themedBasic(key: "accent" | "danger" | "warning", opts: THREE.MeshBasicMaterialParameters = {}) {
    const m = new THREE.MeshBasicMaterial(opts);
    this.themed.push({ mat: m, key });
    return m;
  }

  /** A box in feet, sitting on y (its bottom), centred on x/z. */
  private box(parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material, shadow = true) {
    const mesh = new THREE.Mesh(this.unitBox, m);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y + h / 2, z);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  // ---------- Static house ----------

  private buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8d8a84, 1.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-22, 60, 30);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const s = sun.shadow.camera;
    s.left = -40;
    s.right = 40;
    s.top = 30;
    s.bottom = -30;
    s.near = 1;
    s.far = 150;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.03;
    this.scene.add(sun);
  }

  private buildGround() {
    const ground = new THREE.Mesh(new THREE.CircleGeometry(70, 64).rotateX(-Math.PI / 2), this.themedStd("ground", { roughness: 1 }));
    ground.position.y = -SLAB - 0.02;
    ground.receiveShadow = true;
    this.scene.add(ground);
  }

  private buildFloor(floor: FloorId) {
    const g = this.floors[floor];
    const rooms = ROOMS.filter((r) => r.floor === floor);
    const hatchTex = hatchTexture();

    for (const room of rooms) {
      const finish: keyof typeof THEME = room.outside
        ? "concrete"
        : room.privacy === "bathroom" || room.id === "kitchen" || room.id === "mudroom"
          ? "tile"
          : room.privacy === "bedroom" || room.id === "playroom"
            ? "carpet"
            : "wood";
      const m = this.themedStd(finish);
      if (floor === 2) this.translucent.push(m);
      for (const rect of floorRects(room.id, room.rects)) {
        const slab = this.box(g, rect.w, SLAB, rect.h, wx(rect.x + rect.w / 2), -SLAB, wz(rect.y + rect.h / 2), m, false);
        slab.receiveShadow = true;
      }
      // Rooms no camera sees are hatched; private ones also tinted.
      if (!WATCHED.has(room.id) && !room.id.startsWith("stairs")) {
        const hm = new THREE.MeshBasicMaterial({
          map: hatchTex,
          color: room.privacy ? 0x8e6cc8 : 0x8a8a8e,
          transparent: true,
          opacity: room.privacy ? 0.55 : 0.35,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
        });
        for (const rect of room.rects) {
          const geo = new THREE.PlaneGeometry(rect.w, rect.h).rotateX(-Math.PI / 2);
          const uv = geo.attributes.uv;
          for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * rect.w) / 2.5, (uv.getY(i) * rect.h) / 2.5);
          const mesh = new THREE.Mesh(geo, hm);
          mesh.position.set(wx(rect.x + rect.w / 2), 0.02, wz(rect.y + rect.h / 2));
          mesh.renderOrder = 1;
          g.add(mesh);
        }
      }
      if (room.id.startsWith("stairs")) continue;
      const r0 = room.rects[0];
      const pos = new THREE.Vector3(wx(r0.x + r0.w / 2), elev(floor) + 0.3, wz(r0.y + r0.h / 2));
      const label = this.addLabel("", floor, pos, "rounded-md bg-surface/85 px-1.5 py-0.5 text-center text-[11px] leading-tight font-semibold text-muted shadow-sm");
      label.el.textContent = room.name;
      label.single = true;
      if (!WATCHED.has(room.id)) {
        const sub = document.createElement("div");
        sub.className = "text-[10px] font-medium text-subtle";
        sub.textContent = room.privacy ? "not watched · private" : "not watched";
        label.el.appendChild(sub);
      }
    }

    // Walls, with gaps for doors. Shorter inside so you can see over them.
    const inner: THREE.BufferGeometry[] = [];
    const outer: THREE.BufferGeometry[] = [];
    for (const s of wallSegments(floor)) {
      const len = s.b - s.a;
      const h = s.exterior ? WALL_OUT : WALL_IN;
      const geo = new THREE.BoxGeometry(s.horizontal ? len + WALL_T : WALL_T, h, s.horizontal ? WALL_T : len + WALL_T);
      const mid = (s.a + s.b) / 2;
      geo.translate(s.horizontal ? wx(mid) : wx(s.at), h / 2, s.horizontal ? wz(s.at) : wz(mid));
      (s.exterior ? outer : inner).push(geo);
    }
    const wallMat = this.themedStd("wall", { roughness: 0.85 });
    for (const list of [inner, outer]) {
      if (!list.length) continue;
      const mesh = new THREE.Mesh(mergeGeometries(list), wallMat);
      mesh.castShadow = floor === 1;
      mesh.receiveShadow = true;
      g.add(mesh);
      list.forEach((x) => x.dispose());
    }

    this.buildLensWalls(floor, g);

    for (const f of FURNITURE.filter((k) => k.floor === floor)) g.add(this.furniture(f));
    if (floor === 2) g.traverse((o) => (o.castShadow = false));
  }

  /**
   * The rest of the walls, the ceiling, and closed doors to rooms no camera
   * watches. Drawn only when looking through a house camera, so its picture shows
   * what it would really see and never a bedroom or bathroom over a cut-down wall.
   */
  private buildLensWalls(floor: FloorId, g: THREE.Group) {
    const parts: THREE.BufferGeometry[] = [];
    const wall = (horizontal: boolean, at: number, a: number, b: number, y0: number, y1: number) => {
      const len = b - a + WALL_T;
      const geo = new THREE.BoxGeometry(horizontal ? len : WALL_T, y1 - y0, horizontal ? WALL_T : len);
      const mid = (a + b) / 2;
      parts.push(geo.translate(horizontal ? wx(mid) : wx(at), (y0 + y1) / 2, horizontal ? wz(at) : wz(mid)));
    };
    for (const s of wallSegments(floor)) wall(s.horizontal, s.at, s.a, s.b, s.exterior ? WALL_OUT : WALL_IN, CEILING);
    const open = (id: string) => WATCHED.has(id) || !!ROOM_BY_ID[id]?.id.startsWith("stairs");
    for (const d of DOORS.filter((x) => x.floor === floor)) {
      const h = d.wall === "h";
      const mid = h ? d.x : d.y;
      wall(h, h ? d.y : d.x, mid - d.width / 2, mid + d.width / 2, open(d.a) && open(d.b) ? DOOR_H : 0, CEILING);
    }
    for (const r of ROOMS.filter((x) => x.floor === floor && !x.id.startsWith("stairs")).flatMap((x) => x.rects)) {
      const slab = (y: number) => parts.push(new THREE.BoxGeometry(r.w, 0.1, r.h).translate(wx(r.x + r.w / 2), y, wz(r.y + r.h / 2)));
      slab(CEILING + 0.05);
      if (floor === 2) slab(-SLAB - 0.1); // the upper floor's boards can be see-through
    }
    if (!this.lensWalls) {
      const m = this.themedStd("wall", { roughness: 0.85 });
      const lenses = CAMERAS.map(lensPos);
      m.onBeforeCompile = (shader) => {
        shader.uniforms.lenses = { value: lenses };
        shader.vertexShader = shader.vertexShader
          .replace("void main() {", `uniform vec3 lenses[${lenses.length}];\nvoid main() {`)
          .replace(
            "#include <project_vertex>",
            `#include <project_vertex>
            bool throughLens = false;
            for (int i = 0; i < ${lenses.length}; i++) if (distance(cameraPosition, lenses[i]) < 0.05) throughLens = true;
            if (!throughLens) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`,
          );
      };
      this.lensWalls = m;
    }
    g.add(new THREE.Mesh(mergeGeometries(parts), this.lensWalls));
    parts.forEach((x) => x.dispose());
  }

  private buildStairs() {
    // Floor 1 stairs climb from the entry (y 26) to the upstairs landing (y 17.5).
    const g = new THREE.Group();
    const steps = 16;
    const run = (26 - 17.5) / steps;
    const rise = ELEV2 / steps;
    const geos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < steps; i++) {
      const top = (i + 1) * rise;
      const y0 = 26 - (i + 1) * run;
      geos.push(new THREE.BoxGeometry(6, top, run).translate(wx(23.5), top / 2, wz(y0 + run / 2)));
    }
    const mesh = new THREE.Mesh(mergeGeometries(geos), this.themedStd("wood"));
    geos.forEach((x) => x.dispose());
    mesh.castShadow = mesh.receiveShadow = true;
    g.add(mesh);
    // Hand rail
    const rail = this.mat(0x6b5a48, { rough: 0.6 });
    const len = Math.hypot(26 - 17.5, ELEV2);
    const r = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, len, 8), rail);
    r.position.set(wx(26.4), ELEV2 / 2 + 2.6, wz((26 + 17.5) / 2));
    r.rotation.x = -Math.atan2(26 - 17.5, ELEV2);
    g.add(r);
    this.floors[1].add(g);
  }

  private furniture(f: Furniture): THREE.Group {
    const g = new THREE.Group();
    const r = f.rect;
    g.position.set(wx(r.x + r.w / 2), 0, wz(r.y + r.h / 2));
    const W = r.w;
    const D = r.h;
    const top = TOP[f.id] ?? 2.5;
    const wood = this.mat(0xb8875a, { rough: 0.7 });
    const darkWood = this.mat(0x7a5638, { rough: 0.7 });
    const stone = this.mat(0xeeeae2, { rough: 0.4 });
    const white = this.mat(0xf6f6f4, { rough: 0.5 });
    const fabric = this.mat(0x7f9bb5, { rough: 1 });
    const legs = (h: number, m: THREE.Material, t = 0.22) => {
      for (const i of [-1, 1]) for (const j of [-1, 1]) this.box(g, t, h, t, i * (W / 2 - t), 0, j * (D / 2 - t), m);
    };

    switch (f.kind) {
      case "counter": {
        if (f.id === "tvstand") {
          this.box(g, W, top, D, 0, 0, 0, this.mat(0x4a4a4f, { rough: 0.6 }));
          const tv = this.mat(0x111216, { rough: 0.25, metal: 0.2 });
          this.box(g, W * 0.6, 3.2, 0.2, 0, top + 0.3, -D / 2 + 0.25, tv);
          this.box(g, 1.2, 0.3, 0.8, 0, top, -D / 2 + 0.5, tv);
          const screen = this.mat(0x2a4f7a, { rough: 0.3, emissive: 0.35 });
          this.box(g, W * 0.56, 2.9, 0.05, 0, top + 0.45, -D / 2 + 0.36, screen, false);
        } else if (f.id === "mudbench" || f.id === "shoebench") {
          this.box(g, W, top - 0.2, D, 0, 0, 0, wood);
          this.box(g, W, 0.2, D, 0, top - 0.2, 0, darkWood);
        } else {
          const body = f.id === "workbench" ? darkWood : f.id === "dresser" || f.id === "sideboard" ? wood : white;
          this.box(g, W, top - 0.15, D, 0, 0, 0, body);
          this.box(g, W + 0.1, 0.15, D + 0.1, 0, top - 0.15, 0, f.id === "workbench" ? wood : stone);
          if (f.id === "pvanity" || f.id === "kbvanity" || f.id === "hbvanity") {
            const mirror = this.mat(0xb9d3e6, { rough: 0.1, metal: 0.4 });
            const alongX = W >= D;
            this.box(g, alongX ? Math.min(W * 0.6, 4) : 0.1, 2.2, alongX ? 0.1 : Math.min(D * 0.6, 4), alongX ? 0 : -W / 2 + 0.05, top + 0.6, alongX ? (f.id === "pvanity" ? D / 2 - 0.05 : -D / 2 + 0.05) : 0, mirror);
          }
        }
        break;
      }
      case "table": {
        this.box(g, W, 0.15, D, 0, top - 0.15, 0, f.id === "ptable" ? this.mat(0xf2c14e, { rough: 0.6 }) : wood);
        if (f.id === "mayanight" || f.id === "nightl" || f.id === "nightr" || f.id === "sidetable" || f.id === "console" || f.id === "halltable") {
          this.box(g, W * 0.9, top - 0.15, D * 0.9, 0, 0, 0, darkWood);
        } else legs(top - 0.15, darkWood);
        if (f.id === "dtable") {
          for (const i of [-1, 0, 1]) for (const j of [-1, 1]) this.chair(g, i * 3, j * (D / 2 + 0.8), j > 0 ? Math.PI : 0);
        }
        if (f.id === "ptable") {
          for (const j of [-1, 1]) this.chair(g, 0, j * (D / 2 + 0.7), j > 0 ? Math.PI : 0, 0.7);
        }
        break;
      }
      case "sofa": {
        this.box(g, W, 1.3, D, 0, 0, 0, fabric);
        this.box(g, W, 1.6, 0.8, 0, 1.3, D / 2 - 0.4, fabric);
        for (const i of [-1, 1]) this.box(g, 0.7, 0.8, D, i * (W / 2 - 0.35), 1.3, 0, fabric);
        const cushion = this.mat(0x93adc4, { rough: 1 });
        for (const i of [-1, 0, 1]) this.box(g, (W - 1.6) / 3 - 0.1, 0.2, D - 0.9, i * ((W - 1.6) / 3), 1.3, -0.4, cushion);
        break;
      }
      case "chair": {
        this.box(g, W, 1.3, D, 0, 0, 0, fabric);
        this.box(g, 0.7, 1.6, D, -W / 2 + 0.35, 1.3, 0, fabric);
        for (const j of [-1, 1]) this.box(g, W, 0.6, 0.5, 0, 1.3, j * (D / 2 - 0.25), fabric);
        break;
      }
      case "bed": {
        const kid = f.id !== "pbed";
        this.box(g, W, 1.2, D, 0, 0, 0, darkWood);
        this.box(g, W - 0.2, top - 1.2, D - 0.3, 0, 1.2, 0.1, white);
        const blanket = this.mat(f.id === "mayabed" ? 0xf2a65a : f.id === "leobed" ? 0x5fb37a : 0x8fa6c9, { rough: 1 });
        this.box(g, W, 0.12, D * 0.62, 0, top, D * 0.19, blanket);
        const pillows = kid ? [0] : [-W / 4, W / 4];
        for (const x of pillows) this.box(g, kid ? W * 0.7 : W * 0.4, 0.4, 1.2, x, top, -D / 2 + 1, white);
        this.box(g, W, 3.4, 0.3, 0, 0, -D / 2 + 0.15, darkWood);
        break;
      }
      case "desk": {
        this.box(g, W, 0.15, D, 0, top - 0.15, 0, wood);
        legs(top - 0.15, darkWood, 0.18);
        this.box(g, 1.8, 0.1, 1.2, -W / 4, top, -0.2, this.mat(0x9a9aa0, { rough: 0.4, metal: 0.5 }));
        this.chair(g, 0, D / 2 + 1, Math.PI);
        break;
      }
      case "appliance": {
        if (f.id === "fridge") {
          this.box(g, W, 6.2, D, 0, 0, 0, this.mat(0xc9ccd1, { rough: 0.3, metal: 0.6 }));
          this.box(g, 0.08, 1.8, 0.1, W / 2 - 0.4, 3, D / 2 + 0.03, this.mat(0x777a80, { rough: 0.3, metal: 0.6 }));
        } else {
          this.box(g, W, 3, D, 0, 0, 0, white);
          const door = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.08, 24), this.mat(0x8aa0b4, { rough: 0.2, metal: 0.3 }));
          door.rotation.x = Math.PI / 2;
          door.position.set(0, 1.6, D / 2 + 0.03);
          g.add(door);
        }
        break;
      }
      case "car": {
        const paint = this.mat(0x5b7fa6, { rough: 0.35, metal: 0.4 });
        this.box(g, W - 0.6, 2.2, D, 0, 0.8, 0, paint);
        this.box(g, W - 1.4, 1.8, D * 0.5, 0, 3, -D * 0.05, this.mat(0x2f3a48, { rough: 0.15, metal: 0.3 }));
        const tyre = this.mat(0x1c1c1e, { rough: 0.9 });
        for (const i of [-1, 1]) {
          for (const j of [-1, 1]) {
            const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 0.6, 16), tyre);
            wheel.rotation.z = Math.PI / 2;
            wheel.position.set(i * (W / 2 - 0.5), 0.9, j * (D / 2 - 2.8));
            wheel.castShadow = true;
            g.add(wheel);
          }
        }
        break;
      }
      case "tub": {
        this.box(g, W, 1.8, D, 0, 0, 0, white);
        this.box(g, W - 0.6, 0.05, D - 0.6, 0, 1.8, 0, this.mat(0x9cc8e6, { rough: 0.15 }), false);
        break;
      }
      case "toilet": {
        this.box(g, 1.3, 1.4, 1.6, 0, 0, 0.3, white);
        this.box(g, 1.8, 1.4, 0.6, 0, 1, -D / 2 + 0.3, white);
        break;
      }
      case "shelf": {
        if (f.id === "bookshelf") {
          this.box(g, W, top, D, 0, 0, 0, wood);
          const colors = [0xc0392b, 0x2980b9, 0x27ae60, 0xf39c12, 0x8e44ad, 0x16a085];
          for (let s = 0; s < 3; s++) {
            for (let k = 0; k < 8; k++) {
              const h = 0.7 + ((k * 7 + s * 3) % 4) * 0.1;
              this.box(g, 0.15, h, 1, W / 2 + 0.05, 0.4 + s * 1.4, -D / 2 + 0.8 + k * 1.15, this.mat(colors[(k + s) % colors.length], { rough: 0.8 }), false);
            }
          }
        } else {
          this.box(g, W, top - 0.2, D, 0, 0, 0, this.mat(0x4fa3d1, { rough: 0.7 }));
          this.box(g, W + 0.1, 0.2, D + 0.1, 0, top - 0.2, 0, this.mat(0xf2c14e, { rough: 0.7 }));
        }
        break;
      }
    }
    return g;
  }

  private chair(parent: THREE.Object3D, x: number, z: number, rot: number, scale = 1) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rot;
    g.scale.setScalar(scale);
    const m = this.mat(0x8a6a4a, { rough: 0.7 });
    this.box(g, 1.4, 0.15, 1.4, 0, 1.5, 0, m);
    this.box(g, 1.4, 1.5, 0.15, 0, 1.65, -0.65, m);
    for (const i of [-1, 1]) for (const j of [-1, 1]) this.box(g, 0.12, 1.5, 0.12, i * 0.6, 0, j * 0.6, m);
    parent.add(g);
  }

  private buildCamera(cam: HouseCamera) {
    const g = this.floors[cam.floor];
    const body = new THREE.Group();
    body.position.set(wx(cam.x), CAM_H, wz(cam.y));
    body.rotation.y = -cam.dir;
    const housing = this.mat(0xf2f2f2, { rough: 0.4 });
    const dark = this.mat(0x1c1c1e, { rough: 0.3 });
    const accent = new THREE.MeshStandardMaterial({ color: 0x0071e3, roughness: 0.4 });
    this.themed.push({ mat: accent, key: "accent" });
    this.box(body, 0.9, 0.5, 0.55, 0.1, -0.25, 0, housing);
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.15, 16), dark);
    lens.rotation.z = Math.PI / 2;
    lens.position.set(0.62, 0, 0);
    body.add(lens);
    this.box(body, 0.2, 0.06, 0.6, 0.1, 0.25, 0, accent);
    body.rotation.z = -0.35; // tilted down
    // mount down to the wall top
    this.box(g, 0.12, CAM_H - WALL_OUT, 0.12, wx(cam.x), WALL_OUT, wz(cam.y), dark);
    g.add(body);

    // View cone: a fan on the floor clipped to the rooms it watches, plus a faint
    // see-through shell from the lens down to that fan.
    const rays = 48;
    const rings = 6;
    const ends: THREE.Vector2[] = [];
    for (let i = 0; i <= rays; i++) {
      const a = cam.dir - cam.fov / 2 + (cam.fov * i) / rays;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      let len = 0;
      for (let d = 0.4; d <= cam.range; d += 0.2) {
        const room = roomAt(cam.floor, cam.x + dx * d, cam.y + dy * d);
        if (!room || !cam.rooms.includes(room.id)) break;
        len = d;
      }
      ends.push(new THREE.Vector2(dx * len, dy * len));
    }
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= rays; i++) {
      for (let j = 0; j <= rings; j++) {
        const t = j / rings;
        pos.push(wx(cam.x + ends[i].x * t), 0.05, wz(cam.y + ends[i].y * t));
        col.push(1, 1, 1, 0.38 * (1 - 0.75 * t));
      }
    }
    for (let i = 0; i < rays; i++) {
      for (let j = 0; j < rings; j++) {
        const a = i * (rings + 1) + j;
        const b = a + rings + 1;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
    const fanGeo = new THREE.BufferGeometry();
    fanGeo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    fanGeo.setAttribute("color", new THREE.Float32BufferAttribute(col, 4));
    fanGeo.setIndex(idx);
    const fanMat = this.themedBasic("accent", { vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3 });
    const fan = new THREE.Mesh(fanGeo, fanMat);
    fan.renderOrder = 2;

    const lensPt = new THREE.Vector3(wx(cam.x), CAM_H - 0.2, wz(cam.y));
    const shellPos: number[] = [];
    for (let i = 0; i < rays; i++) {
      shellPos.push(lensPt.x, lensPt.y, lensPt.z);
      shellPos.push(wx(cam.x + ends[i].x), 0.05, wz(cam.y + ends[i].y));
      shellPos.push(wx(cam.x + ends[i + 1].x), 0.05, wz(cam.y + ends[i + 1].y));
    }
    const shellGeo = new THREE.BufferGeometry();
    shellGeo.setAttribute("position", new THREE.Float32BufferAttribute(shellPos, 3));
    const shell = new THREE.Mesh(shellGeo, this.themedBasic("accent", { transparent: true, opacity: 0.06, depthWrite: false, side: THREE.DoubleSide }));
    shell.renderOrder = 2;
    const edgeMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.5 });
    this.themed.push({ mat: edgeMat, key: "accent" });
    const edges = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([
        lensPt, new THREE.Vector3(wx(cam.x + ends[0].x), 0.05, wz(cam.y + ends[0].y)),
        lensPt, new THREE.Vector3(wx(cam.x + ends[rays].x), 0.05, wz(cam.y + ends[rays].y)),
      ]),
      edgeMat,
    );
    for (const o of [fan, shell, edges]) {
      g.add(o);
      this.cones.push(o);
    }
    const label = this.addLabel(cam.name, cam.floor, new THREE.Vector3(wx(cam.x), elev(cam.floor) + CAM_H + 0.9, wz(cam.y)), "rounded bg-accent px-1 py-px text-[10px] font-semibold text-white");
    label.single = true;
  }

  // ---------- People ----------

  private buildPeople() {
    for (const p of PEOPLE) {
      const root = new THREE.Group();
      const body = new THREE.Group();
      root.add(body);
      let model: Model | null = null;
      let materials: THREE.MeshStandardMaterial[];
      let height: number;
      if (p.kind === "dog") {
        const m = new THREE.MeshStandardMaterial({ color: p.color, roughness: 0.9 });
        const darker = new THREE.MeshStandardMaterial({ color: new THREE.Color(p.color).multiplyScalar(0.6), roughness: 0.9 });
        materials = [m, darker];
        this.box(body, 0.9, 0.9, 2.1, 0, 0.9, 0, m);
        this.box(body, 0.75, 0.75, 0.8, 0, 1.55, 1.2, m);
        this.box(body, 0.45, 0.35, 0.5, 0, 1.6, 1.75, darker);
        for (const i of [-1, 1]) this.box(body, 0.15, 0.4, 0.3, i * 0.3, 2.15, 1.05, darker);
        for (const i of [-1, 1]) for (const j of [-1, 1]) this.box(body, 0.22, 0.9, 0.22, i * 0.3, 0, j * 0.75, m);
        const tail = this.box(body, 0.12, 0.12, 0.8, 0, 1.75, -1.3, darker);
        tail.rotation.x = 0.6;
        height = 2.3;
      } else {
        const meters = p.kind === "adult" ? 1.75 : 1.3;
        model = buildModel("person", "person", [0.5, meters, 0.3]);
        model.group.scale.setScalar(M2FT);
        for (const mt of model.materials) mt.color.set(p.color);
        body.add(model.group);
        materials = model.materials;
        height = meters * M2FT;
      }
      body.traverse((o) => (o.castShadow = false));
      const boxGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(p.kind === "dog" ? 2.6 : 2.2, height + 0.4, p.kind === "dog" ? 3.2 : 2.2));
      boxGeo.translate(0, (height + 0.4) / 2, 0);
      const box = new THREE.LineSegments(boxGeo, new THREE.LineBasicMaterial({ color: p.color }));
      root.add(box);
      const label = this.addLabel(`${p.kind === "dog" ? "dog" : "person"} · ${p.name}`, 0, new THREE.Vector3(), "rounded px-1 py-px text-[11px] font-semibold text-white shadow-sm");
      label.el.style.background = p.color;
      this.scene.add(root);
      this.people.push({ id: p.id, root, body, model, materials, box, label, height, phase: 0, last: new THREE.Vector3(), heading: 0, faded: false });
    }
  }

  private personPos(p: { floor: FloorId; x: number; y: number; room: string }, out: THREE.Vector3): THREE.Vector3 {
    let y = elev(p.floor);
    if (p.floor === 1 && p.room === "stairs1") y = THREE.MathUtils.clamp((26 - p.y) / (26 - 17.5), 0, 1) * ELEV2;
    return out.set(wx(p.x), y, wz(p.y));
  }

  private updatePeople(sim: SimState) {
    for (const p of sim.people) {
      const f = this.people.find((x) => x.id === p.def.id);
      if (!f) continue;
      const shown = this.floorShown(p.floor) && !(p.floor === 1 && this.view === "2");
      f.root.visible = shown;
      const pos = this.personPos(p, this.tmp);
      const moved = Math.hypot(pos.x - f.last.x, pos.z - f.last.z);
      if (moved > 0.001 && moved < 5) {
        const target = Math.atan2(pos.x - f.last.x, pos.z - f.last.z);
        let diff = target - f.heading;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        f.heading += diff * 0.25;
        f.phase += moved * 1.4;
      }
      f.last.copy(pos);
      f.root.position.copy(pos);
      f.body.rotation.y = f.heading;
      const walking = p.path.length > 0;
      const swing = walking ? Math.sin(f.phase) * 0.5 : 0;
      if (f.model?.limbs) {
        f.model.limbs.leg.forEach((l, i) => (l.rotation.x = i ? swing : -swing));
        f.model.limbs.arm.forEach((a, i) => (a.rotation.x = i ? -swing * 0.8 : swing * 0.8));
      }
      f.box.visible = p.visible;
      f.label.show = shown && p.visible;
      f.label.pos.set(pos.x, pos.y + f.height + 0.6, pos.z);
      const fadeIt = !p.visible;
      if (fadeIt !== f.faded) {
        f.faded = fadeIt;
        fade(f.materials, fadeIt ? 0.55 : 1);
      }
    }
  }

  // ---------- Items ----------

  private buildItems() {
    const hitGeo = new THREE.SphereGeometry(0.8, 10, 8);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    for (const def of ITEMS) {
      const root = new THREE.Group();
      root.userData.name = def.name;
      const inner = itemModel(def.id, this);
      root.add(inner);
      root.traverse((o) => (o.castShadow = false));
      const hit = new THREE.Mesh(hitGeo, hitMat);
      hit.position.y = 0.4;
      hit.userData.itemId = def.id;
      root.add(hit);
      this.scene.add(root);
      this.items.push({ id: def.id, root, hit, floor: 1 });
    }
  }

  private itemPos(sim: SimState, item: SimState["items"][number], out: THREE.Vector3): THREE.Vector3 {
    if (item.carriedBy) {
      const p = sim.people.find((x) => x.def.id === item.carriedBy);
      if (p) {
        this.personPos(p, out);
        const f = this.people.find((x) => x.id === p.def.id);
        const h = (f?.height ?? 5) * 0.5;
        const side = f ? f.heading + Math.PI / 2 : 0;
        return out.set(out.x + Math.sin(side) * 0.9, out.y + h, out.z + Math.cos(side) * 0.9);
      }
    }
    let { x, y } = item;
    if (item.surface === "sofa") y = Math.min(y, 28.4);
    if (item.surface === "armchair") x = Math.max(x, 30);
    const top = item.surface ? (TOP[item.surface] ?? 2.5) : 0;
    return out.set(wx(x), elev(item.floor) + top, wz(y));
  }

  private updateItems(sim: SimState, o: FrameOptions) {
    for (const item of sim.items) {
      const v = this.items.find((x) => x.id === item.def.id);
      if (!v) continue;
      v.floor = item.floor;
      v.root.visible = o.showTruth && this.floorShown(item.floor);
      this.itemPos(sim, item, v.root.position);
      const lift = this.hovered === v.id || o.itemId === v.id ? 1.25 : 1;
      v.root.scale.setScalar(lift);
    }
  }

  // ---------- Search marker ----------

  private buildPin(): THREE.Group {
    const g = new THREE.Group();
    const m = new THREE.MeshStandardMaterial({ roughness: 0.35, emissiveIntensity: 0.55 });
    this.themed.push({ mat: m, key: "danger" });
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.6, 24, 16), m);
    head.position.y = 2.2;
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.6, 20).rotateX(Math.PI), m);
    tip.position.y = 1.2;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    dot.position.set(0, 2.25, 0.5);
    g.add(head, tip, dot);
    g.visible = false;
    return g;
  }

  private knownPoint(k: Knowledge): THREE.Vector3 {
    let y = elev(k.floor);
    if (k.surface) y += TOP[k.surface] ?? 2.5;
    else if (k.floor === 1 && k.room === "stairs1") y = THREE.MathUtils.clamp((26 - k.y) / (26 - 17.5), 0, 1) * ELEV2 + 3;
    else y += 3;
    return new THREE.Vector3(wx(k.x), y, wz(k.y));
  }

  private updatePin(sim: SimState, o: FrameOptions) {
    const k = o.knowledge;
    const on = !!k && !!o.itemId && this.floorShown(k.floor);
    this.pin.visible = on;
    this.pinLabel.show = on;
    for (const r of this.rings) r.visible = on;
    this.truthRing.visible = false;
    this.gapLine.visible = false;
    if (!on || !k || !o.itemId) return;
    const p = this.knownPoint(k);
    const bob = Math.sin(o.now / 260) * 0.25;
    this.pin.position.set(p.x, p.y + 0.4 + bob, p.z);
    this.pin.rotation.y = o.now / 900;
    const phase = (o.now % 1600) / 1600;
    this.rings.forEach((r, i) => {
      const t = (phase + i * 0.5) % 1;
      r.position.set(p.x, p.y + 0.06, p.z);
      r.scale.setScalar(0.6 + t * 3.2);
      (r.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.9;
    });
    this.pinLabel.pos.set(p.x, p.y + 3.6, p.z);
    this.pinLabel.el.textContent = `Recall: last seen ${formatClock(k.t)}`;

    if (o.showTruth) {
      const item = sim.items.find((i) => i.def.id === o.itemId);
      if (item && this.floorShown(item.floor)) {
        const t = this.itemPos(sim, item, new THREE.Vector3());
        this.truthRing.visible = true;
        this.truthRing.position.set(t.x, t.y + 0.05, t.z);
        this.truthRing.scale.setScalar(1 + Math.sin(o.now / 200) * 0.08);
        if (t.distanceTo(p) > 1.5) {
          const geo = this.gapLine.geometry;
          geo.setFromPoints([new THREE.Vector3(p.x, p.y + 0.1, p.z), new THREE.Vector3(t.x, t.y + 0.1, t.z)]);
          this.gapLine.computeLineDistances();
          this.gapLine.visible = true;
        }
      }
    }
  }

  /** For item builders. */
  material(hex: number, rough = 0.6, metal = 0): THREE.MeshStandardMaterial {
    return this.mat(hex, { rough, metal });
  }

  addBox(parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) {
    return this.box(parent, w, h, d, x, y, z, m);
  }
}

// ---------- Helpers ----------

const floorTargetY = (view: FloorView) => (view === "2" ? ELEV2 : view === "both" ? ELEV2 * 0.45 : 0);

/** CSS colours can be rgb()/hex; three understands both except with alpha. */
function cssColor(c: string): string {
  const m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i.exec(c);
  if (m) return `rgb(${Math.round(+m[1])}, ${Math.round(+m[2])}, ${Math.round(+m[3])})`;
  return /^#[0-9a-f]{3,8}$/i.test(c) ? c.slice(0, 7) : "#0071e3";
}

function hatchTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.fillRect(0, 0, 64, 64);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 10;
  for (let d = -64; d <= 128; d += 32) {
    ctx.beginPath();
    ctx.moveTo(d, 64);
    ctx.lineTo(d + 64, 0);
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** The floor boards of a room. Upstairs, the stairwell is left open. */
function floorRects(roomId: string, rects: Rect[]): Rect[] {
  if (roomId === "stairs2") return [{ x: 20, y: 16, w: 7, h: 1.5 }, { x: 20, y: 26, w: 7, h: 4 }];
  return rects;
}

interface WallSeg {
  horizontal: boolean;
  at: number;
  a: number;
  b: number;
  exterior: boolean;
}

/** Every wall on a floor: wherever two different rooms (or a room and outside)
 * meet, minus door openings. Shared walls come out once. */
export function wallSegments(floor: FloorId): WallSeg[] {
  const rooms = ROOMS.filter((r) => r.floor === floor);
  const doors = DOORS.filter((d) => d.floor === floor);
  const out: WallSeg[] = [];
  for (const horizontal of [true, false]) {
    const lines = new Set<number>();
    for (const room of rooms) for (const r of room.rects) for (const v of horizontal ? [r.y, r.y + r.h] : [r.x, r.x + r.w]) lines.add(v);
    for (const at of lines) {
      const cuts = new Set<number>();
      for (const room of rooms) {
        for (const r of room.rects) {
          const onLine = horizontal ? r.y === at || r.y + r.h === at : r.x === at || r.x + r.w === at;
          if (onLine) for (const v of horizontal ? [r.x, r.x + r.w] : [r.y, r.y + r.h]) cuts.add(v);
        }
      }
      const lineDoors = doors.filter((d) => (d.wall === "h") === horizontal && (horizontal ? d.y : d.x) === at);
      for (const d of lineDoors) {
        const c = horizontal ? d.x : d.y;
        cuts.add(c - d.width / 2);
        cuts.add(c + d.width / 2);
      }
      const sorted = [...cuts].sort((p, q) => p - q);
      let cur: WallSeg | null = null;
      for (let i = 0; i < sorted.length - 1; i++) {
        const a = sorted[i];
        const b = sorted[i + 1];
        if (b - a < 1e-3) continue;
        const mid = (a + b) / 2;
        const A = horizontal ? roomAt(floor, mid, at - 0.05) : roomAt(floor, at - 0.05, mid);
        const B = horizontal ? roomAt(floor, mid, at + 0.05) : roomAt(floor, at + 0.05, mid);
        const door = lineDoors.some((d) => Math.abs(mid - (horizontal ? d.x : d.y)) < d.width / 2);
        const wall = A?.id !== B?.id && !door;
        if (!wall) {
          cur = null;
          continue;
        }
        const exterior = !A || !B || !!A.outside !== !!B.outside;
        if (cur && cur.b === a && cur.exterior === exterior) cur.b = b;
        else {
          cur = { horizontal, at, a, b, exterior };
          out.push(cur);
        }
      }
    }
  }
  return out;
}

// ---------- Item models ----------

interface Look {
  model: string;
  size: [number, number, number];
  color: string;
  /** Longest side on screen, in feet. Real sizes would be invisible at house scale. */
  ft?: number;
}

const LOOKS: Record<string, Look> = {
  keys: { model: "keys", size: [0.09, 0.02, 0.06], color: "#c9a227" },
  wallet: { model: "wallet", size: [0.11, 0.025, 0.09], color: "#6b4226" },
  phone: { model: "phone", size: [0.075, 0.01, 0.15], color: "#3a3a3c" },
  glasses: { model: "glasses", size: [0.14, 0.045, 0.06], color: "#222222", ft: 1.3 },
  remote: { model: "remote control", size: [0.05, 0.022, 0.19], color: "#2c2c2e" },
  earbuds: { model: "airpods", size: [0.06, 0.03, 0.05], color: "#f5f5f7", ft: 0.9 },
  backpack: { model: "backpack", size: [0.3, 0.42, 0.18], color: "#e0483e", ft: 1.9 },
  laptop: { model: "laptop", size: [0.31, 0.016, 0.22], color: "#a1a1a6", ft: 1.6 },
  bottle: { model: "water bottle", size: [0.075, 0.26, 0.075], color: "#2fb4a8", ft: 1.4 },
  charger: { model: "charging cable", size: [0.12, 0.02, 0.12], color: "#f2f2f2" },
  passport: { model: "passport", size: [0.09, 0.01, 0.125], color: "#1f3a68" },
  sunglasses: { model: "sunglasses", size: [0.15, 0.045, 0.06], color: "#111111", ft: 1.3 },
  watch: { model: "watch", size: [0.04, 0.014, 0.05], color: "#ff6b6b", ft: 0.9 },
  tablet: { model: "tablet", size: [0.17, 0.008, 0.25], color: "#8e8e93", ft: 1.4 },
  book: { model: "book", size: [0.15, 0.035, 0.22], color: "#2e7d32" },
  folder: { model: "notebook", size: [0.23, 0.014, 0.3], color: "#1e88e5", ft: 1.4 },
  lunchbox: { model: "box", size: [0.24, 0.15, 0.18], color: "#8e44ad", ft: 1.3 },
  mug: { model: "mug", size: [0.12, 0.1, 0.085], color: "#e67e22", ft: 1 },
  umbrella: { model: "umbrella", size: [0.07, 0.07, 0.85], color: "#34495e", ft: 2.2 },
};

function itemModel(id: string, s: HouseScene): THREE.Object3D {
  const look = LOOKS[id];
  if (look) {
    const model = buildModel(look.model, "item", look.size, look.color);
    const scale = (look.ft ?? 1.2) / Math.max(...look.size);
    model.group.scale.setScalar(scale);
    return model.group;
  }
  const g = new THREE.Group();
  switch (id) {
    case "shoes": {
      const m = s.material(0x30b158, 0.8);
      const sole = s.material(0xf5f5f5, 0.9);
      for (const i of [-1, 1]) {
        s.addBox(g, 0.42, 0.12, 1.05, i * 0.26, 0, 0, sole);
        s.addBox(g, 0.4, 0.3, 0.95, i * 0.26, 0.12, 0, m);
        s.addBox(g, 0.4, 0.2, 0.45, i * 0.26, 0.42, -0.25, m);
      }
      break;
    }
    case "leash": {
      const m = s.material(0xd0312d, 0.6);
      const loop = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.07, 8, 24).rotateX(Math.PI / 2), m);
      loop.position.set(-0.2, 0.07, 0);
      const coil = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.06, 8, 24).rotateX(Math.PI / 2), m);
      coil.position.set(0.35, 0.07, 0.2);
      const clip = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.3), s.material(0xaeb3bd, 0.3, 0.8));
      clip.position.set(0.65, 0.06, 0.25);
      g.add(loop, coil, clip);
      break;
    }
    case "cap": {
      const m = s.material(0x1565c0, 0.8);
      const crown = new THREE.Mesh(new THREE.SphereGeometry(0.45, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), m);
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.05, 20, 1, false, -Math.PI / 2, Math.PI), m);
      brim.position.set(0, 0.02, 0.3);
      g.add(crown, brim);
      break;
    }
    case "controller": {
      const m = s.material(0x2c2c2e, 0.5);
      s.addBox(g, 0.9, 0.2, 0.45, 0, 0, 0, m);
      for (const i of [-1, 1]) {
        const grip = new THREE.Mesh(new THREE.SphereGeometry(0.25, 14, 10), m);
        grip.scale.set(1, 0.6, 1.2);
        grip.position.set(i * 0.42, 0.12, 0.12);
        g.add(grip);
      }
      const colors = [0xe74c3c, 0x2ecc71, 0x3498db, 0xf1c40f];
      colors.forEach((c, i) => s.addBox(g, 0.08, 0.06, 0.08, 0.22 + (i % 2) * 0.1, 0.2, -0.05 + Math.floor(i / 2) * 0.1, s.material(c, 0.4)));
      s.addBox(g, 0.18, 0.06, 0.06, -0.24, 0.2, 0, s.material(0x8e8e93, 0.5));
      break;
    }
    case "ball": {
      const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 1), s.material(0xf8f8f8, 0.6));
      ball.position.y = 0.5;
      g.add(ball);
      const spots = new THREE.Mesh(new THREE.DodecahedronGeometry(0.51, 0), new THREE.MeshStandardMaterial({ color: 0x222222, wireframe: true }));
      spots.position.y = 0.5;
      g.add(spots);
      break;
    }
    case "hairbrush": {
      const m = s.material(0xf48fb1, 0.5);
      s.addBox(g, 0.18, 0.1, 0.6, 0, 0, 0.35, m);
      s.addBox(g, 0.42, 0.12, 0.55, 0, 0, -0.25, m);
      s.addBox(g, 0.36, 0.12, 0.48, 0, 0.12, -0.25, s.material(0x333333, 0.9));
      break;
    }
    default: {
      s.addBox(g, 0.6, 0.3, 0.6, 0, 0, 0, s.material(0x9aa3b8));
    }
  }
  return g;
}
