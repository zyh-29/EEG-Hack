/**
 * The warehouse in 3D. Reads the sim every frame, never changes it.
 * The engine owns the animation loop and calls frame(); this class owns the
 * WebGL renderer, the orbit camera and the HTML labels on top.
 *
 * Sim (x, y) metres map to three.js (x - FLOOR_W/2, height, y - FLOOR_H/2).
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { ExtraViews, type Pose } from "../shared/extra-views";
import { BAY_W, DOCKS, FLOOR_H, FLOOR_W, PACK_Y, SKUS, type Camera } from "./catalog";
import {
  buildCameraMount,
  buildForklift,
  buildPerson,
  buildTruck,
  chevronTexture,
  cssColor,
  disposeTree,
  FLOOR_MARGIN,
  paintFloor,
  TRAILER_L,
  type ForkliftModel,
  type PersonModel,
  type TruckModel,
} from "./models3d";
import { readPalette, type Palette } from "./render";
import { seenByCamera, stockStatus, type Agent, type Pt, type SimState } from "./sim";
import { darkQuery, type DarkQuery } from "@/lib/theme";

export type Preset = "overview" | "iso";

/** Angles for the extra views besides the cameras, which are "cam:<id>". */
export const ANGLES = [
  { value: "overview", label: "Overview" },
  { value: "iso", label: "Isometric" },
  { value: "corner", label: "Opposite corner" },
  { value: "receiving", label: "Receiving docks" },
  { value: "shipping", label: "Shipping docks" },
  { value: "forklift", label: "Follow a forklift" },
  { value: "person", label: "Follow a picker" },
];

export interface Overlay3D {
  selectedSku: number | null;
  route: Pt[] | null;
  showCones: boolean;
  showHidden: boolean;
}

const wx = (x: number) => x - FLOOR_W / 2;
const wz = (y: number) => y - FLOOR_H / 2;

/* Rack dimensions (metres) */
const R_LEVEL = 1.15;
const R_HEIGHT = 4.7;
const P_LEVEL = 0.75;
const P_HEIGHT = 2.4;
const WALL_H = 3.4;
const DOOR_H = 2.9;
const CAM_H = 5.6;

const FOV = 40;
const MAX_DISTANCE = 170;
const MAX_POLAR = Math.PI * 0.47;

/** A standing view of the whole floor; steps back when the picture is tall and narrow. */
function floorPose(angle: "overview" | "iso" | "corner", aspect: number): Pose {
  const target = new THREE.Vector3(angle === "overview" ? 0 : angle === "iso" ? 1 : -1, 0, 1);
  const pos =
    angle === "overview" ? new THREE.Vector3(0, 54, 22) : angle === "iso" ? new THREE.Vector3(-30, 38, 41) : new THREE.Vector3(30, 38, -39);
  pos.sub(target).multiplyScalar(Math.max(1, 1.4 / aspect)).clampLength(0, MAX_DISTANCE).add(target);
  return { pos, target };
}

/** From inside the building, facing a row of dock doors. */
function dockPose(kind: "in" | "out", aspect: number): Pose {
  const docks = DOCKS.filter((d) => d.kind === kind);
  const x0 = Math.min(...docks.map((d) => d.x));
  const x1 = Math.max(...docks.map((d) => d.x + d.width));
  const inward = kind === "in" ? 1 : -1;
  const target = new THREE.Vector3(wx((x0 + x1) / 2), 1, wz(kind === "in" ? 0 : FLOOR_H));
  const halfTan = Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * Math.min(aspect, 1.8);
  const dist = Math.max(16, ((x1 - x0) / 2 + 2) / halfTan);
  return { target, pos: target.clone().add(new THREE.Vector3(0, 0.62, 0.78 * inward).multiplyScalar(dist)) };
}

/** What a ceiling camera sees. Its lens angle is across the picture; three.js wants it up and down. */
function cameraPose(c: Camera, aspect: number): Pose {
  const a = THREE.MathUtils.degToRad(c.angle);
  const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
  // Just in front of and under its own housing.
  const pos = new THREE.Vector3(wx(c.x + 0.5), CAM_H - 0.35, wz(c.y + 0.5)).addScaledVector(dir, 0.7);
  const target = new THREE.Vector3(wx(c.x + 0.5), 0.6, wz(c.y + 0.5)).addScaledVector(dir, Math.max(3, c.range * 0.6));
  const fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(c.fov / 2)) / aspect));
  return { pos, target, fov: THREE.MathUtils.clamp(fov, 20, 100), locked: true };
}

const STATUS_COLOR = { ok: 0x5bb174, low: 0xf0a020, out: 0xe5484d } as const;

interface Slot {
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
}

/** Bin id -> where it is in 3D. */
function binSlot(s: SimState, bin: string): Slot | null {
  const bi = s.geo.bayOfBin.get(bin);
  if (bi == null) return null;
  const bay = s.geo.bays[bi];
  const r = s.layout.racks[bay.rack];
  const level = Number(bin.slice(bin.lastIndexOf("-") + 1)) || 1;
  const pallet = r.zone === "R";
  const base = pallet ? 0.15 + (level - 1) * R_LEVEL : 0.12 + (level - 1) * P_LEVEL;
  return {
    cx: wx(bay.x + bay.w / 2),
    cz: wz(bay.y + bay.h / 2),
    base,
    height: pallet ? R_LEVEL - 0.15 : P_LEVEL - 0.1,
    len: BAY_W,
    depth: 1,
    alongX: r.dir === "h",
    pallet,
  };
}

/* ---------- HTML labels ---------- */

