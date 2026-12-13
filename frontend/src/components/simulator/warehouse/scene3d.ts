/**
 * The warehouse in 3D. Reads the sim every frame, never changes it.
 * The engine owns the animation loop and calls frame(); this class owns the
 * WebGL renderer, the orbit camera and the HTML labels on top.
 *
 * Sim (x, y) metres map to three.js (x - FLOOR_W/2, height, y - FLOOR_H/2).
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { ExtraViews, type Pose } from "../shared/extra-views";
import { DOCKS, FLOOR_H, FLOOR_W, SKUS, type Camera } from "./catalog";
import { buildShell, buildStations, shellOccluders, TRUSS_Y, WALL_T, DOOR_H, type DockParts } from "./building3d";
import {
  buildCameraMount,
  buildForklift,
  buildPerson,
  buildTruck,
  chevronTexture,
  cssColor,
  disposeTree,
  DOCK_H,
  FLOOR_MARGIN,
  MAST_FREE,
  paintFloor,
  setTruckDoors,
  TRAILER_L,
  type ForkliftModel,
  type PersonModel,
  type TruckModel,
} from "./models3d";
import { fitNear } from "../depth";
import { FreeMove } from "../shared/free-move";
import { Kit } from "./kit3d";
import { binSlot, buildRacks, P_HEIGHT, R_HEIGHT, rackBox, wx, wz, type RackScene, type Slot } from "./racks3d";
import { readPalette, type Palette } from "./render";
import { seenByCamera, type Agent, type Pt, type SimState } from "./sim";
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

const CAM_H = 5.6;

const FOV = 40;
const NEAR = 0.3;
const FAR = 400;
const MIN_DISTANCE = 3;
const MAX_DISTANCE = 170;
const MAX_POLAR = Math.PI * 0.47;

/** A standing view of the whole floor; steps back when the picture is tall and narrow. */
function floorPose(angle: "overview" | "iso" | "corner", aspect: number): Pose {
  const target = new THREE.Vector3(angle === "overview" ? 0 : angle === "iso" ? 1 : -1, 0, 1);
  const pos =
    angle === "overview" ? new THREE.Vector3(0, 56, 24) : angle === "iso" ? new THREE.Vector3(-31, 36, 40) : new THREE.Vector3(31, 36, -38);
  pos.sub(target).multiplyScalar(Math.max(1.1, 1.5 / aspect)).clampLength(0, MAX_DISTANCE).add(target);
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
  /** 0 standing still, 1 full stride. */
  amp: number;
  carryW: number;
  reachW: number;
  reachUp: number;
  forkY: number;
  init: boolean;
}

interface TruckSlot {
  model: TruckModel;
  dock: number;
  /** Roll-up door and leveler: 0 closed, 1 open. */
  open: number;
  /** Trailer swing doors: 0 closed, 1 folded back. */
  doors: number;
}

const WHEEL_R = [0.3, 0.3, 0.22, 0.22];

/** The person or forklift a "follow" angle keeps in the picture, and where it's seen from. */
interface Chase {
  id: number;
  heading: number;
  idle: number;
  /** 0 behind them, 1 nearly overhead: raised while a rack is in the way. */
  lift: number;
  pos: THREE.Vector3;
  target: THREE.Vector3;
}

