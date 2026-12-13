/**
 * The house in 3D. Driven by the same SimState as the 2D plan: this file only
 * draws; it never changes the simulation.
 *
 * World units are feet, like the plan. Plan x -> world X, plan y -> world Z
 * (toward the street), up is Y. Floors sit at their real heights: 9 ft
 * ceilings, floor 2 at 10 ft. "Both floors" is a dollhouse cutaway: the
 * walls facing the camera are cut low so you can see in.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { buildModel, disposeTree, fade } from "@/lib/space/models";
import { fitNear } from "../depth";
import { FreeMove } from "../shared/free-move";
import {
  CAMERAS,
  CEILING,
  DOORS,
  FLOOR2_Y,
  FURNITURE,
  PLAN_H,
  PLAN_W,
  ROOMS,
  STAIR,
  inRect,
  roomAt,
  stairHeight,
  type Camera as HouseCamera,
  type FloorId,
} from "./house";
import { ITEMS, PEOPLE, formatClock, type Knowledge, type SimState } from "./sim";
import type { Palette } from "./draw";
import { ExtraViews, type Pose } from "../shared/extra-views";
import { Kit } from "./kit3d";
import { SIDES, SIDE_NORMAL, buildFloor, buildRoof, buildSite, buildStairs, makeMaterials, wx, wz, type FloorBuild } from "./build3d";
import { TOP } from "./furniture3d";
import { buildDog, buildPerson, pose, type Rig } from "./figures3d";

export type FloorView = "1" | "2" | "both";
export type Preset = "dollhouse" | "top";

const CAM_H = 8.3;
const M2FT = 3.281;
/** Small things are drawn a little larger than life so they read at house scale. */
const ITEM_SCALE = 1.5;
/** Extra size when hovered or searched for. */
const ITEM_BUMP = 1.8;

const elev = (floor: FloorId) => (floor === 2 ? FLOOR2_Y : 0);
/** How far a house camera looks down for each foot ahead. */
const LENS_TILT = 0.42;
/** Furniture that reaches up to the cameras. */
const TALL = FURNITURE.filter((f) => f.id === "fridge");
const WATCHED = new Set(CAMERAS.flatMap((c) => c.rooms));

// ---------- Labels ----------

interface Label {
  el: HTMLDivElement;
  pos: THREE.Vector3;
  floor: FloorId | 0;
  show: boolean;
  /** Higher wins when tags overlap. */
  priority: number;
  /** Never hidden behind walls (the search pin, the hover tag). */
  always?: boolean;
  occluded: boolean;
  w: number;
  h: number;
  text: string;
}

interface Figure {
  id: string;
  rig: Rig;
  box: THREE.LineSegments;
  label: Label;
  phase: number;
  last: THREE.Vector3;
  heading: number;
  faded: boolean;
}

interface ItemView {
  id: string;
  root: THREE.Group;
  model: THREE.Object3D;
  dot: THREE.Mesh;
  hit: THREE.Mesh;
  floor: FloorId;
}

interface FloorParts extends FloorBuild {
  group: THREE.Group;
  cams: THREE.Group;
  cones: THREE.Object3D[];
  /** Shown only through a house camera: the ceiling, and unwatched rooms' doors closed. */
  closed: THREE.Group;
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
  readonly free: FreeMove;
  /** The standard view on show, until someone moves the camera. */
  private framed: Preset | null = null;
  /** Which walls the shadows were last drawn with. */
  private shadowKey = "";
  private kit = new Kit();
  private figKit = new Kit();
  private floors: Record<FloorId, FloorParts>;
  private stairs: THREE.Group;
  private roof: THREE.Group;
  private lawn: THREE.MeshStandardMaterial;
  private envMap: THREE.Texture;
  private themed: { mat: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial | THREE.LineBasicMaterial | THREE.LineDashedMaterial; key: "accent" | "danger" | "warning" }[] = [];
  private occluders: THREE.Mesh[] = [];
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
  private roofOn = false;
  private showCones = true;
  private hovered: string | null = null;
  private pointer: { x: number; y: number } | null = null;
  private down: { x: number; y: number } | null = null;
  private raycaster = new THREE.Raycaster();
  private occRay = new THREE.Raycaster();
  private flight: { t0: number; fromPos: THREE.Vector3; fromTarget: THREE.Vector3; toPos: THREE.Vector3; toTarget: THREE.Vector3 } | null = null;
  private onscreen = true;
  private size = { w: 1, h: 1 };
  private io: IntersectionObserver;
  private ro: ResizeObserver;
  private disposed = false;
  private frameNo = 0;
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
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    const canvas = this.renderer.domElement;
    canvas.className = "block h-full w-full touch-none";
    canvas.setAttribute("aria-label", "3D view of the house");
    container.appendChild(canvas);