type LabelKind = "agent" | "truck" | "bin" | "cam";
const LABEL_CLASS: Record<LabelKind, string> = {
  agent: "bg-success text-white",
  truck: "bg-surface/90 text-fg ring-1 ring-border",
  bin: "bg-accent text-white text-[11px] px-2 py-1",
  cam: "bg-black/55 text-white",
};

class Labels {
  private items = new Map<string, { el: HTMLDivElement; text: string; used: boolean }>();
  private v = new THREE.Vector3();
  constructor(private host: HTMLDivElement) {}

  begin() {
    for (const it of this.items.values()) it.used = false;
  }

  place(key: string, kind: LabelKind, text: string, pos: THREE.Vector3, camera: THREE.Camera, w: number, h: number) {
    this.v.copy(pos).project(camera);
    if (this.v.z > 1 || this.v.z < -1 || Math.abs(this.v.x) > 1.1 || Math.abs(this.v.y) > 1.1) return;
    let it = this.items.get(key);
    if (!it) {
      const el = document.createElement("div");
      el.className = `absolute left-0 top-0 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none shadow-sm will-change-transform ${LABEL_CLASS[kind]}`;
      this.host.append(el);
      it = { el, text: "", used: false };
      this.items.set(key, it);
    }
    if (it.text !== text) {
      it.el.textContent = text;
      it.text = text;
    }
    it.used = true;
    const x = ((this.v.x + 1) / 2) * w;
    const y = ((1 - this.v.y) / 2) * h;
    it.el.style.display = "";
    it.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
  }

  end() {
    for (const it of this.items.values()) if (!it.used) it.el.style.display = "none";
  }

  clear() {
    for (const it of this.items.values()) it.el.remove();
    this.items.clear();
  }
}

/* ---------- Scene ---------- */

interface AgentView {
  kind: Agent["kind"];
  person?: PersonModel;
  fork?: ForkliftModel;
  root: THREE.Group;
  materials: THREE.Material[];
  ring: THREE.LineLoop;
  x: number;
  y: number;
  heading: number;
  walked: number;
  forkY: number;
  init: boolean;
}

interface TruckSlot {
  model: TruckModel;
  dock: number;
  door: THREE.Mesh | null;
  open: number;
}