export class Warehouse3D {
  /** More angles on the same floor, shown next to the main view. */
  readonly views: ExtraViews;
  /** The standard view the main camera is still on, or null once someone moved it. */
  private standing: Preset | null = null;
  private chase: Record<Agent["kind"], Chase | null> = { person: null, forklift: null };
  private sim: SimState | null = null;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(FOV, 1, NEAR, FAR);
  private controls: OrbitControls;
  readonly free: FreeMove;
  private labelHost: HTMLDivElement;
  private labels: Labels;
  private observer: ResizeObserver;
  private io: IntersectionObserver | null = null;
  private onScreen = true;
  private width = 0;
  private height = 0;
  private hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.6);
  private sun = new THREE.DirectionalLight(0xffffff, 1.6);
  private envTex: THREE.Texture | null = null;

  private staticGroup = new THREE.Group();
  private conesGroup = new THREE.Group();
  private locateGroup = new THREE.Group();
  private dynamicGroup = new THREE.Group();
  private racks: RackScene | null = null;
  private pick: THREE.InstancedMesh | null = null;
  private roof: THREE.Group | null = null;
  private docks: DockParts[] = [];
  private occluders: THREE.Box3[] = [];

  private agents = new Map<number, AgentView>();
  private trucks: TruckSlot[] = [];
  private ringGeo = { person: squareGeo(1.1), forklift: squareGeo(2.6) };
  private ringMat = new THREE.LineBasicMaterial({ color: 0x1f9d48 });

  private builtFor: { sim: SimState; layout: SimState["layout"] } | null = null;
  private themeDirty = true;
  private palette: Palette | null = null;
  private contentClock = 0;
  private locateKey = "";
  private locateSku: number | null = null;
  private highlightMat: THREE.MeshBasicMaterial | null = null;
  private routeTex: THREE.CanvasTexture | null = null;
  private beacon: THREE.Object3D | null = null;
  private binLabel: { text: string; pos: THREE.Vector3 } | null = null;
  private flight: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;
  private time = 0;
  private down: { x: number; y: number; t: number } | null = null;
  private raycaster = new THREE.Raycaster();
  private ray = new THREE.Ray();
  private mq: DarkQuery;
  private tmpV = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();

  constructor(
    private host: HTMLElement,
    private onPickBay: (bay: number) => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.className = "block size-full touch-none";
    host.append(this.renderer.domElement);
    this.labelHost = document.createElement("div");
    this.labelHost.className = "pointer-events-none absolute inset-0 overflow-hidden";
    host.append(this.labelHost);
    this.labels = new Labels(this.labelHost);

    // Soft image-based fill so steel and plastic read as materials.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    this.envTex = pmrem.fromScene(room, 0.04).texture;
    room.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material | undefined)?.dispose();
    });
    pmrem.dispose();
    this.scene.environment = this.envTex;
    this.scene.environmentIntensity = 0.35;

    this.sun.position.set(-16, 34, 20);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, { left: -30, right: 30, top: 28, bottom: -28, near: 1, far: 100 });
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.radius = 3;
    this.scene.add(this.hemi, this.sun, this.sun.target);
    this.scene.add(this.staticGroup, this.conesGroup, this.locateGroup, this.dynamicGroup);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.minDistance = MIN_DISTANCE;
    this.controls.maxDistance = MAX_DISTANCE;
    this.controls.maxPolarAngle = MAX_POLAR;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener("start", this.onStart);
    this.preset("iso", true);
    this.free = new FreeMove(this.camera, this.controls, {
      speed: 6,
      center: () => new THREE.Vector3(0, 2, 0),
      radius: () => Math.hypot(FLOOR_W, FLOOR_H) / 2,
      floor: 0.6,
      onTake: this.onStart,
      onOff: () => this.preset("iso"),
    });
    this.views = new ExtraViews(this.renderer, this.scene, {
      fov: FOV,
      near: NEAR,
      far: FAR,
      minDistance: MIN_DISTANCE,
      maxDistance: MAX_DISTANCE,
      maxPolarAngle: MAX_POLAR,
      pose: this.pose,
      before: this.prepare,
    });

    // Trucks: one per dock, shown when a truck is there.
    DOCKS.forEach((d, i) => {
      const model = buildTruck(d.kind === "in" ? 0x2f5fa8 : 0x3d7a4a);
      model.root.visible = false;
      this.dynamicGroup.add(model.root);
      const open = d.kind === "out" ? 1 : 0;
      this.trucks.push({ model, dock: i, open, doors: open });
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
    this.free.dispose();
    this.controls.dispose();
    this.labels.clear();
    disposeTree(this.scene);
    this.ringGeo.person.dispose();
    this.ringGeo.forklift.dispose();
    this.ringMat.dispose();
    this.routeTex?.dispose();
    this.envTex?.dispose();
    this.scene.environment = null;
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
      return c && { pos: c.pos.clone(), target: c.target.clone(), fov: 48, locked: true };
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
        if (agent.id !== c?.id) this.chase[kind] = c = { id: agent.id, heading: agent.heading, idle: 0, lift: 0, pos: new THREE.Vector3(), target: new THREE.Vector3() };
      }
      if (!c) continue;
      const turn = agent.heading - c.heading;
      c.heading += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-dt * 2));
      const v = this.agents.get(agent.id);
      if (!v) continue;
      c.target.set(wx(v.x), 1.1, wz(v.y));
      let want = 0;
      while (want < 1 && this.blocked(c.target, this.chasePos(c, kind, want))) want += 0.25;
      c.lift += (want - c.lift) * (1 - Math.exp(-dt * 4));
      c.pos.copy(this.chasePos(c, kind, c.lift));
    }
  }

  private chasePos(c: Chase, kind: Agent["kind"], lift: number): THREE.Vector3 {
    const back = (kind === "forklift" ? 7.5 : 5.5) * (1 - 0.85 * lift);
    const up = (kind === "forklift" ? 6 : 4.6) + 5 * lift;
    const pos = new THREE.Vector3(c.target.x - Math.cos(c.heading) * back, c.target.y + up, c.target.z - Math.sin(c.heading) * back);
    // Stay inside: the walls would hide them otherwise.
    pos.x = THREE.MathUtils.clamp(pos.x, wx(0.8), wx(FLOOR_W - 0.8));
    pos.z = THREE.MathUtils.clamp(pos.z, wz(0.8), wz(FLOOR_H - 0.8));
    return pos;
  }

  /** Whatever depends on where the viewer stands; run before every picture, main or extra. */
  private prepare = (camera: THREE.PerspectiveCamera, angle?: string) => {
    const cy = camera.position.y;
    const down = -camera.getWorldDirection(this.tmpV2).y; // sine of the downward angle
    const dist = down > 0.01 ? cy / down : Infinity; // to the floor, along the line of sight
    // The roof frame shows from inside under it, or from far away at an angle;
    // it is hidden from above and when the camera is up among the trusses.
    if (this.roof) this.roof.visible = cy < TRUSS_Y - 1.4 || (angle !== "receiving" && angle !== "shipping" && dist > 22 && down < 0.75);
    // Tall, narrow pictures are taken from further back: don't let the haze reach the building.
    const fog = this.scene.fog as THREE.Fog | null;
    if (fog) {
      fog.near = Math.max(90, camera.position.length() + 35);
      fog.far = fog.near + 100;
    }
  };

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

  /** Is the straight line from a to b blocked by a rack? */
  private blocked(a: THREE.Vector3, b: THREE.Vector3): boolean {
    const len = a.distanceTo(b);
    this.ray.origin.copy(a);
    this.ray.direction.subVectors(b, a).normalize();
    for (const box of this.occluders) {
      const hit = this.ray.intersectBox(box, this.tmpV2);
      if (hit && hit.distanceTo(a) < len - 0.05) return true;
    }
    return false;
  }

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
      this.racks?.update(s);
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
    this.prepare(this.camera);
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
    if (!this.free.active) {
      const t = this.controls.target;
      t.x = THREE.MathUtils.clamp(t.x, -FLOOR_W / 2 - 4, FLOOR_W / 2 + 4);
      t.z = THREE.MathUtils.clamp(t.z, -FLOOR_H / 2 - 8, FLOOR_H / 2 + 8);
      t.y = THREE.MathUtils.clamp(t.y, 0, 6);
    }
    this.free.update();
    this.controls.update();
    this.free.limit();
    fitNear(this.camera, this.free.depthTarget(), 0.3);
  }

  private placeLabels(s: SimState) {
    const w = this.width;
    const h = this.height;
    for (const c of s.layout.cameras) {
      if (!this.conesGroup.visible) break; // camera views are switched off
      this.tmpV.set(wx(c.x + 0.5), CAM_H + 0.5, wz(c.y + 0.5));
      this.labels.place(`cam${c.id}`, "cam", String(c.n), this.tmpV, this.camera, w, h);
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
    this.racks = null;
    this.pick = null;
    this.locateKey = ""; // slots may have moved
    const dark = pal.dark;
    const bg = cssColor(pal.bg, dark ? "#000000" : "#f2f2f7");
    this.scene.background = bg;
    this.scene.fog = new THREE.Fog(bg, 90, 190);
    // Cool, slightly blue industrial light; warm-grey bounce from the slab.
    this.hemi.color.set(dark ? 0xa8b8d8 : 0xeef3ff);
    this.hemi.groundColor.set(dark ? 0x1d1e22 : 0x857f74);
    this.hemi.intensity = dark ? 1.0 : 1.35;
    this.sun.color.set(0xf4f7ff);
    this.sun.intensity = dark ? 1.4 : 2.3;
    this.scene.environmentIntensity = dark ? 0.22 : 0.35;
    this.ringMat.color = cssColor(pal.success, "#1f7a35");

    const g = this.staticGroup;
    const floorTex = paintFloor(s, pal, this.renderer.capabilities.getMaxAnisotropy());
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(FLOOR_W + FLOOR_MARGIN * 2, FLOOR_H + FLOOR_MARGIN * 2).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.62, metalness: 0 }),
    );
    floor.receiveShadow = true;
    g.add(floor);

    const shell = buildShell(dark);
    g.add(shell.group);
    this.roof = shell.roof;
    this.docks = shell.docks;
    this.racks = buildRacks(s, dark);
    this.pick = this.racks.pick;
    g.add(this.racks.group);
    g.add(buildStations(dark));
    this.buildCameras(s, g, pal);
    this.occluders = [...s.layout.racks.map(rackBox), ...shellOccluders()];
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
      const mount = buildCameraMount(c.fov >= 90, TRUSS_Y - CAM_H - 0.05);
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
      shown.set(tr.dock, { id: tr.id, restock: tr.restock, offset: k * k * 34, note: tr.status === "leaving" ? "leaving" : "unloading" });
    }
    // A truck due in the next few seconds is shown driving up to the dock it will take.
    for (const tr of s.trucks) {
      if (tr.status !== "enroute" || tr.eta - s.t > 25) continue;
      const dock = DOCKS.findIndex((d, i) => d.kind === "in" && !shown.has(i));
      if (dock < 0) break;
      const k = Math.max(0, (tr.eta - s.t) / 25);
      shown.set(dock, { id: tr.id, restock: tr.restock, offset: k * k * 34, note: "arriving" });
    }
    const T = WALL_T;
    const kd = Math.min(1, dt * 3);
    for (const slot of this.trucks) {
      const d = DOCKS[slot.dock];
      const info = d.kind === "out" ? { id: "", restock: false, offset: 0, note: "" } : shown.get(slot.dock);
      const root = slot.model.root;
      root.visible = !!info && info.offset < 32;
      const atDoor = !!info && info.offset < 1.5;
      slot.open += ((atDoor ? 1 : 0) - slot.open) * kd;
      const parts = this.docks[slot.dock];
      if (parts) {
        const h = Math.max(0.3, DOOR_H * (1 - slot.open));
        parts.door.scale.y = h;
        parts.door.position.y = DOOR_H - h / 2;
        const map = (parts.door.material as THREE.MeshStandardMaterial).map;
        if (map) map.repeat.y = h / 1.2;
        parts.lip.rotation.x = parts.out * (Math.PI / 2) * (1 - slot.open);
      }
      if (!info || !root.visible) continue;
      // Drivers open the swing doors before backing in.
      slot.doors += ((info.offset < 12 ? 1 : 0) - slot.doors) * Math.min(1, dt * 1.5);
      setTruckDoors(slot.model, slot.doors);
      const inbound = d.kind === "in";
      const z0 = inbound ? wz(-T) - 0.3 - info.offset : wz(FLOOR_H + T) + 0.3 + info.offset;
      root.position.set(wx(d.x + d.width / 2), -DOCK_H, z0);
      root.rotation.y = inbound ? Math.PI : 0;
      slot.model.stripe.color.set(info.restock ? 0x0071e3 : inbound ? 0x8a8f99 : 0x3d7a4a);
      if (inbound) {
        this.tmpV.set(root.position.x, 3.6, z0 - TRAILER_L * 0.35);
        this.labels.place(`truck${slot.dock}`, "truck", info.restock ? "Restock" : info.id, this.tmpV, this.camera, this.width, this.height);
      }
    }
  }

  /* ---------- People and forklifts ---------- */

  private agentView(a: Agent): AgentView {
    let v = this.agents.get(a.id);
    if (v && v.kind === a.kind) return v;
    if (v) {
      this.dynamicGroup.remove(v.root, v.ring);
      disposeTree(v.root);
    }
    const person = a.kind === "person" ? buildPerson(a.id) : undefined;
    const fork = a.kind === "forklift" ? buildForklift(a.id) : undefined;
    const model = (person ?? fork)!;
    const ring = new THREE.LineLoop(this.ringGeo[a.kind], this.ringMat);
    ring.position.y = 0.04;
    const root = new THREE.Group();
    root.add(model.root);
    this.dynamicGroup.add(root, ring);
    v = {
      kind: a.kind,
      person,
      fork,
      root,
      materials: model.materials,
      ring,
      x: a.x,
      y: a.y,
      heading: a.heading,
      walked: 0,
      amp: 0,
      carryW: 0,
      reachW: 0,
      reachUp: 0,
      forkY: 0.1,
      init: false,
    };
    this.agents.set(a.id, v);
    return v;
  }

  /** The bin an agent is working at right now (taking from or putting into), if any. */
  private workSlot(s: SimState, a: Agent): Slot | null {
    const t = a.task;
    if (!t || !((a.phase === "load" && t.kind === "pick") || (a.phase === "unload" && t.kind === "putaway"))) return null;
    const bin = s.stock[t.sku]?.bin;
    return bin ? binSlot(s, bin) : null;
  }

  private updateAgents(s: SimState, ov: Overlay3D, dt: number) {
    const live = new Set<number>();
    const k = 1 - Math.exp(-dt * 12);
    const kp = Math.min(1, dt * 6);
    for (const a of s.agents) {
      live.add(a.id);
      const v = this.agentView(a);
      const work = this.workSlot(s, a);
      // Face the shelf while working at it; otherwise face the way the sim says.
      let heading = a.heading;
      if (work) heading = Math.atan2(work.cz - wz(a.y), work.cx - wx(a.x));
      // Smooth the 10 Hz sim steps into continuous motion.
      const jump = Math.hypot(a.x - v.x, a.y - v.y);
      const px = v.x;
      const py = v.y;
      if (!v.init || jump > 3) {
        v.x = a.x;
        v.y = a.y;
        v.heading = heading;
        v.init = true;
      } else {
        v.x += (a.x - v.x) * k;
        v.y += (a.y - v.y) * k;
        let dh = heading - v.heading;
        dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        v.heading += dh * Math.min(1, k * 0.8);
      }
      const moved = Math.hypot(v.x - px, v.y - py);
      v.walked += moved;
      const moving = dt > 0 && moved / dt > 0.15;
      v.amp += ((moving ? 1 : 0) - v.amp) * kp;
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
      if (v.person) this.posePerson(v, v.person, a, work, kp);
      else if (v.fork) this.poseForklift(v, v.fork, a, work, dt, moving);
    }
    for (const [id, v] of this.agents) {
      if (live.has(id)) continue;
      this.dynamicGroup.remove(v.root, v.ring);
      disposeTree(v.root);
      this.agents.delete(id);
    }
  }

  private posePerson(v: AgentView, p: PersonModel, a: Agent, work: Slot | null, kp: number) {
    const carrying = a.carrying > 0;
    v.carryW += ((carrying && !work ? 1 : 0) - v.carryW) * kp;
    v.reachW += ((work ? 1 : 0) - v.reachW) * kp;
    if (work) v.reachUp = THREE.MathUtils.clamp((work.base + 0.25 - 0.6) / 1.2, 0, 1);
    p.carry.visible = carrying;
    const ph = (v.walked / 1.35) * Math.PI * 2;
    const amp = v.amp;
    for (let i = 0; i < 2; i++) {
      const pi = ph + i * Math.PI;
      p.hips[i].rotation.z = Math.sin(pi) * 0.42 * amp;
      p.knees[i].rotation.z = -Math.max(0, Math.cos(pi)) * 0.8 * amp - 0.04;
      // Arms: swing while walking, hold the carton in front, or reach into the shelf
      const swing = -Math.sin(pi) * 0.38 * amp * (1 - v.carryW);
      const reach = 1.0 + v.reachUp * 1.4 + Math.sin(this.time * 4 + i * 1.7) * 0.12;
      const sh = swing * (1 - v.reachW) + v.carryW * 0.45 * (1 - v.reachW) + v.reachW * reach;
      const el = (0.22 + 0.12 * amp) * (1 - v.carryW) * (1 - v.reachW) + v.carryW * 1.15 * (1 - v.reachW) + v.reachW * (0.35 - v.reachUp * 0.2);
      p.shoulders[i].rotation.z = sh;
      p.elbows[i].rotation.z = el;
    }
    p.body.position.y = Math.abs(Math.sin(ph)) * 0.035 * amp;
    // Carton travels with the hands when reaching to put it on the shelf
    if (carrying) {
      const up = v.reachW * (0.15 + v.reachUp * 0.6);
      p.carry.position.set(0.32 + v.reachW * 0.12, 1.1 + up, 0);
    }
  }

  private poseForklift(v: AgentView, f: ForkliftModel, a: Agent, work: Slot | null, dt: number, moving: boolean) {
    let target = a.carrying > 0 ? 0.25 : 0.1;
    if (work) target = work.base + 0.1;
    v.forkY += (target - v.forkY) * Math.min(1, dt * 2.2);
    f.carriage.position.y = v.forkY;
    f.inner.position.y = Math.max(0, v.forkY - MAST_FREE);
    f.load.visible = a.carrying > 0;
    f.wheels.forEach((w, i) => (w.rotation.z = -v.walked / WHEEL_R[i]));
    const busy = moving || Math.abs(target - v.forkY) > 0.03;
    f.beacon.emissiveIntensity = busy ? (Math.sin(this.time * 14) > 0 ? 3 : 0.2) : 0.35;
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
    if (this.highlightMat) this.highlightMat.opacity = 0.45 + 0.2 * Math.sin(this.time * 5);
    if (this.routeTex) this.routeTex.offset.x = -this.time * 1.4;
    if (this.beacon) this.beacon.position.y = this.beacon.userData.y + Math.sin(this.time * 3) * 0.15;
  }

  /** A camera position that sees the bin's face from its aisle with nothing in between. */
  private viewFor(slot: Slot): { pos: THREE.Vector3; target: THREE.Vector3 } {
    const target = new THREE.Vector3(slot.cx + slot.nx * 0.5, slot.base + slot.height / 2, slot.cz + slot.nz * 0.5);
    const from = target.clone().add(new THREE.Vector3(slot.nx * 0.1, 0, slot.nz * 0.1));
    const tx = -slot.nz;
    const tz = slot.nx;
    const cands: { pos: THREE.Vector3; score: number }[] = [];
    for (const azDeg of [0, 20, -20, 40, -40, 60, -60, 75, -75, 85, -85]) {
      for (const elDeg of [35, 45, 55, 65, 75]) {
        for (const dist of [10, 13, 8]) {
          const az = (azDeg * Math.PI) / 180;
          const el = (elDeg * Math.PI) / 180;
          const hx = slot.nx * Math.cos(az) + tx * Math.sin(az);
          const hz = slot.nz * Math.cos(az) + tz * Math.sin(az);
          const pos = new THREE.Vector3(target.x + hx * Math.cos(el) * dist, target.y + Math.sin(el) * dist, target.z + hz * Math.cos(el) * dist);
          // Prefer square-on, about 40 degrees down, about 10 m away. Looking down
          // the aisle beats looking straight down onto the shelf.
          // Standing outside the walls puts the wall in the foreground.
          const outside = Math.abs(pos.x) > FLOOR_W / 2 - 0.5 || Math.abs(pos.z) > FLOOR_H / 2 - 0.5 ? 1.2 : 0;
          const score = (Math.abs(azDeg) / 90) * 0.6 + (Math.abs(elDeg - 40) / 45) * 1.2 + (Math.abs(dist - 10) / 10) * 0.3 + outside;
          cands.push({ pos, score });
        }
      }
    }
    cands.sort((p, q) => p.score - q.score);
    for (const c of cands) if (!this.blocked(from, c.pos)) return { pos: c.pos, target };
    return { pos: new THREE.Vector3(target.x + slot.nx * 3, target.y + 18, target.z + slot.nz * 3), target };
  }

  private buildLocate(s: SimState, sku: number | null, bin: string | null, route: Pt[] | null) {
    disposeTree(this.locateGroup);
    this.locateGroup.clear();
    this.routeTex?.dispose();
    this.routeTex = null;
    this.beacon = null;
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
    this.highlightMat = new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.4, depthWrite: false, toneMapped: false });
    const hl = new THREE.Mesh(boxGeo, this.highlightMat);
    // Solid frame round the bin (lines are only 1px wide), drawn on top of the rack.
    const fk = new Kit();
    const frameMat = new THREE.MeshBasicMaterial({ color: accent, toneMapped: false, depthTest: false, transparent: true, opacity: 0.95 });
    const hx = (sx + 0.12) / 2;
    const hy = slot.height / 2;
    const hz = (sz + 0.12) / 2;
    const t = 0.05;
    for (const y of [-hy, hy]) {
      fk.box(hx * 2, t, t, frameMat, 0, y, -hz).box(hx * 2, t, t, frameMat, 0, y, hz);
      fk.box(t, t, hz * 2, frameMat, -hx, y, 0).box(t, t, hz * 2, frameMat, hx, y, 0);
    }
    for (const x of [-hx, hx]) for (const z of [-hz, hz]) fk.box(t, hy * 2, t, frameMat, x, 0, z);
    const edges = fk.build(false, false);
    const cy = slot.base + slot.height / 2;
    hl.position.set(slot.cx, cy, slot.cz);
    edges.position.copy(hl.position);
    hl.renderOrder = 3;
    edges.traverse((o) => (o.renderOrder = 5));
    this.locateGroup.add(hl, edges);

    // Arrow bobbing above the rack
    const top = (slot.pallet ? R_HEIGHT : P_HEIGHT) + 0.9;
    const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.8, 4).rotateX(Math.PI), new THREE.MeshBasicMaterial({ color: accent, toneMapped: false }));
    arrow.position.set(slot.cx, top, slot.cz);
    arrow.userData.y = top;
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.03, top - (slot.base + slot.height), 6),
      new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.5 }),
    );
    stem.position.set(slot.cx, (top + slot.base + slot.height) / 2, slot.cz);
    this.locateGroup.add(arrow, stem);
    this.beacon = arrow;
    // Label just above the bin, on its aisle side, so it stays in frame on the close-up.
    this.binLabel = { text: `${bin} · ${SKUS[sku].name}`, pos: new THREE.Vector3(slot.cx + slot.nx * 0.7, slot.base + slot.height + 0.25, slot.cz + slot.nz * 0.7) };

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
        new THREE.MeshBasicMaterial({
          map: this.routeTex,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4,
          toneMapped: false,
        }),
      );
      ribbon.renderOrder = 4;
      this.locateGroup.add(ribbon);
      const end = route[route.length - 1];
      const start = route[0];
      const ringMat = new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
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

    // Fly the camera to it, from the aisle side with a clear line of sight.
    if (changedSku) {
      this.standing = null;
      this.flight = this.viewFor(slot);
    }
  }
}

function squareGeo(size: number): THREE.BufferGeometry {
  const h = size / 2;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute([-h, 0, -h, h, 0, -h, h, 0, h, -h, 0, h], 3));
  return g;
}