    this.layer = document.createElement("div");
    this.layer.className = "pointer-events-none absolute inset-0 overflow-hidden";
    container.appendChild(this.layer);

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.5, 700);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.minDistance = 5;
    this.controls.maxDistance = 190;
    this.controls.maxPolarAngle = THREE.MathUtils.degToRad(84);
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener("start", () => {
      this.flight = null;
      this.framed = null;
    });
    this.views = new ExtraViews(this.renderer, this.scene, {
      fov: this.camera.fov,
      near: 0.3,
      far: this.camera.far,
      minDistance: this.controls.minDistance,
      maxDistance: this.controls.maxDistance,
      maxPolarAngle: this.controls.maxPolarAngle,
      pose: (angle, aspect) => this.stand(angle, aspect),
      before: (camera, angle) => this.setStage(camera, angle),
    });
    this.free = new FreeMove(this.camera, this.controls, {
      speed: 12,
      center: () => new THREE.Vector3(0, FLOOR2_Y, 0),
      radius: () => Math.hypot(PLAN_W, PLAN_H) / 2,
      floor: 1,
      onTake: () => {
        this.flight = null;
        this.framed = null;
      },
      onOff: () => this.preset("dollhouse"),
    });
    this.controls.addEventListener("change", () => {
      if (this.free.active) return;
      const t = this.controls.target;
      t.x = THREE.MathUtils.clamp(t.x, -PLAN_W / 2 - 8, PLAN_W / 2 + 8);
      t.z = THREE.MathUtils.clamp(t.z, -PLAN_H / 2 - 8, PLAN_H / 2 + 8);
      t.y = THREE.MathUtils.clamp(t.y, -2, FLOOR2_Y + 12);
    });

    this.buildLights();
    // A procedural studio environment, so metal, glass and mirrors have something to reflect.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.envMap = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    this.scene.environment = this.envMap;
    this.scene.environmentIntensity = 0.45;
    const M = makeMaterials(this.kit);
    this.lawn = new THREE.MeshStandardMaterial({ roughness: 1 });
    const { site, ground } = buildSite(this.kit, M, this.lawn);
    this.scene.add(ground, site);

    const mk = (floor: FloorId): FloorParts => {
      const b = buildFloor(this.kit, M, floor);
      const group = new THREE.Group();
      group.position.y = elev(floor);
      const cams = new THREE.Group();
      const closed = this.buildClosed(floor, M.ceiling, M.door);
      group.add(b.base, b.interior, b.labels, cams, closed);
      for (const s of SIDES) group.add(b.sides[s].full, b.sides[s].cut);
      this.scene.add(group);
      return { ...b, group, cams, cones: [], closed };
    };
    this.floors = { 1: mk(1), 2: mk(2) };
    this.stairs = buildStairs(this.kit, M);
    this.scene.add(this.stairs);
    this.roof = buildRoof(this.kit, M);
    this.scene.add(this.roof);
    this.kit.disposeGeometries();
    this.scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o.userData.occluder) this.occluders.push(o as THREE.Mesh);
    });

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
      new THREE.RingGeometry(0.6, 0.8, 36).rotateX(-Math.PI / 2),
      this.themedBasic("warning", { transparent: true, opacity: 0.95, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.scene.add(this.truthRing);
    const dashMat = new THREE.LineDashedMaterial({ dashSize: 0.8, gapSize: 0.5, transparent: true, opacity: 0.9 });
    this.themed.push({ mat: dashMat, key: "warning" });
    this.gapLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]), dashMat);
    this.gapLine.frustumCulled = false;
    this.scene.add(this.gapLine);

    this.pinLabel = this.addLabel("", 0, "rounded-md bg-danger px-1.5 py-0.5 text-[11px] font-semibold text-white shadow-sm", 100, true);
    this.hoverLabel = this.addLabel("", 0, "rounded-md bg-fg px-1.5 py-0.5 text-[12px] font-medium text-bg shadow", 90, true);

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
    if (changed && this.framed) this.preset(this.framed);
    // Follow the shown floor up or down, unless we're already flying to a search result.
    else if (changed && !this.flight) {
      const dy = floorTargetY(view) - this.controls.target.y;
      this.flyTo(this.controls.target.clone().setY(this.controls.target.y + dy), this.camera.position.clone().setY(this.camera.position.y + dy), true);
    }
  }

  /** Put the roof on (a whole-house exterior look) or take it off. */
  setRoof(on: boolean) {
    this.roofOn = on;
  }

  setCones(on: boolean) {
    this.showCones = on;
  }

  /** Move the camera to a standard view of what's shown. */
  preset(p: Preset, animate = true) {
    const { pos, target } = this.standard(p, this.size.w / Math.max(1, this.size.h));
    this.framed = p;
    this.flyTo(target, pos, animate);
  }

  private standard(angle: string, aspect: number): Pose {
    const both = this.view === "both";
    const target = new THREE.Vector3(1, floorTargetY(this.view), 1);
    const dir = {
      top: [0, 1, 0.0001],
      front: [0, 0.55, 1],
      back: [0, 0.55, -1],
      left: [-1, 0.55, 0],
      right: [1, 0.55, 0],
    }[angle] ?? (both ? [0.5, 0.9, 1] : [0.4, 1.3, 1]);
    const dist = (both ? 82 : 70) * Math.max(1, 1.45 / aspect);
    return { target, pos: target.clone().add(new THREE.Vector3(...dir).normalize().multiplyScalar(dist)) };
  }

  /** Where an extra view stands. */
  private stand(angle: string, aspect: number): Pose | null {
    const [kind, id] = angle.split(":");
    if (kind === "cam") {
      const c = CAMERAS.find((x) => x.id === id);
      if (!c) return null;
      // Just in front of the housing, and clear of the cabinet over the fridge.
      let d = 0.7;
      while (d < 4 && TALL.some((f) => f.floor === c.floor && inRect(f.rect, c.x + Math.cos(c.dir) * (d - 0.4), c.y + Math.sin(c.dir) * (d - 0.4)))) d += 0.1;
      const pos = new THREE.Vector3(wx(c.x + Math.cos(c.dir) * d), elev(c.floor) + CAM_H - 0.2, wz(c.y + Math.sin(c.dir) * d));
      const target = pos.clone().add(new THREE.Vector3(Math.cos(c.dir), -LENS_TILT, Math.sin(c.dir)));
      // The plan's field of view is side to side; the 3D camera wants top to bottom.
      const fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(c.fov / 2) / aspect));
      return { pos, target, fov: Math.min(fov, 90), locked: true };
    }
    if (kind === "person") {
      const f = this.people.find((x) => x.id === id);
      // On a hidden floor: show the house until they're back.
      if (!f?.rig.root.userData.shown) return { ...this.standard("dollhouse", aspect), locked: true };
      const target = f.rig.root.position.clone();
      target.y += 2.5;
      // Steep enough to see over the room's walls.
      const back = THREE.MathUtils.clamp(1 / aspect, 1, 1.6);
      return { target, pos: target.clone().add(new THREE.Vector3(0, 23 * back, 10 * back)), locked: true };
    }
    return this.standard(angle, aspect);
  }

  /** Frame Recall's last-known spot for a searched item. */
  focus(k: Knowledge) {
    this.framed = null;
    const target = this.knownPoint(k);
    const offset = this.camera.position.clone().sub(this.controls.target);
    // Keep the user's viewing direction, but look down enough to see past walls.
    offset.y = Math.max(offset.y, 0.85 * offset.length());
    offset.normalize().multiplyScalar(30 * Math.max(1, 1.3 / (this.size.w / Math.max(1, this.size.h))));
    this.flyTo(target, target.clone().add(offset), true);
  }

  setTheme(p: Palette) {
    const dark = p.dark;
    this.renderer.setClearColor(new THREE.Color(cssColor(p.surface || (dark ? "#1c1c1e" : "#ffffff"))));
    this.lawn.color.setHex(dark ? 0x59605a : 0xffffff);
    for (const t of this.themed) t.mat.color.set(cssColor(p[t.key]));
  }

  frame(sim: SimState, o: FrameOptions) {
    if (this.disposed || !this.onscreen || this.size.w < 2) return;
    const now = o.now;
    this.frameNo++;
    if (this.flight) {
      const f = this.flight;
      const t = Math.min(1, (now - f.t0) / 900);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.camera.position.lerpVectors(f.fromPos, f.toPos, e);
      this.controls.target.lerpVectors(f.fromTarget, f.toTarget, e);
      if (t >= 1) this.flight = null;
    }
    this.free.update();
    this.controls.update();
    this.free.limit();
    fitNear(this.camera, this.free.depthTarget(), 0.5);

    this.updatePeople(sim, now);
    this.updateItems(sim, o);
    this.updatePin(sim, o);
    this.updateHover();
    for (const o of this.movers()) o.userData.shown = o.visible;
    this.views.render();
    this.setStage(this.camera);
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
    this.free.dispose();
    this.controls.dispose();
    this.views.dispose();
    disposeTree(this.scene);
    this.kit.dispose();
    this.figKit.dispose();
    this.envMap.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
    this.layer.remove();
  }

  // ---------- Visibility ----------

  /** Things that move about, each on some floor. */
  private movers(): THREE.Object3D[] {
    return [...this.people.map((f) => f.rig.root), ...this.items.map((i) => i.root), this.pin, this.truthRing, this.gapLine, ...this.rings];
  }

  /**
   * Show the parts of the house that suit the viewer, right before drawing it:
   * - from outside, the exterior walls facing the camera are cut low so you look in;
   * - following someone downstairs, the upper floor is lifted off;
   * - through a house camera the house is closed: full walls, ceilings, and the
   *   doors of unwatched rooms shut, so no bedroom or bathroom is ever in its picture.
   */
  private setStage(camera: THREE.Camera, angle = "") {
    const [kind, id] = angle.split(":");
    const lens = kind === "cam";
    const person = kind === "person" ? this.people.find((x) => x.id === id)?.rig.root : undefined;
    const lift = this.view === "both" && !!person?.userData.shown && person.position.y < FLOOR2_Y * 0.6;
    const v: FloorView = lift ? "1" : this.view;
    const f1 = this.floors[1];
    const f2 = this.floors[2];
    const roof = this.roofOn && v === "both" && !person;
    f2.group.visible = v !== "1";
    // Floor 2 alone still sits on the ground floor's shell (and the stairs).
    const inside1 = v !== "2";
    f1.interior.visible = inside1;
    f1.labels.visible = inside1 && !lens;
    f2.labels.visible = !lens;
    f1.cams.visible = inside1;
    this.roof.visible = roof;
    for (const f of [f1, f2]) {
      f.closed.visible = lens;
      for (const c of f.cones) c.visible = this.showCones && !lens;
    }
    for (const o of this.movers()) o.visible = !!o.userData.shown && (!lift || o.position.y < FLOOR2_Y * 0.8);

    // Cut the exterior walls that face the camera.
    const d = camera.getWorldDirection(this.tmp).negate();
    const horiz = Math.hypot(d.x, d.z) || 1;
    const steep = d.y > 0.97;
    let key = `${v}${roof}${lens}`;
    for (const floor of [1, 2] as FloorId[]) {
      const f = this.floors[floor];
      // The lower floor under a shown upper floor keeps its full shell in "Floor 2".
      const noCut = lens || roof || (floor === 1 && v === "2");
      for (const s of SIDES) {
        const [nx, nz] = SIDE_NORMAL[s];
        const cut = !noCut && !steep && (nx * d.x + nz * d.z) / horiz > 0.3;
        f.sides[s].full.visible = !cut;
        f.sides[s].cut.visible = cut;
        key += cut ? 1 : 0;
      }
    }
    // Other walls, other shadows; views with the same walls share them.
    if (key !== this.shadowKey) this.renderer.shadowMap.needsUpdate = true;
    this.shadowKey = key;
  }

  /** The ceiling, and a closed door in every doorway from a watched room to an unwatched one. */
  private buildClosed(floor: FloorId, ceiling: THREE.Material, door: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    const k = this.figKit;
    for (const r of ROOMS.filter((x) => x.floor === floor && !x.outside && x.id !== "stairs1").flatMap((x) => x.rects)) {
      k.box(g, r.w, 0.05, r.h, wx(r.x + r.w / 2), CEILING - 0.06, wz(r.y + r.h / 2), ceiling);
    }
    for (const d of DOORS) {
      if (d.floor !== floor || d.open || d.exterior || WATCHED.has(d.a) === WATCHED.has(d.b)) continue;
      const h = d.wall === "h";
      k.box(g, h ? d.width : 0.14, CEILING - 1.5, h ? 0.14 : d.width, wx(d.x), 0, wz(d.y), door);
    }
    g.traverse((o) => (o.castShadow = false));
    g.visible = false;
    return g;
  }

  private floorShown(floor: FloorId): boolean {
    return this.view === "both" || this.view === String(floor);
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
      this.setText(this.hoverLabel, view.root.userData.name as string);
      this.hoverLabel.pos.copy(view.root.position).y += 1.3;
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

  private addLabel(text: string, floor: FloorId | 0, className: string, priority: number, always = false): Label {
    const el = document.createElement("div");
    el.className = `absolute top-0 left-0 whitespace-nowrap will-change-transform ${className}`;
    el.textContent = text;
    el.style.display = "none";
    this.layer.appendChild(el);
    const label: Label = { el, pos: new THREE.Vector3(), floor, show: true, priority, always, occluded: false, w: 0, h: 0, text };
    this.labels.push(label);
    return label;
  }

  private setText(l: Label, text: string) {
    if (l.text === text) return;
    l.text = text;
    l.el.textContent = text;
    l.w = 0;
  }

  private shownDeep(o: THREE.Object3D): boolean {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
    return true;
  }

  /** Every few frames: is a wall, floor or roof between the camera and the tag? */
  private updateOcclusion() {
    const occ = this.occluders.filter((m) => this.shownDeep(m));
    const eye = this.camera.position;
    for (const l of this.labels) {
      if (!l.show || l.always) {
        l.occluded = false;
        continue;
      }
      const dir = this.tmp.copy(l.pos).sub(eye);
      const dist = dir.length();
      this.occRay.set(eye, dir.normalize());
      this.occRay.far = dist - 0.4;
      l.occluded = this.occRay.intersectObjects(occ, false).length > 0;
    }
  }

  private placeLabels() {
    const { w, h } = this.size;
    if (this.frameNo % 4 === 0) this.updateOcclusion();
    const placed: [number, number, number, number][] = [];
    const order = [...this.labels].sort((a, b) => b.priority - a.priority);
    for (const l of order) {
      let show = l.show && !l.occluded && (l.floor === 0 || this.floorShown(l.floor));
      let x = 0;
      let y = 0;
      if (show) {
        this.tmp.copy(l.pos).project(this.camera);
        show = this.tmp.z < 1 && Math.abs(this.tmp.x) < 1.1 && Math.abs(this.tmp.y) < 1.1;
        x = (this.tmp.x * 0.5 + 0.5) * w;
        y = (-this.tmp.y * 0.5 + 0.5) * h;
      }
      if (show) {
        if (!l.w) {
          l.el.style.display = "";
          l.w = l.el.offsetWidth;
          l.h = l.el.offsetHeight;
        }
        // De-overlap: nudge up past tags already placed, or give up.
        let tries = 0;
        for (;;) {
          const r: [number, number, number, number] = [x - l.w / 2, y - l.h, x + l.w / 2, y];
          const hit = placed.find((p) => r[0] < p[2] && r[2] > p[0] && r[1] < p[3] && r[3] > p[1]);
          if (!hit) {
            placed.push(r);
            break;
          }
          if (++tries > 3) {
            show = false;
            break;
          }
          y = hit[1] - 2;
        }
      }
      if (show) l.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      const display = show ? "" : "none";
      if (l.el.style.display !== display) l.el.style.display = display;
    }
  }

  // ---------- Materials ----------

  private themedBasic(key: "accent" | "danger" | "warning", opts: THREE.MeshBasicMaterialParameters = {}) {
    const m = new THREE.MeshBasicMaterial(opts);
    this.themed.push({ mat: m, key });
    return m;
  }

  // ---------- Lights ----------

  private buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xe3ecf7, 0x8a7f6c, 0.9));
    const sun = new THREE.DirectionalLight(0xfff3e2, 2.6);
    sun.position.set(-38, 80, 46);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const s = sun.shadow.camera;
    s.left = -48;
    s.right = 48;
    s.top = 42;
    s.bottom = -42;
    s.near = 10;
    s.far = 220;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.05;
    sun.shadow.radius = 3;
    this.scene.add(sun);
    // a soft fill from the other side so walls in shade aren't flat
    const fill = new THREE.DirectionalLight(0xdde6f2, 0.55);
    fill.position.set(40, 30, -30);
    this.scene.add(fill);
  }

  // ---------- Cameras (CCTV) ----------

  private buildCamera(cam: HouseCamera) {
    const parts = this.floors[cam.floor];
    const g = parts.cams;
    const k = this.figKit;
    const body = new THREE.Group();
    body.position.set(wx(cam.x), CAM_H, wz(cam.y));
    body.rotation.y = -cam.dir;
    const housing = k.mat(0xf4f4f2, { rough: 0.35 });
    const dark = k.mat(0x1c1c1e, { rough: 0.3 });
    const accent = new THREE.MeshStandardMaterial({ color: 0x0071e3, roughness: 0.4 });
    this.themed.push({ mat: accent, key: "accent" });
    const tilt = new THREE.Group();
    tilt.rotation.z = -0.4;
    body.add(tilt);
    k.rbox(tilt, 0.75, 0.38, 0.4, 0.1, 0.05, -0.19, 0, housing);
    const lens = k.cyl(tilt, 0.13, 0.15, 0.1, 0.45, -0.05, 0, dark, 16);
    lens.rotation.z = Math.PI / 2;
    lens.position.set(0.45, 0, 0);
    k.box(tilt, 0.16, 0.04, 0.42, 0.1, 0.19, 0, accent);
    k.box(body, 0.1, 0.5, 0.1, -0.3, 0, 0, housing);
    k.box(body, 0.35, 0.35, 0.06, -0.35, 0.25, 0, housing);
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
        pos.push(wx(cam.x + ends[i].x * t), 0.04, wz(cam.y + ends[i].y * t));
        col.push(1, 1, 1, 0.32 * (1 - 0.75 * t));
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
      shellPos.push(wx(cam.x + ends[i].x), 0.04, wz(cam.y + ends[i].y));
      shellPos.push(wx(cam.x + ends[i + 1].x), 0.04, wz(cam.y + ends[i + 1].y));
    }
    const shellGeo = new THREE.BufferGeometry();
    shellGeo.setAttribute("position", new THREE.Float32BufferAttribute(shellPos, 3));
    const shell = new THREE.Mesh(shellGeo, this.themedBasic("accent", { transparent: true, opacity: 0.05, depthWrite: false, side: THREE.DoubleSide }));
    shell.renderOrder = 2;
    const edgeMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.45 });
    this.themed.push({ mat: edgeMat, key: "accent" });
    const edges = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([
        lensPt, new THREE.Vector3(wx(cam.x + ends[0].x), 0.04, wz(cam.y + ends[0].y)),
        lensPt, new THREE.Vector3(wx(cam.x + ends[rays].x), 0.04, wz(cam.y + ends[rays].y)),
      ]),
      edgeMat,
    );
    for (const o of [fan, shell, edges]) {
      g.add(o);
      parts.cones.push(o);
    }
    const label = this.addLabel(cam.name, cam.floor, "rounded bg-accent px-1 py-px text-[10px] font-semibold text-white", 10);
    label.pos.set(wx(cam.x), elev(cam.floor) + CAM_H + 0.8, wz(cam.y));
  }

  // ---------- People ----------

  private buildPeople() {
    for (const p of PEOPLE) {
      const rig = p.kind === "dog" ? buildDog(this.figKit, p.color) : buildPerson(this.figKit, p.id, p.color);
      const bh = rig.height + 0.4;
      const bw = rig.dog ? 1.6 : rig.height * 0.42;
      const bd = rig.dog ? 3.4 : rig.height * 0.3;
      const boxGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(bw, bh, bd));
      boxGeo.translate(0, bh / 2, 0);
      const box = new THREE.LineSegments(boxGeo, new THREE.LineBasicMaterial({ color: p.color, transparent: true, opacity: 0.9 }));
      rig.body.add(box);
      const label = this.addLabel(p.name, 0, "rounded px-1 py-px text-[11px] font-semibold text-white shadow-sm", 50);
      label.el.style.background = p.color;
      this.scene.add(rig.root);
      this.people.push({ id: p.id, rig, box, label, phase: 0, last: new THREE.Vector3(), heading: 0, faded: false });
    }
  }

  /** Where someone stands in the world, lifted by the stairs while on them. */
  private standAt(floor: FloorId, x: number, y: number, out: THREE.Vector3): THREE.Vector3 {
    let h = elev(floor);
    if (floor === 1 && x >= STAIR.x - 0.05 && x <= STAIR.x + STAIR.w + 0.05) h = stairHeight(y);
    return out.set(wx(x), h, wz(y));
  }

  private updatePeople(sim: SimState, now: number) {
    for (const p of sim.people) {
      const f = this.people.find((x) => x.id === p.def.id);
      if (!f) continue;
      const pos = this.standAt(p.floor, p.x, p.y, this.tmp);
      // On the stairs you belong to whichever floor is shown.
      const onStairs = pos.y > 0.05 && pos.y < FLOOR2_Y - 0.05;
      const shown = onStairs || (this.floorShown(p.floor) && !(p.floor === 1 && this.view === "2"));
      f.rig.root.visible = shown;
      const moved = Math.hypot(pos.x - f.last.x, pos.z - f.last.z);
      if (moved > 0.001 && moved < 5) {
        const target = Math.atan2(pos.x - f.last.x, pos.z - f.last.z);
        let diff = target - f.heading;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        f.heading += diff * 0.25;
        f.phase += moved * (f.rig.dog ? 1.6 : 2.2) * (5.5 / f.rig.height);
      }
      f.last.copy(pos);
      f.rig.root.position.copy(pos);
      f.rig.root.rotation.y = f.heading;
      pose(f.rig, f.phase, p.path.length > 0, now);
      f.box.visible = p.visible;
      f.label.show = shown && p.visible;
      f.label.pos.set(pos.x, pos.y + f.rig.height + 0.7, pos.z);
      const fadeIt = !p.visible;
      if (fadeIt !== f.faded) {
        f.faded = fadeIt;
        fade(f.rig.materials, fadeIt ? 0.6 : 1);
      }
    }
  }

  // ---------- Items ----------

  private buildItems() {
    const hitGeo = new THREE.SphereGeometry(0.75, 10, 8);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    const dotGeo = new THREE.RingGeometry(0.28, 0.42, 24).rotateX(-Math.PI / 2);
    const dotMat = this.themedBasic("warning", { transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4 });
    for (const def of ITEMS) {
      const root = new THREE.Group();
      root.userData.name = def.name;
      const model = new THREE.Group();
      model.add(itemModel(def.id, this.figKit));
      model.traverse((o) => (o.castShadow = true));
      root.add(model);
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.position.y = 0.02;
      dot.renderOrder = 3;
      root.add(dot);
      const hit = new THREE.Mesh(hitGeo, hitMat);
      hit.position.y = 0.3;
      hit.userData.itemId = def.id;
      root.add(hit);
      this.scene.add(root);
      this.items.push({ id: def.id, root, model, dot, hit, floor: 1 });
    }
  }

  private itemPos(sim: SimState, item: SimState["items"][number], out: THREE.Vector3): THREE.Vector3 {
    if (item.carriedBy) {
      const p = sim.people.find((x) => x.def.id === item.carriedBy);
      if (p) {
        this.standAt(p.floor, p.x, p.y, out);
        const f = this.people.find((x) => x.id === p.def.id);
        const h = (f?.rig.height ?? 5) * 0.42;
        const side = f ? f.heading + Math.PI / 2 : 0;
        return out.set(out.x + Math.sin(side) * 0.75, out.y + h, out.z + Math.cos(side) * 0.75);
      }
    }
    let { x, y } = item;
    if (item.surface === "sofa") {
      y = THREE.MathUtils.clamp(y, 26.9, 28.3);
      x = THREE.MathUtils.clamp(x, 37, 49);
    }
    if (item.surface === "armchair") x = Math.max(x, 30.1);
    const top = item.surface ? (TOP[item.surface] ?? 2.5) : 0;
    return out.set(wx(x), elev(item.floor) + top, wz(y));
  }

  private updateItems(sim: SimState, o: FrameOptions) {
    for (const item of sim.items) {
      const v = this.items.find((x) => x.id === item.def.id);
      if (!v) continue;
      v.floor = item.floor;
      v.root.visible = o.showTruth && (this.floorShown(item.floor) || !!item.carriedBy);
      this.itemPos(sim, item, v.root.position);
      const lift = this.hovered === v.id || o.itemId === v.id ? ITEM_BUMP : 1;
      v.model.scale.setScalar(lift);
      v.dot.visible = !item.carriedBy;
    }
  }

  // ---------- Search marker ----------

  private buildPin(): THREE.Group {
    const g = new THREE.Group();
    const m = new THREE.MeshStandardMaterial({ roughness: 0.35, emissiveIntensity: 0.55 });
    this.themed.push({ mat: m, key: "danger" });
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 16), m);
    head.position.y = 2.0;
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.34, 1.4, 20).rotateX(Math.PI), m);
    tip.position.y = 1.1;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    dot.position.set(0, 2.05, 0.42);
    g.add(head, tip, dot);
    g.visible = false;
    return g;
  }

  private knownPoint(k: Knowledge): THREE.Vector3 {
    const p = this.standAt(k.floor, k.x, k.y, new THREE.Vector3());
    if (k.surface) p.y = elev(k.floor) + (TOP[k.surface] ?? 2.5);
    else p.y += 3;
    return p;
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
    const bob = Math.sin(o.now / 260) * 0.2;
    this.pin.position.set(p.x, p.y + 0.5 + bob, p.z);
    this.pin.rotation.y = o.now / 900;
    const phase = (o.now % 1600) / 1600;
    this.rings.forEach((r, i) => {
      const t = (phase + i * 0.5) % 1;
      r.position.set(p.x, p.y + 0.05, p.z);
      r.scale.setScalar(0.5 + t * 2.6);
      (r.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.9;
    });
    this.pinLabel.pos.set(p.x, p.y + 3.4, p.z);
    this.setText(this.pinLabel, `Last seen ${formatClock(k.t)}`);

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
}

// ---------- Helpers ----------

const floorTargetY = (view: FloorView) => (view === "2" ? FLOOR2_Y + 2 : view === "both" ? 7 : 2);

/** CSS colours can be rgb()/hex; three understands both except with alpha. */
function cssColor(c: string): string {
  const m = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i.exec(c);
  if (m) return `rgb(${Math.round(+m[1])}, ${Math.round(+m[2])}, ${Math.round(+m[3])})`;
  return /^#[0-9a-f]{3,8}$/i.test(c) ? c.slice(0, 7) : "#0071e3";
}

// ---------- Item models ----------

interface Look {
  model: string;
  size: [number, number, number];
  color: string;
}

const LOOKS: Record<string, Look> = {
  keys: { model: "keys", size: [0.09, 0.02, 0.06], color: "#c9a227" },
  wallet: { model: "wallet", size: [0.11, 0.025, 0.09], color: "#6b4226" },
  phone: { model: "phone", size: [0.075, 0.01, 0.15], color: "#3a3a3c" },
  glasses: { model: "glasses", size: [0.14, 0.045, 0.06], color: "#222222" },
  remote: { model: "remote control", size: [0.05, 0.022, 0.19], color: "#2c2c2e" },
  earbuds: { model: "airpods", size: [0.06, 0.03, 0.05], color: "#f5f5f7" },
  backpack: { model: "backpack", size: [0.3, 0.42, 0.18], color: "#e0483e" },
  laptop: { model: "laptop", size: [0.31, 0.016, 0.22], color: "#a1a1a6" },
  bottle: { model: "water bottle", size: [0.075, 0.26, 0.075], color: "#2fb4a8" },
  charger: { model: "charging cable", size: [0.12, 0.02, 0.12], color: "#f2f2f2" },
  passport: { model: "passport", size: [0.09, 0.01, 0.125], color: "#1f3a68" },
  sunglasses: { model: "sunglasses", size: [0.15, 0.045, 0.06], color: "#111111" },
  watch: { model: "watch", size: [0.04, 0.014, 0.05], color: "#ff6b6b" },
  tablet: { model: "tablet", size: [0.17, 0.008, 0.25], color: "#8e8e93" },
  book: { model: "book", size: [0.15, 0.035, 0.22], color: "#2e7d32" },
  folder: { model: "notebook", size: [0.23, 0.014, 0.3], color: "#1e88e5" },
  lunchbox: { model: "box", size: [0.24, 0.15, 0.18], color: "#8e44ad" },
  mug: { model: "mug", size: [0.12, 0.1, 0.085], color: "#e67e22" },
  umbrella: { model: "umbrella", size: [0.07, 0.07, 0.85], color: "#34495e" },
};

/** An item at real size (a touch larger, see ITEM_SCALE). */
function itemModel(id: string, kit: Kit): THREE.Object3D {
  const look = LOOKS[id];
  if (look) {
    const model = buildModel(look.model, "item", look.size, look.color);
    // Small things get the boost; a backpack or umbrella is already easy to see.
    const big = Math.max(...look.size);
    model.group.scale.setScalar(M2FT * THREE.MathUtils.clamp(ITEM_SCALE - (big - 0.15) * 3.5, 1, ITEM_SCALE));
    return model.group;
  }
  const s = {
    material: (hex: number, rough = 0.6, metal = 0) => kit.mat(hex, { rough, metal }),
    addBox: (p: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => kit.box(p, w, h, d, x, y, z, m),
  };
  const outer = new THREE.Group();
  const g = new THREE.Group();
  // These are modelled about a foot across; real ones are about half that.
  const real: Record<string, number> = { shoes: 0.62, leash: 0.6, cap: 0.65, controller: 0.55, ball: 0.72, hairbrush: 0.6 };
  g.scale.setScalar((real[id] ?? 0.6) * ITEM_SCALE * 0.8);
  outer.add(g);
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
  return outer;
}