export class Warehouse3D {
  /** More angles on the same floor, shown next to the main view. */
  readonly views: ExtraViews;
  /** The standard view the main camera is still on, or null once someone moved it. */
  private standing: Preset | null = null;
  private chase: Record<Agent["kind"], { id: number; heading: number; idle: number } | null> = { person: null, forklift: null };
  private sim: SimState | null = null;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 400);
  private controls: OrbitControls;
  private labelHost: HTMLDivElement;
  private labels: Labels;
  private observer: ResizeObserver;
  private io: IntersectionObserver | null = null;
  private onScreen = true;
  private width = 0;
  private height = 0;
  private hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.6);
  private sun = new THREE.DirectionalLight(0xffffff, 1.6);

  private staticGroup = new THREE.Group();
  private conesGroup = new THREE.Group();
  private locateGroup = new THREE.Group();
  private dynamicGroup = new THREE.Group();
  private loads: THREE.InstancedMesh | null = null;
  private pallets: THREE.InstancedMesh | null = null;
  private pick: THREE.InstancedMesh | null = null;
  private doors: THREE.Mesh[] = [];

  private agents = new Map<number, AgentView>();
  private trucks: TruckSlot[] = [];
  private ringGeo = { person: squareGeo(1.1), forklift: squareGeo(2.3) };
  private ringMat = new THREE.LineBasicMaterial({ color: 0x1f9d48 });

  private builtFor: { sim: SimState; layout: SimState["layout"] } | null = null;
  private themeDirty = true;
  private palette: Palette | null = null;
  private contentClock = 0;
  private locateKey = "";
  private locateSku: number | null = null;
  private highlight: THREE.Object3D | null = null;
  private highlightMat: THREE.MeshBasicMaterial | null = null;
  private routeTex: THREE.CanvasTexture | null = null;
  private beacon: THREE.Object3D | null = null;
  private binLabel: { text: string; pos: THREE.Vector3 } | null = null;
  private flight: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private time = 0;
  private down: { x: number; y: number; t: number } | null = null;
  private raycaster = new THREE.Raycaster();
  private mq: DarkQuery;
  private tmpM = new THREE.Matrix4();
  private tmpV = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();
  private tmpS = new THREE.Vector3();
  private tmpC = new THREE.Color();

  constructor(
    private host: HTMLElement,
    private onPickBay: (bay: number) => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.className = "block size-full touch-none";
    host.append(this.renderer.domElement);
    this.labelHost = document.createElement("div");
    this.labelHost.className = "pointer-events-none absolute inset-0 overflow-hidden";
    host.append(this.labelHost);
    this.labels = new Labels(this.labelHost);

    this.sun.position.set(-18, 34, 22);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 100 });
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.scene.add(this.staticGroup, this.conesGroup, this.locateGroup, this.dynamicGroup);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.minDistance = 4;
    this.controls.maxDistance = MAX_DISTANCE;
    this.controls.maxPolarAngle = MAX_POLAR;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener("start", this.onStart);
    this.preset("iso", true);
    this.views = new ExtraViews(this.renderer, this.scene, {
      fov: FOV,
      near: 0.3,
      far: 400,
      minDistance: 4,
      maxDistance: MAX_DISTANCE,
      maxPolarAngle: MAX_POLAR,
      pose: this.pose,
    });

    // Trucks: one per dock, shown when a truck is there.
    DOCKS.forEach((d, i) => {
      const model = buildTruck(d.kind === "in" ? 0x2f5fa8 : 0x3d7a4a);
      model.root.visible = false;
      this.dynamicGroup.add(model.root);
      this.trucks.push({ model, dock: i, door: null, open: d.kind === "out" ? 1 : 0 });
    });

    this.renderer.domElement.addEventListener("pointerdown", this.onDown);
    this.renderer.domElement.addEventListener("pointerup", this.onUp);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(host);
    if (typeof IntersectionObserver !== "undefined") {
      this.io = new IntersectionObserver((entries) => {
        this.onScreen = entries.some((e) => e.isIntersecting);
      });
      this.io.observe(host);
    }
    this.mq = darkQuery();
    this.mq.addEventListener("change", this.onScheme);
    this.resize();
  }

  dispose() {
    this.views.dispose();
    this.observer.disconnect();
    this.io?.disconnect();
    this.mq.removeEventListener("change", this.onScheme);
    this.renderer.domElement.removeEventListener("pointerdown", this.onDown);
    this.renderer.domElement.removeEventListener("pointerup", this.onUp);
    this.controls.removeEventListener("start", this.onStart);
    this.controls.dispose();
    this.labels.clear();
    disposeTree(this.scene);
    this.ringGeo.person.dispose();
    this.ringGeo.forklift.dispose();
    this.ringMat.dispose();
    this.routeTex?.dispose();
    this.scene.background = null;
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.labelHost.remove();
  }

  /* ---------- Camera ---------- */

  private onStart = () => {
    this.standing = null;
    this.flight = null;
  };

  preset(p: Preset, instant = false) {
    const { pos, target } = floorPose(p, this.camera.aspect);
    this.standing = p;
    if (instant) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.camera.lookAt(target);
      this.flight = null;
    } else {
      this.flight = { pos, target };
    }
  }

  private resize = () => {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    if (!w || !h) return;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // A new shape (full screen, more views): keep the whole floor in the picture.
    if (this.standing) this.preset(this.standing, true);
  };

  private pose = (angle: string, aspect: number): Pose | null => {
    if (angle === "overview" || angle === "iso" || angle === "corner") return floorPose(angle, aspect);
    if (angle === "receiving") return dockPose("in", aspect);
    if (angle === "shipping") return dockPose("out", aspect);
    if (angle === "forklift" || angle === "person") {
      const c = this.chase[angle];
      const v = c && this.agents.get(c.id);
      if (!c || !v) return null;
      // Behind and above, high enough to look over the racks in between.
      const back = angle === "forklift" ? 8 : 6.5;
      const target = new THREE.Vector3(wx(v.x), 1.1, wz(v.y));
      const pos = target.clone().add(new THREE.Vector3(-Math.cos(c.heading) * back, angle === "forklift" ? 7 : 6, -Math.sin(c.heading) * back));
      // Stay inside: the walls would hide them otherwise.
      pos.x = THREE.MathUtils.clamp(pos.x, wx(0.8), wx(FLOOR_W - 0.8));
      pos.z = THREE.MathUtils.clamp(pos.z, wz(0.8), wz(FLOOR_H - 0.8));
      return { pos, target, fov: 48, locked: true };
    }
    const cam = this.sim?.layout.cameras.find((c) => `cam:${c.id}` === angle);
    return cam ? cameraPose(cam, aspect) : null;
  };

  /** Who the "follow" angles follow: someone with work, until they've been idle a while. */
  private updateChase(s: SimState, dt: number) {
    for (const kind of ["person", "forklift"] as const) {
      const all = s.agents.filter((a) => a.kind === kind);
      let c = this.chase[kind];
      let agent = all.find((a) => a.id === c?.id);
      if (c) c.idle = agent?.task ? 0 : c.idle + dt;
      if (!agent || (c && c.idle > 6)) {
        agent = all.find((a) => a.task) ?? agent ?? all[0];
        if (!agent) {
          this.chase[kind] = null;
          continue;
        }
        if (agent.id !== c?.id) this.chase[kind] = c = { id: agent.id, heading: agent.heading, idle: 0 };
      }
      if (!c) continue;
      const turn = agent.heading - c.heading;
      c.heading += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 2));
    }
  }

  private onScheme = () => {
    this.themeDirty = true;
  };

  /* ---------- Picking ---------- */

  private onDown = (e: PointerEvent) => {
    this.down = { x: e.clientX, y: e.clientY, t: performance.now() };
  };

  private onUp = (e: PointerEvent) => {
    const d = this.down;
    this.down = null;
    if (!d || !this.pick) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || performance.now() - d.t > 500) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.intersectObject(this.pick, false)[0];
    if (hit?.instanceId != null) this.onPickBay(hit.instanceId);
  };

  /* ---------- Frame ---------- */

  frame(s: SimState, ov: Overlay3D, dt: number) {
    if (!this.width || !this.height || !this.onScreen) return;
    this.time += dt;
    this.sim = s;
    if (this.themeDirty || !this.builtFor || this.builtFor.sim !== s || this.builtFor.layout !== s.layout) {
      this.rebuild(s);
      this.contentClock = 1;
    }
    this.contentClock += dt;
    if (this.contentClock >= 0.25) {
      this.contentClock = 0;
      this.updateContents(s);
    }
    this.conesGroup.visible = ov.showCones;
    this.updateCamera(dt);
    this.camera.updateMatrixWorld();
    this.labels.begin();
    this.updateTrucks(s, dt);
    this.updateAgents(s, ov, dt);
    this.updateLocate(s, ov);
    this.updateChase(s, dt);
    this.views.render();
    this.renderer.render(this.scene, this.camera);
    this.placeLabels(s);
    this.labels.end();
  }

  private updateCamera(dt: number) {
    if (this.flight) {
      const k = 1 - Math.exp(-dt * 4);
      this.camera.position.lerp(this.flight.pos, k);
      this.controls.target.lerp(this.flight.target, k);
      if (this.camera.position.distanceTo(this.flight.pos) < 0.05 && this.controls.target.distanceTo(this.flight.target) < 0.05) this.flight = null;
    }
    const t = this.controls.target;
    t.x = THREE.MathUtils.clamp(t.x, -FLOOR_W / 2 - 4, FLOOR_W / 2 + 4);
    t.z = THREE.MathUtils.clamp(t.z, -FLOOR_H / 2 - 6, FLOOR_H / 2 + 6);
    t.y = THREE.MathUtils.clamp(t.y, 0, 6);
    this.controls.update();
  }

  private placeLabels(s: SimState) {
    const w = this.width;
    const h = this.height;
    for (const c of s.layout.cameras) {
      this.tmpV.set(wx(c.x + 0.5), CAM_H + 0.9, wz(c.y + 0.5));
      this.labels.place(`cam${c.id}`, "cam", `Cam ${c.n}`, this.tmpV, this.camera, w, h);
    }
    if (this.binLabel) this.labels.place("bin", "bin", this.binLabel.text, this.binLabel.pos, this.camera, w, h);
  }

  /* ---------- Static scene ---------- */

  private rebuild(s: SimState) {
    const pal = (this.palette = this.themeDirty || !this.palette ? readPalette(this.host) : this.palette);
    this.themeDirty = false;
    this.builtFor = { sim: s, layout: s.layout };
    for (const g of [this.staticGroup, this.conesGroup]) {
      disposeTree(g);
      g.clear();
    }
    this.loads = this.pallets = this.pick = null;
    this.doors = [];
    this.locateKey = ""; // slots may have moved
    const dark = pal.dark;
    this.scene.background = cssColor(pal.bg, dark ? "#000000" : "#f2f2f7");
    this.hemi.color.set(dark ? 0xb8c4e0 : 0xffffff);
    this.hemi.groundColor.set(dark ? 0x202024 : 0x8a8478);
    this.hemi.intensity = dark ? 1.25 : 1.7;
    this.sun.intensity = dark ? 1.1 : 1.7;
    this.ringMat.color = cssColor(pal.success, "#1f7a35");

    const g = this.staticGroup;
    // Yard (asphalt) under everything, then the painted floor slab.
    const yard = new THREE.Mesh(
      new THREE.PlaneGeometry(FLOOR_W + 70, FLOOR_H + 60).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ color: dark ? 0x1d1e21 : 0xa3a5a8 }),
    );
    yard.position.y = -0.02;
    yard.receiveShadow = true;
    g.add(yard);
    const floorTex = paintFloor(s, pal, this.renderer.capabilities.getMaxAnisotropy());
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(FLOOR_W + FLOOR_MARGIN * 2, FLOOR_H + FLOOR_MARGIN * 2).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ map: floorTex }),
    );
    floor.receiveShadow = true;
    g.add(floor);

    this.buildWalls(g, dark);
    this.buildRacks(s, g);
    this.buildPackStations(g);
    this.buildCameras(s, g, pal);
  }

  private buildWalls(g: THREE.Group, dark: boolean) {
    const wallMat = new THREE.MeshLambertMaterial({ color: dark ? 0x2f3035 : 0xe9e7e2 });
    const trimMat = new THREE.MeshLambertMaterial({ color: dark ? 0x45474e : 0xb9b6ae });
    const bumperMat = new THREE.MeshLambertMaterial({ color: 0x1a1a1d });
    const doorMat = new THREE.MeshLambertMaterial({ color: dark ? 0x5a6170 : 0x9aa3b0 });
    const T = 0.25;
    const add = (x0: number, x1: number, y0: number, y1: number, h0: number, h1: number, mat = wallMat) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.01, x1 - x0), h1 - h0, Math.max(0.01, y1 - y0)), mat);
      m.position.set(wx((x0 + x1) / 2), (h0 + h1) / 2, wz((y0 + y1) / 2));
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    };
    for (const kind of ["in", "out"] as const) {
      const y0 = kind === "in" ? -T : FLOOR_H;
      const docks = DOCKS.filter((d) => d.kind === kind).sort((a, b) => a.x - b.x);
      let x = -T;
      for (const d of docks) {
        add(x, d.x, y0, y0 + T, 0, WALL_H);
        add(d.x, d.x + d.width, y0, y0 + T, DOOR_H, WALL_H);
        add(d.x - 0.05, d.x + 0.12, y0 - 0.1, y0 + T + 0.1, 0, DOOR_H, bumperMat);
        add(d.x + d.width - 0.12, d.x + d.width + 0.05, y0 - 0.1, y0 + T + 0.1, 0, DOOR_H, bumperMat);
        x = d.x + d.width;
      }
      add(x, FLOOR_W + T, y0, y0 + T, 0, WALL_H);
    }
    add(-T, 0, 0, FLOOR_H, 0, WALL_H);
    add(FLOOR_W, FLOOR_W + T, 0, FLOOR_H, 0, WALL_H);
    // Coping along the top so the cut-away walls read as walls.
    add(-T - 0.05, FLOOR_W + T + 0.05, -T - 0.05, 0.05, WALL_H, WALL_H + 0.06, trimMat);
    add(-T - 0.05, FLOOR_W + T + 0.05, FLOOR_H - 0.05, FLOOR_H + T + 0.05, WALL_H, WALL_H + 0.06, trimMat);
    // Roll-up doors, animated open when a truck is at the dock.
    for (const d of DOCKS) {
      const door = new THREE.Mesh(new THREE.BoxGeometry(d.width - 0.24, 1, 0.08), doorMat);
      door.position.set(wx(d.x + d.width / 2), DOOR_H / 2, wz(d.kind === "in" ? -T / 2 : FLOOR_H + T / 2));
      door.castShadow = true;
      g.add(door);
      this.doors.push(door);
    }
    this.trucks.forEach((t, i) => (t.door = this.doors[i]));
  }

  private buildRacks(s: SimState, g: THREE.Group) {
    const frame: { x: number; y: number; z: number; sx: number; sy: number; sz: number; c: number }[] = [];
    const pickBoxes: { x: number; y: number; z: number; sx: number; sy: number; sz: number }[] = [];
    const blue = 0x2f5fa8;
    const orange = 0xe8731c;
    const grey = 0x8e949d;
    const deck = 0xc4c8ce;
    let palletSlots = 0;
    for (const r of s.layout.racks) {
      const len = r.bays * BAY_W;
      const R = r.zone === "R";
      const H = R ? R_HEIGHT : P_HEIGHT;
      // (a along the rack, d across it) -> sim (x, y)
      const at = (a: number, d: number) => (r.dir === "h" ? { x: r.x + a, y: r.y + d } : { x: r.x + d, y: r.y + a });
      const part = (a: number, d: number, h: number, sa: number, sd: number, sh: number, c: number) => {
        const p = at(a, d);
        frame.push({ x: wx(p.x), y: h, z: wz(p.y), sx: r.dir === "h" ? sa : sd, sy: sh, sz: r.dir === "h" ? sd : sa, c });
      };
      for (let b = 0; b <= r.bays; b++) {
        const a = Math.min(len - 0.05, Math.max(0.05, b * BAY_W));
        for (const d of [0.07, 0.93]) part(a, d, H / 2, 0.08, 0.08, H, R ? blue : grey);
        for (let k = 0; k < (R ? 4 : 2); k++) part(a, 0.5, 0.4 + k * (R ? 1.15 : 1.0), 0.05, 0.86, 0.04, R ? blue : grey);
      }
      for (let b = 0; b < r.bays; b++) {
        const a = b * BAY_W + BAY_W / 2;
        const p = at(a, 0.5);
        pickBoxes.push({ x: wx(p.x), y: H / 2, z: wz(p.y), sx: r.dir === "h" ? BAY_W : 1, sy: H, sz: r.dir === "h" ? 1 : BAY_W });
        if (R) {
          palletSlots += 4;
          for (let l = 1; l <= 4; l++) {
            const y = 0.1 + (l - 1) * R_LEVEL;
            for (const d of [0.07, 0.93]) part(a, d, y, BAY_W - 0.1, 0.07, 0.1, orange);
          }
        } else {
          for (let l = 1; l <= 4; l++) part(a, 0.5, 0.1 + (l - 1) * P_LEVEL, BAY_W - 0.08, 0.9, 0.04, deck);
        }
      }
    }
    const unit = () => new THREE.BoxGeometry(1, 1, 1);
    const fill = (mesh: THREE.InstancedMesh, list: typeof pickBoxes, colors?: number[]) => {
      list.forEach((p, i) => {
        this.tmpM.compose(this.tmpV.set(p.x, p.y, p.z), this.tmpQ.identity(), this.tmpS.set(p.sx, p.sy, p.sz));
        mesh.setMatrixAt(i, this.tmpM);
        if (colors) mesh.setColorAt(i, this.tmpC.set(colors[i]));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    };
    if (frame.length) {
      const fm = new THREE.InstancedMesh(unit(), new THREE.MeshLambertMaterial({ color: 0xffffff }), frame.length);
      fill(fm, frame, frame.map((f) => f.c));
      fm.castShadow = true;
      fm.receiveShadow = true;
      fm.frustumCulled = false;
      g.add(fm);
    }
    if (pickBoxes.length) {
      const pm = new THREE.InstancedMesh(unit(), new THREE.MeshBasicMaterial({ visible: false }), pickBoxes.length);
      fill(pm, pickBoxes);
      pm.computeBoundingSphere();
      g.add(pm);
      this.pick = pm;
    }
    const bins = Math.max(1, s.geo.binIds.length);
    this.loads = new THREE.InstancedMesh(unit(), new THREE.MeshLambertMaterial({ color: 0xffffff }), bins);
    this.loads.setColorAt(0, this.tmpC.set(0xffffff)); // allocate instanceColor
    this.loads.count = 0;
    this.loads.castShadow = true;
    this.loads.receiveShadow = true;
    this.loads.frustumCulled = false;
    this.pallets = new THREE.InstancedMesh(unit(), new THREE.MeshLambertMaterial({ color: 0xa87d4f }), Math.max(1, palletSlots));
    this.pallets.count = 0;
    this.pallets.castShadow = true;
    this.pallets.frustumCulled = false;
    g.add(this.loads, this.pallets);
  }

  /** Pallets and boxes on the shelves, sized by how full each bin is and coloured by status. */
  private updateContents(s: SimState) {
    const loads = this.loads;
    const pallets = this.pallets;
    if (!loads || !pallets) return;
    let n = 0;
    let p = 0;
    for (const st of s.stock) {
      if (!st.bin) continue;
      const slot = binSlot(s, st.bin);
      if (!slot) continue;
      const status = stockStatus(st);
      const fill = Math.min(1, st.qty / SKUS[st.sku].max);
      const sx = (a: number, d: number) => (slot.alongX ? this.tmpS.set(a, 0, d) : this.tmpS.set(d, 0, a));
      let y = slot.base;
      if (slot.pallet && p < pallets.instanceMatrix.count) {
        sx(1.7, 0.95).y = 0.14;
        this.tmpM.compose(this.tmpV.set(slot.cx, y + 0.07, slot.cz), this.tmpQ.identity(), this.tmpS);
        pallets.setMatrixAt(p++, this.tmpM);
        y += 0.14;
      }
      const maxH = slot.height - (slot.pallet ? 0.24 : 0.08);
      const h = status === "out" ? 0.03 : Math.max(0.12, maxH * (0.25 + 0.75 * fill));
      sx(slot.pallet ? 1.6 : 1.5, slot.pallet ? 0.86 : 0.75).y = h;
      this.tmpM.compose(this.tmpV.set(slot.cx, y + h / 2, slot.cz), this.tmpQ.identity(), this.tmpS);
      if (n < loads.instanceMatrix.count) {
        loads.setMatrixAt(n, this.tmpM);
        loads.setColorAt(n, this.tmpC.set(STATUS_COLOR[status]));
        n++;
      }
    }
    loads.count = n;
    pallets.count = p;
    loads.instanceMatrix.needsUpdate = true;
    if (loads.instanceColor) loads.instanceColor.needsUpdate = true;
    pallets.instanceMatrix.needsUpdate = true;
  }

  private buildPackStations(g: THREE.Group) {
    const top = new THREE.MeshLambertMaterial({ color: 0xd8c7a6 });
    const leg = new THREE.MeshLambertMaterial({ color: 0x55585f });
    const screen = new THREE.MeshLambertMaterial({ color: 0x1e2026 });
    const card = new THREE.MeshLambertMaterial({ color: 0xc49a62 });
    const add = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    };
    for (const d of DOCKS) {
      if (d.kind !== "out") continue;
      const cx = wx(d.x + d.width / 2);
      const cz = wz(PACK_Y + 1.5);
      add(3, 0.06, 0.8, top, cx, 0.9, cz);
      for (const sx of [-1.4, 1.4]) add(0.06, 0.88, 0.7, leg, cx + sx, 0.44, cz);
      add(0.5, 0.32, 0.04, screen, cx - 0.9, 1.15, cz + 0.25);
      add(0.4, 0.3, 0.35, card, cx + 0.6, 1.08, cz);
      add(0.3, 0.22, 0.3, card, cx + 1.05, 1.04, cz - 0.1);
      add(0.35, 0.25, 0.3, card, cx + 0.2, 1.05, cz + 0.05);
    }
  }

  private buildCameras(s: SimState, g: THREE.Group, pal: Palette) {
    const accent = cssColor(pal.accent, "#0071e3");
    const sideMat = new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false });
    const floorMat = new THREE.MeshBasicMaterial({
      color: accent,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const edgeMat = new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.6 });
    for (const c of s.layout.cameras) {
      const mount = buildCameraMount();
      mount.position.set(wx(c.x + 0.5), CAM_H, wz(c.y + 0.5));
      mount.rotation.y = -(c.angle * Math.PI) / 180;
      const head = mount.getObjectByName("head");
      if (head) head.rotation.z = -Math.atan2(CAM_H, Math.max(2, c.range * 0.45));
      g.add(mount);
      const poly = s.geo.cones.get(c.id);
      if (!poly || poly.length < 6) continue;
      const apex = [wx(c.x + 0.5), CAM_H, wz(c.y + 0.5)];
      const side: number[] = [];
      const floor: number[] = [];
      const edge: number[] = [];
      const cx = wx(poly[0]);
      const cz = wz(poly[1]);
      for (let i = 2; i + 3 < poly.length; i += 2) {
        const ax = wx(poly[i]);
        const az = wz(poly[i + 1]);
        const bx = wx(poly[i + 2]);
        const bz = wz(poly[i + 3]);
        side.push(...apex, ax, 0.03, az, bx, 0.03, bz);
        floor.push(cx, 0.02, cz, bx, 0.02, bz, ax, 0.02, az);
        edge.push(ax, 0.03, az, bx, 0.03, bz);
      }
      const sg = new THREE.BufferGeometry();
      sg.setAttribute("position", new THREE.Float32BufferAttribute(side, 3));
      const fg = new THREE.BufferGeometry();
      fg.setAttribute("position", new THREE.Float32BufferAttribute(floor, 3));
      const eg = new THREE.BufferGeometry();
      eg.setAttribute("position", new THREE.Float32BufferAttribute(edge, 3));
      const sm = new THREE.Mesh(sg, sideMat);
      const fm = new THREE.Mesh(fg, floorMat);
      sm.renderOrder = fm.renderOrder = 2;
      this.conesGroup.add(sm, fm, new THREE.LineSegments(eg, edgeMat));
    }
  }

  /* ---------- Trucks ---------- */

  private updateTrucks(s: SimState, dt: number) {
    const shown = new Map<number, { id: string; restock: boolean; offset: number; note: string }>();
    for (const tr of s.trucks) {
      if (tr.dock == null || (tr.status !== "docked" && tr.status !== "leaving")) continue;
      const left = tr.status === "leaving" ? Math.max(0, tr.leaveAt - s.t) : 12;
      const k = Math.min(1, Math.max(0, (12 - left) / 12));
      shown.set(tr.dock, { id: tr.id, restock: tr.restock, offset: k * k * 30, note: tr.status === "leaving" ? "leaving" : "unloading" });
    }
    // A truck due in the next few seconds is shown driving up to the dock it will take.
    for (const tr of s.trucks) {
      if (tr.status !== "enroute" || tr.eta - s.t > 25) continue;
      const dock = DOCKS.findIndex((d, i) => d.kind === "in" && !shown.has(i));
      if (dock < 0) break;
      const k = Math.max(0, (tr.eta - s.t) / 25);
      shown.set(dock, { id: tr.id, restock: tr.restock, offset: k * k * 30, note: "arriving" });
    }
    const T = 0.25;
    for (const slot of this.trucks) {
      const d = DOCKS[slot.dock];
      const info = d.kind === "out" ? { id: "", restock: false, offset: 0, note: "" } : shown.get(slot.dock);
      const root = slot.model.root;
      root.visible = !!info && info.offset < 28;
      const atDoor = !!info && info.offset < 2;
      slot.open += ((atDoor ? 1 : 0) - slot.open) * Math.min(1, dt * 3);
      if (slot.door) {
        const h = Math.max(0.35, DOOR_H * (1 - slot.open));
        slot.door.scale.y = h;
        slot.door.position.y = DOOR_H - h / 2;
      }
      if (!info || !root.visible) continue;
      const inbound = d.kind === "in";
      const z0 = inbound ? wz(-T) - 0.25 - info.offset : wz(FLOOR_H + T) + 0.25 + info.offset;
      root.position.set(wx(d.x + d.width / 2), 0, z0);
      root.rotation.y = inbound ? Math.PI : 0;
      slot.model.stripe.color.set(info.restock ? 0x0071e3 : inbound ? 0x8a8f99 : 0x3d7a4a);
      if (inbound) {
        this.tmpV.set(root.position.x, 4.2, z0 - TRAILER_L / 2);
        this.labels.place(`truck${slot.dock}`, "truck", `${info.id}${info.restock ? " · restock" : ""} · ${info.note}`, this.tmpV, this.camera, this.width, this.height);
      }
    }
  }

  /* ---------- People and forklifts ---------- */

  private agentView(a: Agent): AgentView {
    let v = this.agents.get(a.id);
    if (v && v.kind === a.kind) return v;
    if (v) {
      this.dynamicGroup.remove(v.root);
      disposeTree(v.root);
    }
    const person = a.kind === "person" ? buildPerson(a.id) : undefined;
    const fork = a.kind === "forklift" ? buildForklift() : undefined;
    const model = (person ?? fork)!;
    const ring = new THREE.LineLoop(this.ringGeo[a.kind], this.ringMat);
    ring.position.y = 0.04;
    const root = new THREE.Group();
    root.add(model.root);
    this.dynamicGroup.add(root, ring);
    v = { kind: a.kind, person, fork, root, materials: model.materials, ring, x: a.x, y: a.y, heading: a.heading, walked: 0, forkY: 0.1, init: false };
    this.agents.set(a.id, v);
    return v;
  }

  private updateAgents(s: SimState, ov: Overlay3D, dt: number) {
    const live = new Set<number>();
    const k = 1 - Math.exp(-dt * 12);
    for (const a of s.agents) {
      live.add(a.id);
      const v = this.agentView(a);
      // Smooth the 10 Hz sim steps into continuous motion.
      const jump = Math.hypot(a.x - v.x, a.y - v.y);
      const px = v.x;
      const py = v.y;
      if (!v.init || jump > 3) {
        v.x = a.x;
        v.y = a.y;
        v.heading = a.heading;
        v.init = true;
      } else {
        v.x += (a.x - v.x) * k;
        v.y += (a.y - v.y) * k;
        let dh = a.heading - v.heading;
        dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        v.heading += dh * Math.min(1, k * 1.2);
      }
      const moved = Math.hypot(v.x - px, v.y - py);
      v.walked += moved;
      const cam = seenByCamera(s.layout, s.geo, a.x, a.y);
      const visible = cam != null || ov.showHidden;
      v.root.visible = visible;
      v.ring.visible = cam != null;
      const opacity = cam != null ? 1 : 0.3;
      for (const m of v.materials) {
        if (m.opacity !== opacity) m.opacity = opacity;
      }
      v.root.position.set(wx(v.x), 0, wz(v.y));
      v.root.rotation.y = -v.heading;
      v.ring.position.x = wx(v.x);
      v.ring.position.z = wz(v.y);
      if (v.person) {
        const walking = moved > 0.002;
        const swing = walking ? Math.sin(v.walked * 5.5) * 0.55 : 0;
        v.person.legs[0].rotation.z = swing;
        v.person.legs[1].rotation.z = -swing;
        const carrying = a.carrying > 0;
        v.person.carry.visible = carrying;
        v.person.arms[0].rotation.z = carrying ? 1.1 : -swing * 0.8;
        v.person.arms[1].rotation.z = carrying ? 1.1 : swing * 0.8;
      } else if (v.fork) {
        let target = a.carrying > 0 ? 0.3 : 0.08;
        const t = a.task;
        if (t && ((a.phase === "load" && t.kind === "pick") || (a.phase === "unload" && t.kind === "putaway"))) {
          const bin = s.stock[t.sku].bin;
          const slot = bin ? binSlot(s, bin) : null;
          if (slot) target = slot.base + 0.02;
        }
        v.forkY += (target - v.forkY) * Math.min(1, dt * 2.5);
        v.fork.carriage.position.y = v.forkY;
        v.fork.load.visible = a.carrying > 0;
        for (const w of v.fork.wheels) w.rotation.z = -v.walked / 0.2;
      }
      if (cam != null) {
        this.tmpV.set(wx(v.x), a.kind === "forklift" ? 2.5 : 2.05, wz(v.y));
        this.labels.place(`agent${a.id}`, "agent", `${a.kind} #${a.id}`, this.tmpV, this.camera, this.width, this.height);
      }
    }
    for (const [id, v] of this.agents) {
      if (live.has(id)) continue;
      this.dynamicGroup.remove(v.root, v.ring);
      disposeTree(v.root);
      this.agents.delete(id);
    }
  }

  /* ---------- Locate ---------- */

  private updateLocate(s: SimState, ov: Overlay3D) {
    const sku = ov.selectedSku;
    const bin = sku != null ? s.stock[sku]?.bin : null;
    const key = `${sku}|${bin}|${ov.route ? ov.route.length + ":" + ov.route[ov.route.length - 1]?.x + "," + ov.route[ov.route.length - 1]?.y : "-"}`;
    if (key !== this.locateKey) {
      this.locateKey = key;
      this.buildLocate(s, sku, bin ?? null, ov.route);
    }
    if (this.highlightMat) this.highlightMat.opacity = 0.28 + 0.22 * Math.sin(this.time * 5);
    if (this.routeTex) this.routeTex.offset.x = -this.time * 1.4;
    if (this.beacon) this.beacon.position.y = this.beacon.userData.y + Math.sin(this.time * 3) * 0.15;
  }

  private buildLocate(s: SimState, sku: number | null, bin: string | null, route: Pt[] | null) {
    disposeTree(this.locateGroup);
    this.locateGroup.clear();
    this.routeTex?.dispose();
    this.routeTex = null;
    this.highlight = this.beacon = null;
    this.highlightMat = null;
    this.binLabel = null;
    const changedSku = sku !== this.locateSku;
    this.locateSku = sku;
    if (sku == null || !bin) return;
    const slot = binSlot(s, bin);
    if (!slot) return;
    const accentCss = this.palette?.accent ?? "#0071e3";
    const accent = cssColor(accentCss, "#0071e3");

    // Glowing box at the bin's level
    const sx = slot.alongX ? slot.len : slot.depth;
    const sz = slot.alongX ? slot.depth : slot.len;
    const boxGeo = new THREE.BoxGeometry(sx + 0.12, slot.height, sz + 0.12);
    this.highlightMat = new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.4, depthWrite: false });
    const hl = new THREE.Mesh(boxGeo, this.highlightMat);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(boxGeo), new THREE.LineBasicMaterial({ color: accent }));
    const cy = slot.base + slot.height / 2;
    hl.position.set(slot.cx, cy, slot.cz);
    edges.position.copy(hl.position);
    hl.renderOrder = edges.renderOrder = 3;
    this.locateGroup.add(hl, edges);
    this.highlight = hl;

    // Arrow bobbing above the rack
    const top = (slot.pallet ? R_HEIGHT : P_HEIGHT) + 0.9;
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.8, 4).rotateX(Math.PI), new THREE.MeshBasicMaterial({ color: accent }));
    arrow.position.set(slot.cx, top, slot.cz);
    arrow.userData.y = top;
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.03, top - (slot.base + slot.height), 6),
      new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.5 }),
    );
    stem.position.set(slot.cx, (top + slot.base + slot.height) / 2, slot.cz);
    this.locateGroup.add(arrow, stem);
    this.beacon = arrow;
    this.binLabel = { text: `${bin} · ${SKUS[sku].name}`, pos: new THREE.Vector3(slot.cx, top + 0.6, slot.cz) };

    // Route on the floor
    if (route && route.length > 1) {
      this.routeTex = chevronTexture(accentCss);
      const pos: number[] = [];
      const uv: number[] = [];
      const idx: number[] = [];
      const half = 0.22;
      let u = 0;
      for (let i = 0; i < route.length - 1; i++) {
        const a = route[i];
        const b = route[i + 1];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len < 1e-4) continue;
        const nx = (-(b.y - a.y) / len) * half;
        const ny = ((b.x - a.x) / len) * half;
        const k = pos.length / 3;
        const y = 0.05;
        pos.push(wx(a.x + nx), y, wz(a.y + ny), wx(a.x - nx), y, wz(a.y - ny), wx(b.x + nx), y, wz(b.y + ny), wx(b.x - nx), y, wz(b.y - ny));
        const u1 = u + len / 0.5;
        uv.push(u, 1, u, 0, u1, 1, u1, 0);
        u = u1;
        idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      const ribbon = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({ map: this.routeTex, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
      );
      ribbon.renderOrder = 4;
      this.locateGroup.add(ribbon);
      const end = route[route.length - 1];
      const start = route[0];
      const ringMat = new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
      for (const [p, r0, r1] of [
        [end, 0.32, 0.5],
        [start, 0.25, 0.42],
      ] as const) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(r0, r1, 32).rotateX(-Math.PI / 2), ringMat);
        ring.position.set(wx(p.x), 0.06, wz(p.y));
        ring.renderOrder = 4;
        this.locateGroup.add(ring);
      }
    }

    // Fly the camera to it, looking from the aisle side.
    if (changedSku) {
      const bi = s.geo.bayOfBin.get(bin);
      const bay = bi != null ? s.geo.bays[bi] : null;
      let dx = 0;
      let dz = 1;
      if (bay?.access) {
        dx = wx(bay.access.x + 0.5) - slot.cx;
        dz = wz(bay.access.y + 0.5) - slot.cz;
        const l = Math.hypot(dx, dz) || 1;
        dx /= l;
        dz /= l;
      }
      const target = new THREE.Vector3(slot.cx, cy, slot.cz);
      const pos = new THREE.Vector3(slot.cx + dx * 8 - dz * 3, cy + 12, slot.cz + dz * 8 + dx * 3);
      this.standing = null;
      this.flight = { pos, target };
    }
  }
}

function squareGeo(size: number): THREE.BufferGeometry {
  const h = size / 2;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-h, 0, -h, h, 0, -h, h, 0, h, -h, 0, h], 3));
  return g;
}

