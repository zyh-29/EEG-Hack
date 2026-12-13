/**
 * The store in 3D. Plain three.js, outside React. It owns no simulation state:
 * every frame the simulator hands it the same StoreSim the 2D plan draws from.
 *
 * World units: one unit is one grid cell (about half a metre). Cell (x, y) is
 * world (x, height, y), so the front wall with the doors is at +z.
 *
 * Everything is built in code (no model files). Static parts are merged into a
 * handful of meshes per material; products, people and carts are instanced.
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { ExtraViews, type Pose } from "../shared/extra-views";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import type { Aim, AlertLevel, ConcealmentEvent, Shopper, StoreSim } from "./engine";
import type { Camera, Kiosk, Rect, Shelf, StoreLayout } from "./layout";
import {
  Batch,
  atlasMaterial,
  batchMesh,
  beltTexture,
  boardGeometry,
  bottleGeometry,
  boxGeometry,
  canGeometry,
  color,
  floorTexture,
  garmentGeometry,
  hash,
  kioskTexture,
  menuTexture,
  pegboardTexture,
  priceStripTexture,
  productAtlas,
  rng,
  screenTexture,
  signTexture,
  tileOffset,
  type FloorZone,
} from "./models3d";
import { Crowd, cartGeometry, cartWireMaterial, type PersonIn } from "./people3d";
import { fitNear } from "../depth";
import { FreeMove } from "../shared/free-move";
import { ALERT_COLOR, aisleLabelSpots, paintHeat, sectionRect, type Flagged, type Theme } from "./render";

export type Preset = "overview" | "iso" | "follow";

export interface Frame3D {
  layout: StoreLayout;
  sim: StoreSim | null;
  theme: Theme;
  now: number;
  dt: number;
  heat: boolean;
  cones: boolean;
  detections: boolean;
  flagged: Flagged;
  focus: ConcealmentEvent | null;
  selected: string | null;
  found: { shelfId: string; section: number; route: { x: number; y: number }[] | null } | null;
  /** An extra view follows the flagged shopper, so the main one stays put on a new alert. */
  flaggedInPane: boolean;
}

const SHELF_H = 3.6;
const LEVELS = [0.32, 1.14, 1.96, 2.78];
const FRIDGE_H = 3.9;
const FRIDGE_LEVELS = [0.42, 1.06, 1.7, 2.34, 2.98];
const RACK_H = 3;
const WALL_H = 6;
const FRONT_H = 1.4;
const CEIL_H = 10;
const CAM_H = 5.4;
/** Just under the camera housing. */
const CCTV_Y = CAM_H - 0.35;
const PERSON_H = 3.6;
const KIOSK_H = 3.2;
const MAX_PEOPLE = 112;
/** Incidents kept for watching again. */
const MAX_CLIPS = 12;
type Frame = { t: number; people: PersonIn[] };
type Clip = { id: number; shopperId: number; cameraId: string; x: number; z: number; from: number; to: number; frames: Frame[] | null };

const shelfHeight = (s: Shelf) => (s.kind === "fridge" ? FRIDGE_H : s.kind === "rack" ? RACK_H : SHELF_H);

function disposeTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose();
    const m = mesh.material;
    for (const x of Array.isArray(m) ? m : m ? [m] : []) {
      for (const v of Object.values(x)) if (v instanceof THREE.Texture) v.dispose();
      x.dispose();
    }
  });
}

/** One camera's moving parts: the head that pans, its cone, and where the cone was last drawn. */
interface CamView {
  cam: Camera;
  head: THREE.Group | null;
  led: THREE.Mesh | null;
  sheet: THREE.Mesh;
  fan: THREE.Mesh;
  lines: THREE.Line;
  drawn: Aim | null;
  /** The alert it is following someone for, or null. */
  alert: AlertLevel | null;
}

/** A product instance: which shape mesh it is in, and its index there. */
interface Slot {
  kind: number;
  idx: number;
}

/** One product section on a shelf: its product instances and the stock tag(s). */
interface Section {
  productId: string;
  max: number;
  fallback: number;
  /** Instances in the order they disappear as stock runs out (last first). */
  slots: Slot[];
  matrices: THREE.Matrix4[];
  tags: number[];
  shown: number;
  status: number;
}

/** Product shapes, one instanced mesh each. */
const BOX = 0;
const BOTTLE = 1;
const CAN = 2;
const GARMENT = 3;

interface ProdInst {
  m: THREE.Matrix4;
  tile: number;
  tint: THREE.Color;
}

/** Shelf-local frame: `a` runs along the shelf, `c` across it (centre line at 0). */
interface SFrame {
  vertical: boolean;
  len: number;
  t: number;
  x0: number;
  z0: number;
}

function sframe(r: { x: number; y: number; w: number; h: number }): SFrame {
  const vertical = r.h >= r.w;
  return { vertical, len: vertical ? r.h : r.w, t: vertical ? r.w : r.h, x0: r.x, z0: r.y };
}

function at(F: SFrame, a: number, c: number): [number, number] {
  return F.vertical ? [F.x0 + F.t / 2 + c, F.z0 + a] : [F.x0 + a, F.z0 + F.t / 2 + c];
}

/** A box in shelf-local coordinates. */
function fbox(b: Batch, F: SFrame, a0: number, a1: number, c0: number, c1: number, y0: number, y1: number, col: THREE.Color = WHITE, uv?: [number, number]) {
  const [x, z] = at(F, (a0 + a1) / 2, (c0 + c1) / 2);
  const da = Math.abs(a1 - a0);
  const dc = Math.abs(c1 - c0);
  b.box(x, (y0 + y1) / 2, z, F.vertical ? dc : da, y1 - y0, F.vertical ? da : dc, col, 0, uv);
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
const WHITE = new THREE.Color(1, 1, 1);

interface Batches {
  paint: Batch;
  metal: Batch;
  glow: Batch;
  glass: Batch;
  peg: Batch;
  price: Batch;
  belt: Batch;
  screen: Batch;
  ceiling: Batch;
  ceilingGlow: Batch;
}

const hsl = (hue: number, sat: number, light: number) => new THREE.Color().setHSL(hue / 360, sat, light);
const C = (hex: number | string) => (typeof hex === "number" ? new THREE.Color(hex) : color(hex));

export class StoreScene3D {
  onPick: (id: string | null) => void = () => {};

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(42, 1, 0.3, 700);
  private controls: OrbitControls;
  readonly free: FreeMove;
  /** The other angles shown next to the main view. */
  readonly extra: ExtraViews;
  /** Preset the main view still stands on; framed again when the view changes shape. */
  private framed: "overview" | "iso" | null = null;
  private current: Frame3D | null = null;
  /** The flagged shopper an extra view would follow: the open alert's person, if still in the store. */
  flaggedId: number | null = null;
  /** Who each following view is on, and how far it still has to pan. */
  private follows = new Map<string, { id: number; lag: THREE.Vector3; target: THREE.Vector3; at: number }>();
  private observer: ResizeObserver;
  private labels: HTMLDivElement;
  private labelPool: HTMLDivElement[] = [];
  private width = 0;
  private height = 0;
  private envTex: THREE.Texture | null = null;
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;

  private layout: StoreLayout | null = null;
  private theme: Theme | null = null;
  private statics = new THREE.Group();
  private ceiling = new THREE.Group();
  private conesGroup = new THREE.Group();
  private sections: Section[] = [];
  private prodMeshes: THREE.InstancedMesh[] = [];
  private tagMesh: THREE.InstancedMesh | null = null;
  private pickMesh: THREE.InstancedMesh | null = null;
  private pickOwner: string[] = [];
  private cameraMeshes: THREE.Object3D[] = [];
  private camViews: CamView[] = [];
  private statusColors: THREE.Color[] = [];
  private beltTex: THREE.Texture | null = null;
  private doors: { cx: number; cz: number; w: number; left: THREE.Object3D; right: THREE.Object3D; open: number }[] = [];
  private staff: PersonIn[] = [];
  private shelfRects: { x: number; y: number; w: number; h: number }[] = [];
  /** Hanging signs, so the ones between the camera and what it looks at can fade. */
  private signs: { mat: THREE.MeshBasicMaterial; box: THREE.Box3; shown: WeakMap<THREE.Camera, number> }[] = [];
  private ray = new THREE.Ray();

  private heatCanvas = document.createElement("canvas");
  private heatTex: THREE.CanvasTexture;
  private heatPlane: THREE.Mesh;
  private heatAt = 0;

  private crowd: Crowd;
  /** The last half minute of people, by sim time, for replaying an incident. */
  private history: { t: number; people: PersonIn[] }[] = [];
  /** A second crowd, drawn only in replay views. */
  private replayCrowd: Crowd;
  private replayRing: THREE.Mesh;
  private replay: { shopperId: number; from: number; to: number; t0: number; ms: number; at: THREE.Vector3; cameraId: string; startedNow: boolean; frames: Frame[] | null } | null = null;
  /** Each incident's stretch of history, kept once it is over so it can be watched again. */
  private clips = new Map<number, Clip>();
  /** Incidents whose stretch is still being recorded. */
  private recording: Clip[] = [];
  private ringOn: boolean[] = [];
  private markerOn = false;
  private people: PersonIn[] = [];

  private rings: THREE.Mesh[] = [];
  private beams: THREE.Mesh[] = [];
  private marker: THREE.Mesh;
  private highlight: THREE.Mesh;
  private outline: THREE.LineSegments;
  private pin: THREE.Group;
  private route = new THREE.Group();
  private routeKey: unknown = null;
  private dashTex: THREE.CanvasTexture;

  private fly: { from: THREE.Vector3; fromT: THREE.Vector3; to: () => { pos: THREE.Vector3; target: THREE.Vector3 } | null; t0: number; dur: number } | null = null;
  private followId: number | null = null;
  private lastFocus: number | null = null;
  private down: { x: number; y: number; t: number } | null = null;
  private raycaster = new THREE.Raycaster();
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpV = new THREE.Vector3();
  private tmpS = new THREE.Vector3();

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.className = "block size-full touch-none";
    host.append(this.renderer.domElement);
    this.labels = document.createElement("div");
    this.labels.className = "pointer-events-none absolute inset-0 overflow-hidden";
    host.append(this.labels);

    // Warm interior light: sky/ground fill, one shadow-casting key light, and a
    // soft studio environment for reflections on metal and glass.
    this.hemi = new THREE.HemisphereLight(0xfff3e2, 0x6d6862, 1.05);
    this.sun = new THREE.DirectionalLight(0xfff0dc, 2.3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.radius = 3;
    this.scene.add(this.hemi, this.sun, this.sun.target);
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const room = new RoomEnvironment();
      this.envTex = pmrem.fromScene(room, 0.04).texture;
      room.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      pmrem.dispose();
      this.scene.environment = this.envTex;
      this.scene.environmentIntensity = 0.35;
    } catch {
      // Reflections are a nicety.
    }
    this.scene.add(this.statics, this.ceiling, this.conesGroup, this.route);

    // Heat map: a canvas one pixel per cell, stretched over the floor.
    this.heatTex = new THREE.CanvasTexture(this.heatCanvas);
    this.heatTex.colorSpace = THREE.SRGBColorSpace;
    this.heatTex.magFilter = THREE.LinearFilter;
    this.heatTex.minFilter = THREE.LinearFilter;
    this.heatTex.generateMipmaps = false;
    this.heatPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: this.heatTex, transparent: true, depthWrite: false, opacity: 0.9, toneMapped: false }),
    );
    this.heatPlane.renderOrder = 2;
    this.heatPlane.visible = false;
    this.scene.add(this.heatPlane);

    this.crowd = new Crowd(MAX_PEOPLE);
    this.scene.add(this.crowd.group);
    this.replayCrowd = new Crowd(MAX_PEOPLE);
    this.replayCrowd.group.visible = false;
    this.scene.add(this.replayCrowd.group);

    // Alert rings and beams (a few, reused), the alert spot marker.
    const ringGeo = new THREE.RingGeometry(0.85, 1.15, 40).rotateX(-Math.PI / 2);
    const beamGeo = new THREE.CylinderGeometry(0.7, 0.7, 14, 20, 1, true).translate(0, 7, 0);
    for (let i = 0; i < 4; i++) {
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
      ring.visible = false;
      ring.renderOrder = 3;
      const beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
      beam.visible = false;
      this.rings.push(ring);
      this.beams.push(beam);
      this.scene.add(ring, beam);
    }
    this.marker = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.marker.visible = false;
    this.scene.add(this.marker);
    this.replayRing = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    this.replayRing.renderOrder = 3;
    this.replayRing.visible = false;
    this.scene.add(this.replayRing);

    // Find-an-item: a glowing box around the shelf, a pin over the section, an outline for the selected shelf.
    this.highlight = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
      new THREE.MeshBasicMaterial({ color: 0x0071e3, transparent: true, opacity: 0.2, depthWrite: false, toneMapped: false }),
    );
    this.highlight.visible = false;
    this.outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)),
      new THREE.LineBasicMaterial({ color: 0x0071e3, toneMapped: false }),
    );
    this.outline.visible = false;
    this.pin = new THREE.Group();
    const pinMat = new THREE.MeshStandardMaterial({ color: 0xff3b30, roughness: 0.4, emissive: 0x551010 });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.2, 16).rotateX(Math.PI).translate(0, 0.6, 0), pinMat);
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 12).translate(0, 1.4, 0), pinMat);
    this.pin.add(cone, ball);
    this.pin.visible = false;
    this.scene.add(this.highlight, this.outline, this.pin);

    // Moving dashes along a route.
    const dash = document.createElement("canvas");
    dash.width = 64;
    dash.height = 16;
    const dctx = dash.getContext("2d")!;
    dctx.fillStyle = "#ffffff";
    dctx.beginPath();
    dctx.moveTo(8, 2);
    dctx.lineTo(40, 2);
    dctx.lineTo(52, 8);
    dctx.lineTo(40, 14);
    dctx.lineTo(8, 14);
    dctx.lineTo(20, 8);
    dctx.closePath();
    dctx.fill();
    this.dashTex = new THREE.CanvasTexture(dash);
    this.dashTex.wrapS = THREE.RepeatWrapping;
    this.dashTex.colorSpace = THREE.SRGBColorSpace;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.1;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    this.controls.minDistance = 3;
    this.controls.maxDistance = 170;
    this.controls.screenSpacePanning = false;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener("start", () => {
      this.fly = null;
      this.framed = null;
    });

    this.free = new FreeMove(this.camera, this.controls, {
      speed: 6,
      center: () => new THREE.Vector3((this.layout?.w ?? 0) / 2, 1.5, (this.layout?.h ?? 0) / 2),
      radius: () => (this.layout ? Math.hypot(this.layout.w, this.layout.h) / 2 : 30),
      floor: 0.6,
      onTake: () => {
        this.fly = null;
        this.followId = null;
        this.framed = null;
      },
      onOff: () => this.preset("overview", null, new Map()),
    });

    this.extra = new ExtraViews(this.renderer, this.scene, {
      fov: this.camera.fov,
      near: this.camera.near,
      far: this.camera.far,
      minDistance: this.controls.minDistance,
      maxDistance: this.controls.maxDistance,
      maxPolarAngle: this.controls.maxPolarAngle,
      pose: (angle, aspect) => this.anglePose(angle, aspect),
      before: (camera, angle) => {
        // Keep clear whatever the view is centred on: the followed person, or the spot on the floor it points at.
        const followed = this.follows.get(angle)?.target;
        const dir = camera.getWorldDirection(new THREE.Vector3());
        const goal = followed ?? camera.position.clone().addScaledVector(dir, dir.y < -0.05 ? camera.position.y / -dir.y : 30);
        // A CCTV view looks out through its own cone: leave the cones out of it.
        this.stageReplay(angle.startsWith("replay:"));
        this.dress(camera, this.current?.dt ?? 0, !!this.current?.cones && !angle.startsWith("cam:") && !angle.startsWith("replay:cam"), [goal]);
      },
    });
    this.renderer.domElement.addEventListener("pointerdown", this.onDown);
    this.renderer.domElement.addEventListener("pointerup", this.onUp);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(host);
    this.resize();
  }

  dispose(): void {
    this.observer.disconnect();
    this.renderer.domElement.removeEventListener("pointerdown", this.onDown);
    this.renderer.domElement.removeEventListener("pointerup", this.onUp);
    this.extra.dispose();
    this.free.dispose();
    this.controls.dispose();
    this.crowd.dispose();
    this.replayCrowd.dispose();
    disposeTree(this.scene);
    this.envTex?.dispose();
    this.heatTex.dispose();
    this.dashTex.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
    this.labels.remove();
  }

  private resize = () => {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.framed) this.preset(this.framed, null, new Map());
  };

  /* ---------------- Camera ---------------- */

  preset(p: Preset, sim: StoreSim | null, flagged: Flagged): void {
    const L = this.layout;
    if (!L) return;
    if (p === "follow") {
      const list = sim?.shoppers ?? [];
      if (list.length === 0) return;
      const pref = list.find((s) => flagged.has(s.id));
      let next = pref;
      if (!next) {
        const i = list.findIndex((s) => s.id === this.followId);
        next = list[(i + 1) % list.length];
      }
      this.startFollow(next.id, sim);
      return;
    }
    this.followId = null;
    this.framed = p;
    const pose = this.wholeStore(L, p, this.camera.aspect > 0 ? this.camera.aspect : 1.6);
    this.flyTo(() => pose);
  }

  /** Far enough back to fit the whole floor. */
  private wholeStore(L: StoreLayout, from: "overview" | "iso" | "back", aspect: number): Pose {
    const c = new THREE.Vector3(L.w / 2, 0, L.h / 2);
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const d = Math.max(L.w / 2 / (tan * aspect), L.h / 2 / tan) * 1.1;
    const pos =
      from === "overview"
        ? new THREE.Vector3(c.x, d * Math.sin(1.1), c.z + d * Math.cos(1.1))
        : from === "iso"
          ? new THREE.Vector3(c.x - d * 0.42, d * 0.5, c.z + d * 0.5)
          : new THREE.Vector3(c.x + d * 0.42, d * 0.5, c.z - d * 0.5);
    return { pos, target: c };
  }

  /** Where an extra view stands for one of the angles from angleOptions(). */
  private anglePose(angle: string, aspect: number): Pose | null {
    const L = this.layout;
    if (!L) return null;
    if (angle.startsWith("cam:")) {
      const placed = L.cameras.find((c) => c.id === angle.slice(4));
      if (!placed) return this.wholeStore(L, "overview", aspect);
      // Look where it points now: it may have turned to follow someone.
      const live = this.current?.sim?.layout === L ? this.current.sim.aims.get(placed.id) : undefined;
      const cam = { ...placed, ...live };
      const a = THREE.MathUtils.degToRad(cam.angle);
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      // The layout's fov is the width of the view; three.js wants the height.
      const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(Math.min(cam.fov, 150) / 2)) / aspect);
      return {
        pos: new THREE.Vector3(cam.x, CCTV_Y, cam.y).addScaledVector(dir, 0.7),
        target: new THREE.Vector3(cam.x, 0, cam.y).addScaledVector(dir, Math.max(3, cam.range * 0.6)),
        fov: THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(half) * 2, 25, 95),
        locked: true,
      };
    }
    if (angle.startsWith("replay:")) {
      const r = this.replay;
      if (!r) return { ...this.wholeStore(L, "overview", aspect), locked: true };
      // Through the camera that caught it, or close behind the person.
      if (angle === "replay:cam") {
        const pose = this.anglePose(`cam:${r.cameraId}`, aspect);
        if (pose) return pose;
      }
      const target = r.at.clone().setY(1.1);
      return { pos: target.clone().add(new THREE.Vector3(-1.5, 8, 3)), target, locked: true };
    }
    if (angle === "follow" || angle.startsWith("flagged")) {
      const followed = this.follows.get(angle);
      const list = this.current?.sim?.shoppers ?? [];
      // Only the flagged person: with no one flagged, show the whole store rather than some random shopper.
      const s = angle === "follow" ? (list.find((x) => x.id === followed?.id) ?? list[0]) : list.find((x) => x.id === this.flaggedId);
      if (!s) {
        this.follows.delete(angle);
        return { ...this.wholeStore(L, angle === "flagged" ? "overview" : "iso", aspect), locked: true };
      }
      const target = this.glide(angle, s);
      const off = angle === "flagged:side" ? new THREE.Vector3(9, 5, 2) : angle === "flagged:front" ? new THREE.Vector3(-2, 7, -9) : new THREE.Vector3(0, 13, 11);
      return { pos: target.clone().add(off), target, locked: true };
    }
    if (angle === "front") {
      const spots = [...L.counters.map((r) => ({ x: r.x, w: r.w, z: r.y + r.h / 2 })), ...L.doors.map((d) => ({ x: d.x, w: d.w, z: L.h }))];
      if (spots.length === 0) return this.wholeStore(L, "overview", aspect);
      const x0 = Math.min(...spots.map((r) => r.x));
      const x1 = Math.max(...spots.map((r) => r.x + r.w));
      const z = spots.reduce((n, r) => n + r.z, 0) / spots.length;
      const d = Math.max(16, ((x1 - x0) / 2 / (Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * aspect)) * 1.1);
      const target = new THREE.Vector3((x0 + x1) / 2, 0, z);
      return { pos: target.clone().add(new THREE.Vector3(0, d * 0.6, d * 0.8)), target };
    }
    return this.wholeStore(L, angle === "iso" || angle === "back" ? angle : "overview", aspect);
  }

  /** Keeps up with a person; when the person changes, pans over instead of jumping. */
  private glide(angle: string, s: Shopper): THREE.Vector3 {
    const now = this.current?.now ?? 0;
    const person = new THREE.Vector3(s.x + s.ox, 1.2, s.y + s.oy);
    let f = this.follows.get(angle);
    if (!f || now - f.at > 1000) {
      f = { id: s.id, lag: new THREE.Vector3(), target: person.clone(), at: now };
      this.follows.set(angle, f);
    } else if (f.id !== s.id) {
      f.id = s.id;
      f.lag.copy(f.target).sub(person);
    }
    f.lag.multiplyScalar(Math.exp(-Math.max(0, now - f.at) / 350));
    f.at = now;
    return f.target.copy(person).add(f.lag).clone();
  }

  private startFollow(id: number, sim: StoreSim | null) {
    this.framed = null;
    this.followId = id;
    this.flyTo(() => {
      const s = sim?.shoppers.find((x) => x.id === id);
      if (!s) return null;
      const target = new THREE.Vector3(s.x + s.ox, 1.8, s.y + s.oy);
      return { pos: target.clone().add(new THREE.Vector3(0, 15, 14)), target };
    });
  }

  private flyTo(to: () => { pos: THREE.Vector3; target: THREE.Vector3 } | null, dur = 1100) {
    this.fly = { from: this.camera.position.clone(), fromT: this.controls.target.clone(), to, t0: performance.now(), dur };
  }

  private updateCamera(now: number, dt: number, sim: StoreSim | null) {
    if (this.fly) {
      const goal = this.fly.to();
      if (!goal) this.fly = null;
      else {
        const k = Math.min(1, (now - this.fly.t0) / this.fly.dur);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        this.camera.position.lerpVectors(this.fly.from, goal.pos, e);
        this.controls.target.lerpVectors(this.fly.fromT, goal.target, e);
        if (k >= 1) this.fly = null;
      }
    } else if (this.followId !== null) {
      const s = sim?.shoppers.find((x) => x.id === this.followId);
      if (!s) this.followId = null;
      else {
        const goal = this.tmpV.set(s.x + s.ox, 1.8, s.y + s.oy).sub(this.controls.target);
        goal.multiplyScalar(1 - Math.exp(-dt * 5));
        this.controls.target.add(goal);
        this.camera.position.add(goal);
      }
    }
    const L = this.layout;
    if (L && !this.free.active) {
      const t = this.controls.target;
      t.x = THREE.MathUtils.clamp(t.x, -4, L.w + 4);
      t.z = THREE.MathUtils.clamp(t.z, -4, L.h + 4);
      t.y = THREE.MathUtils.clamp(t.y, 0, 8);
    }
    this.free.update();
    this.controls.update();
    this.free.limit();
    if (this.camera.position.y < 0.6) this.camera.position.y = 0.6;
    fitNear(this.camera, this.free.depthTarget(), 0.3);
  }

  /* ---------------- Picking ---------------- */

  private onDown = (e: PointerEvent) => {
    this.down = { x: e.clientX, y: e.clientY, t: performance.now() };
  };

  private onUp = (e: PointerEvent) => {
    const d = this.down;
    this.down = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || performance.now() - d.t > 500) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const targets: THREE.Object3D[] = [...this.cameraMeshes];
    if (this.pickMesh) targets.push(this.pickMesh);
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    if (!hit) return this.onPick(null);
    if (hit.object === this.pickMesh && hit.instanceId !== undefined) return this.onPick(this.pickOwner[hit.instanceId] || null);
    this.onPick((hit.object.userData.cameraId as string) ?? null);
  };

  /* ---------------- Building the store ---------------- */

  private build(L: StoreLayout, theme: Theme) {
    const firstTime = this.layout === null;
    disposeTree(this.statics);
    this.statics.clear();
    disposeTree(this.ceiling);
    this.ceiling.clear();
    disposeTree(this.conesGroup);
    this.conesGroup.clear();
    this.sections = [];
    this.doors = [];
    this.signs = [];
    this.staff = [];
    this.cameraMeshes = [];
    this.camViews = [];
    this.layout = L;
    this.theme = theme;
    this.routeKey = null;
    this.shelfRects = L.shelves.filter((s) => s.kind !== "rack");
    const dark = theme.dark;
    this.scene.background = new THREE.Color(dark ? 0x0d0d10 : 0xe6e8ec);
    this.statusColors = [color(theme.success), color(theme.warning), color(theme.danger)];
    (this.highlight.material as THREE.MeshBasicMaterial).color = color(theme.accent);
    (this.outline.material as THREE.LineBasicMaterial).color = color(theme.accent);

    // Key light: from the front-left, high, with a shadow box around the store.
    const span = Math.max(L.w, L.h);
    this.sun.position.set(L.w * 0.25, 55, L.h * 0.5 + 45);
    this.sun.target.position.set(L.w / 2, 0, L.h / 2);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -span * 0.62;
    sc.right = sc.top = span * 0.62;
    sc.near = 10;
    sc.far = 160;
    sc.updateProjectionMatrix();

    const B: Batches = {
      paint: new Batch(),
      metal: new Batch(),
      glow: new Batch(),
      glass: new Batch(),
      peg: new Batch(),
      price: new Batch(),
      belt: new Batch(),
      screen: new Batch(),
      ceiling: new Batch(),
      ceilingGlow: new Batch(),
    };
    const prods: ProdInst[][] = [[], [], [], []];
    const pick: { x: number; y: number; z: number; w: number; h: number; d: number; owner: string }[] = [];
    const tags: THREE.Matrix4[] = [];

    this.buildFloor(L, dark);
    this.buildShell(L, B);
    this.buildDoors(L, B);
    for (const c of L.counters) this.buildCounter(c, L, B);
    for (const f of L.fixtures) this.buildFixture(f, L, B);
    for (const s of L.shelves) {
      this.buildShelf(s, L, B, prods, tags);
      const h = shelfHeight(s);
      pick.push({ x: s.x + s.w / 2, y: h / 2, z: s.y + s.h / 2, w: s.w, h, d: s.h, owner: s.id });
    }
    for (const k of L.kiosks) {
      this.buildKiosk(k, theme);
      // A little wider than the stand, so it's easy to tap.
      pick.push({ x: k.x + 0.5, y: KIOSK_H / 2, z: k.y + 0.5, w: 1.6, h: KIOSK_H, d: 1.6, owner: k.id });
    }
    this.buildApparelWall(L, B, prods);
    this.buildCartCorral(L, B);
    this.buildSigns(L, theme);
    this.buildCeiling(L, B);

    // Merge the batches.
    const peg = pegboardTexture();
    const price = priceStripTexture();
    this.beltTex = beltTexture();
    const screen = screenTexture("pos");
    const mats = {
      paint: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0 }),
      metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.8 }),
      glow: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
      glass: new THREE.MeshStandardMaterial({ color: 0xd8eef6, transparent: true, opacity: 0.16, roughness: 0.05, metalness: 0.3, depthWrite: false }),
      peg: new THREE.MeshStandardMaterial({ map: peg, vertexColors: true, roughness: 0.8 }),
      price: new THREE.MeshStandardMaterial({ map: price, roughness: 0.5 }),
      belt: new THREE.MeshStandardMaterial({ map: this.beltTex, roughness: 0.85 }),
      screen: new THREE.MeshBasicMaterial({ map: screen, toneMapped: false }),
    };
    const add = (m: THREE.Mesh | null, group: THREE.Object3D = this.statics) => m && group.add(m);
    add(batchMesh(B.paint, mats.paint, { cast: true }));
    add(batchMesh(B.metal, mats.metal, { cast: true }));
    add(batchMesh(B.glow, mats.glow));
    add(batchMesh(B.peg, mats.peg, { cast: true }));
    add(batchMesh(B.price, mats.price));
    add(batchMesh(B.belt, mats.belt));
    add(batchMesh(B.screen, mats.screen));
    const glass = batchMesh(B.glass, mats.glass, { receive: false });
    if (glass) {
      glass.renderOrder = 1;
      this.statics.add(glass);
    }
    add(batchMesh(B.ceiling, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.5 })), this.ceiling);
    add(batchMesh(B.ceilingGlow, new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false })), this.ceiling);

    // Products: one instanced mesh per shape, the label atlas shared.
    const atlas = productAtlas();
    const geos = [boxGeometry(), bottleGeometry(), canGeometry(), garmentGeometry()];
    this.prodMeshes = geos.map((g, k) => {
      const list = prods[k];
      const n = Math.max(1, list.length);
      const mat =
        k === GARMENT
          ? new THREE.MeshStandardMaterial({ roughness: 0.92, side: THREE.DoubleSide })
          : atlasMaterial(atlas, { roughness: k === BOX ? 0.6 : 0.4, metalness: k === CAN ? 0.35 : 0 });
      if (k !== GARMENT) {
        const off = new Float32Array(n * 2);
        list.forEach((p, i) => {
          const [u, v] = tileOffset(p.tile);
          off[i * 2] = u;
          off[i * 2 + 1] = v;
        });
        g.setAttribute("tileOff", new THREE.InstancedBufferAttribute(off, 2));
      }
      const mesh = new THREE.InstancedMesh(g, mat, n);
      list.forEach((p, i) => {
        mesh.setMatrixAt(i, p.m);
        mesh.setColorAt(i, p.tint);
      });
      mesh.count = list.length;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.receiveShadow = true;
      mesh.castShadow = k === GARMENT;
      mesh.computeBoundingSphere();
      this.statics.add(mesh);
      return mesh;
    });
    // Keep each section's matrices so a slot can be shown again after a restock.
    for (const sec of this.sections) sec.matrices = sec.slots.map((s) => prods[s.kind][s.idx].m);

    // Stock-state tags on the kick plates.
    const tagMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ toneMapped: false }), Math.max(1, tags.length));
    tags.forEach((m, i) => {
      tagMesh.setMatrixAt(i, m);
      tagMesh.setColorAt(i, this.statusColors[0]);
    });
    tagMesh.count = tags.length;
    this.tagMesh = tagMesh;
    this.statics.add(tagMesh);

    // Invisible pick boxes, one per shelf and kiosk.
    const pickMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), Math.max(1, pick.length));
    this.pickOwner = [];
    pick.forEach((p, i) => {
      pickMesh.setMatrixAt(i, this.tmpM.compose(this.tmpV.set(p.x, p.y, p.z), this.tmpQ.identity(), this.tmpS.set(p.w, p.h, p.d)));
      this.pickOwner[i] = p.owner;
    });
    pickMesh.count = pick.length;
    pickMesh.visible = false;
    pickMesh.computeBoundingSphere();
    this.pickMesh = pickMesh;
    this.statics.add(pickMesh);

    this.buildCameras(L, theme);

    if (firstTime) {
      // Start on the overview, no flight.
      this.preset("overview", null, new Map());
      if (this.fly) {
        const goal = this.fly.to();
        if (goal) {
          this.camera.position.copy(goal.pos);
          this.controls.target.copy(goal.target);
        }
        this.fly = null;
      }
    }
  }

  private buildFloor(L: StoreLayout, dark: boolean) {
    const zones: FloorZone[] = [];
    for (const d of L.departments) for (const z of d.zones) zones.push({ ...z, kind: d.id === "apparel" ? "wood" : "tint", hue: d.hue });
    const cafe = L.fixtures.find((f) => /caf/i.test(f.label ?? ""));
    if (cafe) {
      // The café floor: its counter plus the tables near it.
      let x0 = cafe.x;
      let y0 = cafe.y;
      let x1 = cafe.x + cafe.w;
      let y1 = cafe.y + cafe.h;
      for (const f of L.fixtures) {
        if (f.label || Math.hypot(f.x - cafe.x, f.y - cafe.y) > 9) continue;
        x0 = Math.min(x0, f.x);
        y0 = Math.min(y0, f.y);
        x1 = Math.max(x1, f.x + f.w);
        y1 = Math.max(y1, f.y + f.h);
      }
      zones.push({ x: Math.max(0.5, x0 - 0.5), y: y0 - 0.5, w: x1 - x0 + 1, h: y1 - y0 + 1, kind: "wood" });
    }
    for (const d of L.doors) zones.push({ x: d.x, y: L.h - 3, w: d.w, h: 2.5, kind: "mat" });
    const tex = floorTexture(L.w, L.h, zones, dark, 1536);
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(L.w, L.h).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.32, metalness: 0.02, envMapIntensity: 0.8 }),
    );
    floor.position.set(L.w / 2, 0, L.h / 2);
    floor.receiveShadow = true;
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(L.w * 6, L.h * 6).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: dark ? 0x111114 : 0xd9dbe0 }),
    );
    ground.position.set(L.w / 2, -0.05, L.h / 2);
    this.statics.add(floor, ground);
    this.heatPlane.scale.set(L.w, 1, L.h);
    this.heatPlane.position.set(L.w / 2, 0.04, L.h / 2);
  }

  /** Walls: tall at the back and sides, cut low at the front so you can see in. */
  private buildShell(L: StoreLayout, B: Batches) {
    const wall = C(0xf1ede6);
    const base = C(0x5d5f63);
    const cut = C(0x2b2c30);
    const trim = C(0xb9bcc2);
    const T = 0.5;
    const tall = (x0: number, z0: number, w: number, d: number) => {
      B.paint.slab(x0, z0, w, d, 0, WALL_H - 0.04, wall);
      B.paint.slab(x0, z0, w, d, WALL_H - 0.04, 0.08, cut);
      // Rubber base and a mid trim line on the inner faces.
      const inX = w > d;
      if (inX) {
        const zf = z0 < L.h / 2 ? z0 + d : z0 - 0.02;
        B.paint.slab(x0 + T, zf, w - 2 * T, 0.02, 0, 0.3, base);
        B.paint.slab(x0 + T, zf, w - 2 * T, 0.02, 4.2, 0.08, trim);
      } else {
        const xf = x0 < L.w / 2 ? x0 + w : x0 - 0.02;
        B.paint.slab(xf, z0, 0.02, d - T, 0, 0.3, base);
        B.paint.slab(xf, z0, 0.02, d - T, 4.2, 0.08, trim);
      }
    };
    tall(0, 0, L.w, T);
    tall(0, T, T, L.h - T);
    tall(L.w - T, T, T, L.h - T);
    // Department colour bands along the back wall above the fridges.
    for (const d of L.departments) for (const z of d.zones) {
      if (z.y > 2) continue;
      B.paint.slab(z.x + 0.2, T, z.w - 0.4, 0.03, 4.4, 1.1, hsl(d.hue, 0.45, 0.46));
    }
    // Front: a low storefront base with a dark "section cut" cap, glazing mullions stubs.
    const doors = [...L.doors].sort((a, b) => a.x - b.x);
    let x0 = T;
    const front = (a: number, b: number) => {
      if (b - a <= 0.01) return;
      B.paint.slab(a, L.h - T, b - a, T, 0, FRONT_H - 0.04, wall);
      B.paint.slab(a, L.h - T, b - a, T, FRONT_H - 0.04, 0.08, cut);
      B.paint.slab(a, L.h - T - 0.02, b - a, 0.02, 0, 0.3, base);
    };
    for (const d of doors) {
      front(x0, d.x);
      x0 = d.x + d.w;
    }
    front(x0, L.w - T);
  }

  /** Sliding glass doors with frames and a lit sign; they open when someone is near. */
  private buildDoors(L: StoreLayout, B: Batches) {
    const frame = C(0x8e9298);
    const z = L.h - 0.25;
    for (const d of L.doors) {
      const H = 4.4;
      // The frame is a little deeper than the wall it sits in, so their faces don't coincide.
      const fz = L.h - 0.53;
      const fd = 0.55;
      B.metal.slab(d.x - 0.1, fz, 0.2, fd, 0, H, frame);
      B.metal.slab(d.x + d.w - 0.1, fz, 0.2, fd, 0, H, frame);
      B.metal.slab(d.x - 0.1, fz, d.w + 0.2, fd, H, 0.3, frame);
      // Track on the floor.
      B.metal.slab(d.x, L.h - 0.32, d.w, 0.14, 0, 0.03, C(0x8e9197));
      const entrance = d.kind === "entrance";
      const { tex, aspect } = signTexture(entrance ? "ENTRANCE" : "EXIT", { bg: entrance ? "#1f7a45" : "#3a3d42", fg: "#ffffff" });
      const sh = 0.42;
      const sign = new THREE.Mesh(boardGeometry(Math.min(d.w - 0.3, sh * aspect), sh, 0.06), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
      sign.position.set(d.x + d.w / 2, H + 0.25, L.h - 0.5 - 0.05);
      const sign2 = sign.clone();
      sign2.position.z = L.h + 0.03;
      this.statics.add(sign, sign2);
      // Two glass leaves, each a group so it can slide.
      const mk = () => {
        const g = new THREE.Group();
        const w = d.w / 2;
        const glass = new THREE.Mesh(
          new THREE.BoxGeometry(w - 0.12, H - 0.3, 0.04),
          new THREE.MeshStandardMaterial({ color: 0xcfe9f3, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.3, depthWrite: false }),
        );
        glass.position.set(0, H / 2, 0);
        glass.renderOrder = 1;
        const fm = new THREE.MeshStandardMaterial({ color: 0x5a5e64, roughness: 0.35, metalness: 0.8 });
        const stile = new THREE.BoxGeometry(0.06, H - 0.1, 0.07);
        const rail = new THREE.BoxGeometry(w, 0.1, 0.07);
        const s1 = new THREE.Mesh(stile, fm);
        s1.position.set(-w / 2 + 0.03, H / 2, 0);
        const s2 = new THREE.Mesh(stile.clone(), fm);
        s2.position.set(w / 2 - 0.03, H / 2, 0);
        const r1 = new THREE.Mesh(rail, fm);
        r1.position.set(0, 0.1, 0);
        const r2 = new THREE.Mesh(rail.clone(), fm);
        r2.position.set(0, H - 0.05, 0);
        g.add(glass, s1, s2, r1, r2);
        return g;
      };
      const left = mk();
      const right = mk();
      left.position.set(d.x + d.w / 4, 0, z);
      right.position.set(d.x + (3 * d.w) / 4, 0, z);
      this.statics.add(left, right);
      this.doors.push({ cx: d.x + d.w / 2, cz: L.h - 0.5, w: d.w, left, right, open: 0 });
    }
  }

  /** Checkout lanes (long counters) and self-checkouts (one-cell counters). */
  private buildCounter(c: Rect, L: StoreLayout, B: Batches) {
    const lane = c.h > 1 || c.w > 1;
    const F = sframe(c);
    const t = F.t;
    const len = F.len;
    // The customer side is where the engine puts the pay spot: the right/east side if free.
    const blocked = (x: number, y: number) =>
      [...L.counters, ...L.fixtures, ...L.shelves].some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
    const cust = F.vertical ? (blocked(c.x + c.w, c.y + Math.floor(c.h / 2)) ? -1 : 1) : 1;
    const body = C(0xe9e7e3);
    const kick = C(0x3b3d42);
    const steel = C(0xc9ccd1);
    const darkC = C(0x1c1d20);
    if (lane) {
      fbox(B.paint, F, 0.05, len - 0.05, -t / 2 + 0.05, t / 2 - 0.05, 0, 0.16, kick);
      fbox(B.paint, F, 0.05, len - 0.05, -t / 2 + 0.05, t / 2 - 0.05, 0.16, 1.72, body);
      // Accent panel on the customer face.
      fbox(B.paint, F, 0.15, len * 0.68, cust * (t / 2 - 0.05), cust * (t / 2 - 0.03), 0.4, 1.5, C(0x56606e));
      fbox(B.metal, F, 0.02, len - 0.02, -t / 2 + 0.02, t / 2 - 0.02, 1.72, 1.78, steel);
      // Belt with side rails.
      const b0 = 0.1;
      const b1 = len * 0.5;
      fbox(B.belt, F, b0, b1, -t * 0.3, t * 0.3, 1.78, 1.82, C(0xffffff), [1, (b1 - b0) * 2]);
      for (const s of [-1, 1]) fbox(B.metal, F, b0, b1, s * t * 0.3, s * t * 0.36, 1.78, 1.86, steel);
      // Scanner: flat glass with a glowing line, and a tower.
      fbox(B.paint, F, len * 0.53, len * 0.66, -t * 0.32, t * 0.32, 1.78, 1.8, darkC);
      fbox(B.glow, F, len * 0.58, len * 0.6, -t * 0.25, t * 0.25, 1.8, 1.805, C(0xff3b30));
      fbox(B.paint, F, len * 0.53, len * 0.56, -t * 0.32, t * 0.1, 1.78, 2.2, darkC);
      // Register screen on a post, facing the cashier; customer display and card reader on the other side.
      const reg = len * 0.62;
      fbox(B.metal, F, reg - 0.03, reg + 0.03, -cust * t * 0.42, -cust * t * 0.36, 1.78, 2.5, steel);
      fbox(B.paint, F, reg - 0.32, reg + 0.32, -cust * t * 0.36, -cust * t * 0.3, 2.3, 2.75, darkC);
      fbox(B.screen, F, reg - 0.29, reg + 0.29, -cust * t * 0.3, -cust * t * 0.29, 2.33, 2.72, C(0xffffff));
      fbox(B.metal, F, reg - 0.03, reg + 0.03, cust * t * 0.38, cust * t * 0.44, 1.78, 2.3, steel);
      fbox(B.paint, F, reg - 0.14, reg + 0.14, cust * t * 0.3, cust * t * 0.42, 2.25, 2.5, darkC);
      fbox(B.screen, F, reg - 0.12, reg + 0.12, cust * t * 0.42, cust * t * 0.43, 2.28, 2.47, C(0xffffff));
      // Bagging carousel with white bags.
      const bag0 = len * 0.72;
      fbox(B.paint, F, bag0, len - 0.03, -t / 2 + 0.03, t / 2 - 0.03, 1.5, 1.56, steel);
      const [bx, bz] = at(F, (bag0 + len) / 2, 0);
      B.metal.cyl(bx, 1.56, bz, 0.04, 0.9, steel);
      for (let i = 0; i < 3; i++) {
        const ang = (i / 3) * Math.PI * 2 + 0.3;
        B.paint.box(bx + Math.cos(ang) * 0.22, 2.05, bz + Math.sin(ang) * 0.22, 0.22, 0.45, 0.22, C(0xf7f7f5), -ang);
      }
      // Lane light pole with its number, on the cashier side at the start of the belt.
      const [px, pz] = at(F, 0.12, -cust * (t / 2 - 0.08));
      B.metal.cyl(px, 1.78, pz, 0.04, 3.2, steel);
      B.glow.box(px, 5.05, pz, 0.36, 0.14, 0.36, C(0xfff6d8));
      const num = (c.label ?? "").replace(/\D+/g, "") || "•";
      const { tex } = signTexture(num, { bg: "#22262c", fg: "#ffffff", h: 96 });
      const sign = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.42), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
      sign.position.set(px, 5.4, pz);
      this.statics.add(sign);
      // Cashier on the other side, facing the customer side.
      const [sx, sz] = at(F, reg, -cust * (t / 2 + 0.55));
      this.staff.push({ id: -1 - this.staff.length, x: sx, z: sz, action: "staff", backpack: false, items: 0, look: null, yaw: F.vertical ? (cust > 0 ? 0 : Math.PI) : Math.PI / 2, uniform: "#2c5a7a" });
    } else {
      // Self-checkout kiosk: cabinet, scanner bed, angled touchscreen, bag stand, number light.
      const cx = c.x + c.w / 2;
      const cz = c.y + c.h / 2;
      B.paint.box(cx, 0.08, cz, 0.84, 0.16, 0.74, kick);
      B.paint.box(cx, 0.955, cz, 0.84, 1.59, 0.74, body);
      B.metal.box(cx, 1.78, cz, 0.88, 0.06, 0.78, steel);
      // The customer stands on the +x side (where the engine puts the pay spot).
      B.paint.box(cx + 0.08, 1.82, cz, 0.4, 0.03, 0.5, darkC);
      B.glow.box(cx + 0.08, 1.84, cz, 0.03, 0.005, 0.3, C(0xff3b30));
      B.metal.box(cx - 0.3, 2.15, cz, 0.06, 0.7, 0.06, steel);
      const scr = new THREE.Mesh(boardGeometry(0.62, 0.46, 0.04), new THREE.MeshBasicMaterial({ map: screenTexture("self"), toneMapped: false }));
      scr.position.set(cx - 0.24, 2.6, cz);
      scr.rotation.order = "YXZ";
      scr.rotation.y = Math.PI / 2;
      scr.rotation.x = -0.4;
      this.statics.add(scr);
      // Bag stand beside it, and a number light on a pole.
      B.metal.box(cx, 1.4, cz - 0.62, 0.5, 0.04, 0.04, steel);
      B.metal.cyl(cx, 0, cz - 0.62, 0.03, 1.42, steel);
      B.paint.box(cx, 1.15, cz - 0.62, 0.34, 0.5, 0.3, C(0xf7f7f5));
      B.metal.cyl(cx - 0.32, 1.84, cz + 0.3, 0.025, 1.6, steel);
      B.glow.box(cx - 0.32, 3.5, cz + 0.3, 0.18, 0.18, 0.18, C(0x34c759));
    }
    if (c.label && !lane) this.hangingSign(c.label, c.x + c.w / 2, c.y + c.h / 2, 5.6, { bg: "#22262c", fg: "#ffffff" });
  }

  /** Café, pharmacy, guest services, service counters and café tables. */
  private buildFixture(f: Rect, L: StoreLayout, B: Batches) {
    const label = f.label ?? "";
    const cx = f.x + f.w / 2;
    const cz = f.y + f.h / 2;
    const steel = C(0xc9ccd1);
    if (!label && f.w === 1 && f.h === 1) {
      // Café table with two chairs.
      const top = C(0xe8e2d6);
      const dark = C(0x2a2b2f);
      B.paint.cyl(cx, 0, cz, 0.26, 0.04, dark);
      B.metal.cyl(cx, 0.04, cz, 0.04, 1.42, steel);
      B.paint.cyl(cx, 1.44, cz, 0.46, 0.06, top);
      const wood = C(0x9a6b43);
      for (const s of [-1, 1]) {
        const x = cx + s * 0.68;
        B.paint.box(x, 0.9, cz, 0.42, 0.06, 0.42, wood);
        B.paint.box(x + s * 0.2, 1.35, cz, 0.05, 0.85, 0.42, wood);
        for (const [dx, dz] of [[-0.17, -0.17], [-0.17, 0.17], [0.17, -0.17], [0.17, 0.17]]) B.metal.box(x + dx, 0.44, cz + dz, 0.04, 0.88, 0.04, dark);
      }
      return;
    }
    // Which side staff stand on: away from the middle of the store.
    const F = sframe(f);
    const mid = F.vertical ? L.w / 2 : L.h / 2;
    const centre = F.vertical ? cx : cz;
    const back = centre < mid ? -1 : 1;
    const t = F.t;
    const len = F.len;
    const kick = C(0x3b3d42);
    const staffAt = (a: number, uniform: string, gap = 0.5) => {
      const [sx, sz] = at(F, a, back * (t / 2 + gap));
      const yaw = F.vertical ? (back > 0 ? Math.PI : 0) : back > 0 ? -Math.PI / 2 : Math.PI / 2;
      this.staff.push({ id: -1 - this.staff.length, x: sx, z: sz, action: "staff", backpack: false, items: 0, look: null, yaw, uniform });
    };
    if (/caf/i.test(label)) {
      const wood = C(0x8a5a36);
      fbox(B.paint, F, 0, len, -t / 2, t / 2, 0, 0.14, kick);
      fbox(B.paint, F, 0, len, -t / 2, t / 2, 0.14, 1.8, wood);
      fbox(B.paint, F, -0.05, len + 0.05, -t / 2 - 0.05, t / 2 + 0.05, 1.8, 1.88, C(0xf1ede6));
      // Pastry case: glass box with a lit inside and pastries.
      fbox(B.glass, F, len * 0.08, len * 0.45, -t / 2 + 0.05, t / 2 - 0.05, 1.88, 2.5);
      fbox(B.glow, F, len * 0.08 + 0.02, len * 0.45 - 0.02, -t / 2 + 0.06, t / 2 - 0.06, 2.47, 2.49, C(0xfff2d0));
      const r = rng(hash(f.id));
      for (let i = 0; i < 10; i++) {
        const [px, pz] = at(F, len * (0.1 + r() * 0.32), (r() - 0.5) * t * 0.6);
        B.paint.box(px, 1.95, pz, 0.14, 0.08, 0.12, C([0xd4a15c, 0xb5733a, 0xf0d9a8, 0x6b3a1e][i % 4]));
      }
      // Espresso machine, grinder, cups.
      const [ex, ez] = at(F, len * 0.68, back * t * 0.15);
      B.metal.box(ex, 2.25, ez, 0.75, 0.74, 0.45, steel);
      B.paint.box(ex, 2.65, ez, 0.75, 0.06, 0.45, C(0x1c1d20));
      for (const dx of [-0.18, 0.18]) B.paint.box(ex + (F.vertical ? 0 : dx), 2.05, ez + (F.vertical ? dx : 0) - back * 0.2 * (F.vertical ? 0 : 1), 0.08, 0.1, 0.08, C(0x1c1d20));
      const [gx, gz] = at(F, len * 0.86, back * t * 0.15);
      B.paint.box(gx, 2.2, gz, 0.22, 0.64, 0.22, C(0x1c1d20));
      for (let i = 0; i < 4; i++) {
        const [ux, uz] = at(F, len * 0.55 + i * 0.12, -back * t * 0.25);
        B.paint.cyl(ux, 1.88, uz, 0.05, 0.12, C(0xfafafa), 0.06);
      }
      // Menu board hanging behind, pendant lights over the counter.
      const [mx, mz] = at(F, len / 2, back * (t / 2 + 0.3));
      const menu = new THREE.Mesh(boardGeometry(Math.min(len, 4), 2, 0.08), new THREE.MeshBasicMaterial({ map: menuTexture(), toneMapped: false }));
      menu.position.set(mx, 4.8, mz);
      if (F.vertical) menu.rotation.y = Math.PI / 2;
      this.statics.add(menu);
      for (let i = 0; i < 3; i++) {
        const [lx, lz] = at(F, len * (0.2 + i * 0.3), 0);
        B.ceiling.cyl(lx, 3.2, lz, 0.01, CEIL_H - 3.2, C(0x222222));
        B.paint.cyl(lx, 2.95, lz, 0.22, 0.28, C(0x2a2b2f), 0.06);
        B.glow.cyl(lx, 2.93, lz, 0.18, 0.03, C(0xffe2a8));
      }
      staffAt(len * 0.6, "#2e4a3a");
      return;
    }
    if (/pharm/i.test(label)) {
      const white = C(0xf4f4f2);
      const green = C(0x2f7d62);
      fbox(B.paint, F, 0, len, -t / 2, t / 2, 0, 0.14, kick);
      fbox(B.paint, F, 0, len, -t / 2, t / 2, 0.14, 2.0, white);
      fbox(B.paint, F, 0, len, -back * (t / 2), -back * (t / 2 + 0.02), 1.2, 1.5, green);
      fbox(B.paint, F, -0.04, len + 0.04, -t / 2 - 0.04, t / 2 + 0.04, 2.0, 2.08, C(0xd7d3cc));
      // Glass partitions between windows, a lit canopy.
      for (let a = 0; a <= len + 0.01; a += len / 4) fbox(B.metal, F, a - 0.04, a + 0.04, -t / 2, t / 2, 2.08, 3.6, steel);
      fbox(B.glass, F, 0, len, -back * 0.05, back * 0.05, 2.08, 3.6);
      fbox(B.paint, F, -0.1, len + 0.1, -t / 2 - 0.2, t / 2 + 0.2, 3.6, 3.9, white);
      fbox(B.glow, F, -0.1, len + 0.1, -back * (t / 2 + 0.2), -back * (t / 2 + 0.21), 3.62, 3.88, C(0xe9fff4));
      // Prescription bins: shallow, on the face of the wall half a cell behind the counter.
      const binA = len * 0.05;
      const r = rng(hash(f.id));
      for (let row = 0; row < 4; row++) {
        for (let a = binA; a < len - 0.3; a += 0.42) {
          const [bx, bz] = at(F, a + 0.2, back * (t / 2 + 0.44));
          B.paint.box(bx, 1.4 + row * 0.55, bz, F.vertical ? 0.1 : 0.38, 0.4, F.vertical ? 0.38 : 0.1, C(r() < 0.5 ? 0x4f8fdb : r() < 0.5 ? 0xf2f2f2 : 0xf0b429));
        }
      }
      this.hangingSign("PICK UP", ...at(F, len * 0.25, -back * (t / 2 + 0.2)), 4.6, { bg: "#2f7d62", fg: "#ffffff", h: 0.5 });
      this.hangingSign("DROP OFF", ...at(F, len * 0.75, -back * (t / 2 + 0.2)), 4.6, { bg: "#2f7d62", fg: "#ffffff", h: 0.5 });
      this.hangingSign(label.replace(/ counter/i, "").toUpperCase(), cx, cz, 6.4, { bg: "#ffffff", fg: "#1f5e49" });
      staffAt(len * 0.3, "#f4f4f4", 0.25);
      staffAt(len * 0.72, "#f4f4f4", 0.25);
      return;
    }
    const electronics = /electr/i.test(label);
    // Service counter: laminate body, a top, screens; electronics gets lit glass cases.
    const body = C(electronics ? 0x2b2e33 : 0xeeebe5);
    fbox(B.paint, F, 0, len, -t / 2, t / 2, 0, 0.14, kick);
    fbox(B.paint, F, 0, len, -t / 2, t / 2, 0.14, electronics ? 1.2 : 1.9, body);
    if (electronics) {
      fbox(B.glass, F, 0.05, len - 0.05, -t / 2 + 0.04, t / 2 - 0.04, 1.2, 1.95);
      fbox(B.glow, F, 0.07, len - 0.07, -t / 2 + 0.06, t / 2 - 0.06, 1.2, 1.22, C(0xe8f2ff));
      fbox(B.metal, F, 0.02, len - 0.02, -t / 2 + 0.02, t / 2 - 0.02, 1.95, 1.99, steel);
      const r = rng(hash(f.id));
      for (let a = 0.3; a < len - 0.2; a += 0.5) {
        const [px, pz] = at(F, a, (r() - 0.5) * 0.2);
        B.paint.box(px, 1.26, pz, F.vertical ? 0.2 : 0.22, 0.04, F.vertical ? 0.22 : 0.2, C(r() < 0.5 ? 0x111214 : 0xd9dbe0));
      }
    } else {
      fbox(B.paint, F, -0.04, len + 0.04, -t / 2 - 0.04, t / 2 + 0.04, 1.9, 1.98, C(0x6b4a33));
    }
    for (let a = len * 0.25; a < len; a += len * 0.5) {
      const [sx, sz] = at(F, a, back * 0.15);
      B.paint.box(sx, 2.25, sz, F.vertical ? 0.06 : 0.55, 0.38, F.vertical ? 0.55 : 0.06, C(0x1c1d20));
      // The picture: a thin sheet on the monitor's face, too thin for its edges to show.
      const [px, pz] = at(F, a, back * 0.15 - back * 0.034);
      B.screen.box(px, 2.25, pz, F.vertical ? 0.01 : 0.5, 0.32, F.vertical ? 0.5 : 0.01, C(0xffffff));
      staffAt(a, electronics ? "#2c5a7a" : "#2c5a7a");
    }
    if (label) this.hangingSign(label.toUpperCase(), cx, cz, 5.6, { bg: "#22262c", fg: "#ffffff", h: 0.6 });
  }

  /** A tablet on a stand, with a sign above it. Built facing +z, then turned. */
  private buildKiosk(k: Kiosk, theme: Theme) {
    const g = new THREE.Group();
    const body = new THREE.MeshStandardMaterial({ color: 0xf2f3f5, roughness: 0.4, metalness: 0.1 });
    const part = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, tilt = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.rotation.x = tilt;
      m.castShadow = m.receiveShadow = true;
      g.add(m);
      return m;
    };
    part(new THREE.CylinderGeometry(0.48, 0.5, 0.08, 28), new THREE.MeshStandardMaterial({ color: 0x3b3d42, roughness: 0.5, metalness: 0.4 }), 0, 0.04, 0);
    part(new THREE.BoxGeometry(0.26, 2.2, 0.14), body, 0, 1.15, -0.08);
    const tilt = -0.3;
    part(new THREE.BoxGeometry(1.02, 1.34, 0.1), new THREE.MeshStandardMaterial({ color: 0x1c1d20, roughness: 0.3, metalness: 0.3 }), 0, 2.5, 0, tilt);
    const screen = part(new THREE.PlaneGeometry(0.92, 1.23), new THREE.MeshBasicMaterial({ map: kioskTexture(theme.accent), toneMapped: false }), 0, 2.5 - Math.sin(tilt) * 0.056, Math.cos(tilt) * 0.056, tilt);
    screen.castShadow = screen.receiveShadow = false;
    g.position.set(k.x + 0.5, 0, k.y + 0.5);
    g.rotation.y = Math.PI / 2 - (k.facing * Math.PI) / 180;
    this.statics.add(g);
    this.hangingSign("STORE GUIDE", k.x + 0.5, k.y + 0.5, 4.5, { bg: theme.accent, fg: "#ffffff", h: 0.75, tilt: 0.5 });
  }

  /** A two-sided sign hanging from the ceiling on cables, tilted up a little to read from above. */
  private hangingSign(text: string, x: number, z: number, y: number, o: { bg: string; fg: string; sub?: string; h?: number; tilt?: number; yaw?: number }) {
    const { tex, aspect } = signTexture(text, { bg: o.bg, fg: o.fg, sub: o.sub });
    const h = o.h ?? 0.8;
    const w = h * aspect;
    const g = new THREE.Group();
    const panel = new THREE.Mesh(boardGeometry(w, h, 0.06), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, transparent: true }));
    panel.rotation.x = -(o.tilt ?? 0.35);
    g.add(panel);
    g.position.set(x, y, z);
    if (o.yaw) g.rotation.y = o.yaw;
    this.statics.add(g);
    g.updateMatrixWorld(true);
    this.signs.push({ mat: panel.material, box: new THREE.Box3().setFromObject(panel).expandByScalar(0.1), shown: new WeakMap() });
    // Cables up to the ceiling only show with the ceiling (not in the cutaway from above).
    const cables = new THREE.Group();
    const cable = new THREE.CylinderGeometry(0.012, 0.012, CEIL_H - y, 4).translate(0, (CEIL_H - y) / 2, 0);
    const cm = new THREE.MeshBasicMaterial({ color: 0x444444 });
    for (const s of [-1, 1]) {
      const c = new THREE.Mesh(s < 0 ? cable : cable.clone(), cm);
      c.position.set(s * w * 0.4, h / 2 - 0.05, 0);
      cables.add(c);
    }
    cables.position.copy(g.position);
    cables.rotation.copy(g.rotation);
    this.ceiling.add(cables);
  }

  private buildShelf(s: Shelf, L: StoreLayout, B: Batches, prods: ProdInst[][], tags: THREE.Matrix4[]) {
    const n = Math.max(1, s.products.length);
    const aisle = L.aisles.find((a) => a.id === s.aisle);
    const dept = L.departments.find((d) => d.id === aisle?.dept);
    const hue = dept?.hue ?? 210;
    const style = productStyle(aisle?.dept ?? "", aisle?.name ?? "", s.kind ?? "shelf");
    const addP = (kind: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, tile: number, tint: THREE.Color) => {
      const q = new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
      prods[kind].push({ m: new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(sx, sy, sz)), tile, tint });
      return { kind, idx: prods[kind].length - 1 };
    };
    const addTag = (x: number, z: number, sx: number, sz: number, y = 0.08) =>
      tags.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, 0.1, sz))) - 1;
    const scatter = (sec: Section, order: Slot[]) => {
      // Empty in a scattered order, so a half-empty shelf looks picked over, not cut in half.
      const seed = hash(sec.productId);
      sec.slots = order
        .map((o, j) => ({ o, k: (Math.imul(j + 1, 2654435761) ^ seed) >>> 0 }))
        .sort((a, b) => a.k - b.k)
        .map((x) => x.o);
      this.sections.push(sec);
    };
    const metal = C(0xb8bcc3);
    const deck = C(0xd9dbdf);
    const kick = C(0x4a4d53);

    if (s.kind === "rack") {
      // Round apparel rack: weighted base, pole, ring, hangers and garments.
      const cx = s.x + s.w / 2;
      const cz = s.y + s.h / 2;
      const r = Math.min(s.w, s.h) / 2 - 0.2;
      const top = 2.75;
      B.paint.cyl(cx, 0, cz, 0.34, 0.07, kick);
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
        B.metal.box(cx + Math.cos(a) * 0.35, 0.05, cz + Math.sin(a) * 0.35, 0.7, 0.05, 0.06, metal, -a);
      }
      B.metal.cyl(cx, 0, cz, 0.045, top, metal);
      const ring = new THREE.TorusGeometry(r, 0.03, 6, 40).rotateX(Math.PI / 2);
      B.metal.add(ring, new THREE.Matrix4().makeTranslation(cx, top, cz), metal);
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2;
        B.metal.box(cx + (Math.cos(a) * r) / 2, top, cz + (Math.sin(a) * r) / 2, r, 0.03, 0.03, metal, -a);
      }
      const count = 18;
      const per = Math.max(1, Math.floor(count / n));
      s.products.forEach((p, pi) => {
        const base = productColor(p.id);
        const lenY = 1.05 + ((hash(p.id) >> 4) % 50) / 100;
        const sec: Section = { productId: p.id, max: p.max, fallback: p.stock, slots: [], matrices: [], tags: [], shown: -1, status: -1 };
        const order: Slot[] = [];
        for (let k = 0; k < per; k++) {
          const th = ((pi * per + k) / (per * n)) * Math.PI * 2;
          const c = base.clone().offsetHSL(((k % 3) - 1) * 0.02, 0, ((k % 4) - 1.5) * 0.04);
          // Hanger hook, then the garment hanging radially.
          B.metal.box(cx + Math.cos(th) * r, top - 0.06, cz + Math.sin(th) * r, 0.03, 0.12, 0.03, metal);
          B.paint.box(cx + Math.cos(th) * r, top - 0.14, cz + Math.sin(th) * r, 0.42, 0.03, 0.03, C(0x222222), -th);
          order.push(addP(GARMENT, cx + Math.cos(th) * r, top - 0.13, cz + Math.sin(th) * r, 0.52, lenY, 1, -th, 0, c));
        }
        sec.tags.push(addTag(cx, cz + 0.36, 0.5, 0.05, 0.1));
        scatter(sec, order);
      });
      return;
    }

    const F = sframe(s);
    const fridge = s.kind === "fridge";
    const H = fridge ? FRIDGE_H : SHELF_H;
    const t = F.t;
    const len = F.len;
    // Faces that hold products: both long sides, or only the side facing the room for fridges.
    let faces: (-1 | 1)[] = [-1, 1];
    if (fridge) {
      const mid = F.vertical ? s.x + s.w / 2 : s.y + s.h / 2;
      const centre = F.vertical ? L.w / 2 : L.h / 2;
      faces = [centre > mid ? 1 : -1];
    }
    const levels = fridge ? FRIDGE_LEVELS : LEVELS;

    if (fridge) {
      const f = faces[0];
      const cabinet = C(0x2e3136);
      const liner = C(0xf2f5f7);
      // Cabinet: back, ends, base, canopy.
      fbox(B.paint, F, 0, len, -f * t / 2, -f * (t / 2 - 0.08), 0, H, cabinet);
      fbox(B.paint, F, 0.04, len - 0.04, -f * (t / 2 - 0.08), -f * (t / 2 - 0.1), 0.3, H - 0.4, liner);
      for (const a of [0, len - 0.08]) fbox(B.paint, F, a, a + 0.08, -t / 2, t / 2, 0, H, cabinet);
      fbox(B.paint, F, 0, len, -t / 2, t / 2, 0, 0.3, cabinet);
      fbox(B.paint, F, -0.02, len + 0.02, -t / 2, t / 2 + 0.06, H - 0.4, H, cabinet);
      fbox(B.paint, F, 0.1, len - 0.1, f * (t / 2 + 0.06), f * (t / 2 + 0.07), H - 0.34, H - 0.06, hsl(hue, 0.5, 0.4));
      fbox(B.glow, F, 0.1, len - 0.1, -f * 0.1, f * 0.3, H - 0.42, H - 0.4, C(0xf4fbff));
      // Wire shelves.
      for (const ly of levels.slice(1)) fbox(B.metal, F, 0.08, len - 0.08, -f * (t / 2 - 0.1), f * (t / 2 - 0.12), ly - 0.03, ly, metal);
      // Doors: frame, glass, handle; LED strips at each mullion.
      const nd = Math.max(1, Math.round(len / 2));
      const dw = len / nd;
      const fc = f * (t / 2 - 0.02);
      for (let i = 0; i < nd; i++) {
        // Stop short of the cabinet's end panels.
        const a0 = Math.max(0.02, i * dw);
        const a1 = Math.min(len - 0.02, (i + 1) * dw);
        const frame = C(0x3c4046);
        fbox(B.metal, F, a0, a0 + 0.07, fc - 0.03, fc + 0.03, 0.3, H - 0.4, frame);
        fbox(B.metal, F, a1 - 0.07, a1, fc - 0.03, fc + 0.03, 0.3, H - 0.4, frame);
        fbox(B.metal, F, a0, a1, fc - 0.03, fc + 0.03, 0.3, 0.4, frame);
        fbox(B.metal, F, a0, a1, fc - 0.03, fc + 0.03, H - 0.5, H - 0.4, frame);
        fbox(B.glass, F, a0 + 0.07, a1 - 0.07, fc - 0.01, fc + 0.01, 0.4, H - 0.5);
        fbox(B.metal, F, a1 - 0.2, a1 - 0.16, fc + f * 0.06, fc + f * 0.1, 1.2, 2.8, C(0xd0d3d8));
        fbox(B.glow, F, a0 + 0.08, a0 + 0.11, fc - f * 0.06, fc - f * 0.04, 0.45, H - 0.55, C(0xeaf6ff));
      }
    } else {
      // Gondola: kick plate, base deck, pegboard spine with uprights, shelves with price channels, top cap.
      fbox(B.paint, F, 0.02, len - 0.02, -t / 2 + 0.03, t / 2 - 0.03, 0, 0.14, kick);
      fbox(B.paint, F, 0.02, len - 0.02, -t / 2 + 0.02, t / 2 - 0.02, 0.14, levels[0], deck);
      fbox(B.peg, F, 0.03, len - 0.03, -0.04, 0.04, 0, H, C(0xffffff), [len * 2, H * 2]);
      const bays = Math.max(1, Math.round(len / 2.4));
      for (let i = 0; i <= bays; i++) {
        const a = Math.min(len - 0.04, Math.max(0.04, (i / bays) * len));
        fbox(B.metal, F, a - 0.04, a + 0.04, -0.07, 0.07, 0, H + 0.02, metal);
      }
      for (const f of faces) {
        for (const ly of levels.slice(1)) {
          fbox(B.metal, F, 0.04, len - 0.04, f * 0.05, f * (t / 2 - 0.02), ly - 0.04, ly, deck);
          fbox(B.price, F, 0.04, len - 0.04, f * (t / 2 - 0.02), f * (t / 2 + 0.005), ly - 0.12, ly, C(0xffffff), [len, 1]);
        }
        fbox(B.price, F, 0.04, len - 0.04, f * (t / 2 - 0.02), f * (t / 2 + 0.005), levels[0] - 0.12, levels[0], C(0xffffff), [len, 1]);
      }
      fbox(B.metal, F, 0, len, -0.09, 0.09, H, H + 0.06, metal);
      // End caps at both ends: a panel in the department colour and promo stock facing the cross aisle.
      if (len >= 3) {
        const capC = hsl(hue, 0.52, 0.44);
        for (const e of [-1, 1]) {
          const a0 = e < 0 ? -0.42 : len;
          const a1 = e < 0 ? 0 : len + 0.42;
          fbox(B.paint, F, a0, a1, -t / 2 + 0.03, t / 2 - 0.03, 0, 0.14, kick);
          fbox(B.paint, F, a0, a1, -t / 2, t / 2, 0.14, 0.3, deck);
          const back0 = e < 0 ? -0.06 : len;
          // Between the kick plate and the coloured header, which cover the rest.
          fbox(B.paint, F, back0, back0 + 0.06, -t / 2, t / 2, 0.14, H - 0.55, deck);
          fbox(B.paint, F, a0, a1, -t / 2 - 0.02, t / 2 + 0.02, H - 0.55, H + 0.1, capC);
          for (const ly of [1.1, 1.9]) fbox(B.metal, F, a0, a1, -t / 2 + 0.02, t / 2 - 0.02, ly - 0.04, ly, deck);
          const tile = hash(s.id + e) % 64;
          for (const ly of [0.3, 1.1, 1.9]) {
            for (let k = 0; k < 2; k++) {
              const c = (k - 0.5) * (t * 0.46);
              const [x, z] = at(F, (a0 + a1) / 2 + e * 0.02, c);
              const w = t * 0.42;
              addP(BOX, x, ly, z, F.vertical ? w : 0.3, 0.62, F.vertical ? 0.3 : w, 0, tile, new THREE.Color(1, 1, 1));
            }
          }
        }
      }
    }

    s.products.forEach((p, i) => {
      const r = sectionRect(s, i, n);
      const a0 = (F.vertical ? r.y : r.x) - (F.vertical ? s.y : s.x);
      const slen = F.vertical ? r.h : r.w;
      const h32 = hash(p.id);
      const pr = rng(h32);
      const shape = style.shapes[h32 % style.shapes.length];
      const tile = h32 % 64;
      const sec: Section = { productId: p.id, max: p.max, fallback: p.stock, slots: [], matrices: [], tags: [], shown: -1, status: -1 };
      const order: Slot[] = [];
      for (const f of faces) {
        const inner = fridge ? -f * (t / 2 - 0.12) : f * 0.06;
        const outer = fridge ? f * (t / 2 - 0.1) : f * (t / 2 - 0.03);
        const depth = Math.abs(outer - inner);
        for (let li = 0; li < levels.length; li++) {
          const ly = levels[li];
          const gap = (li + 1 < levels.length ? levels[li + 1] - 0.05 : fridge ? H - 0.55 : H - 0.1) - ly;
          let w: number;
          let h: number;
          let rows: number;
          let stack = 1;
          if (shape === BOTTLE) {
            w = style.small ? 0.13 + pr() * 0.05 : 0.18 + pr() * 0.08;
            h = Math.min(gap - 0.06, (style.small ? 0.32 : 0.55) + pr() * 0.2);
            rows = 1;
          } else if (shape === CAN) {
            w = 0.2 + pr() * 0.04;
            h = 0.24 + pr() * 0.06;
            rows = 1;
            stack = h * 2 + 0.02 < gap ? 2 : 1;
          } else {
            w = style.small ? 0.2 + pr() * 0.08 : 0.3 + pr() * 0.18;
            h = Math.min(gap - 0.06, (style.small ? 0.3 : 0.45) + pr() * 0.25);
            rows = style.flat ? 2 : 1;
          }
          const per = Math.max(1, Math.floor((slen - 0.06) / (w + 0.03)));
          const step = (slen - 0.06) / per;
          for (let k = 0; k < per; k++) {
            const a = a0 + 0.03 + step * (k + 0.5);
            for (let row = 0; row < rows; row++) {
              const c = rows === 1 ? (inner + outer) / 2 : inner + (outer - inner) * (row === 0 ? 0.72 : 0.28);
              const dd = rows === 1 ? depth * 0.9 : (depth / 2) * 0.88;
              const [x, z] = at(F, a, c);
              const tint = new THREE.Color().setScalar(0.92 + ((k * 7 + li * 3 + row) % 5) * 0.025);
              const variant = (tile + [0, 9, 0, 23, 41][(li + (k > per / 2 ? 1 : 0)) % 5]) % 64;
              for (let st = 0; st < stack; st++) {
                const y = ly + st * (h + 0.01);
                if (shape === BOX) order.push(addP(BOX, x, y, z, F.vertical ? dd : step * 0.9, h, F.vertical ? step * 0.9 : dd, 0, variant, tint));
                else {
                  const d = Math.min(step * 0.92, dd, w);
                  order.push(addP(shape, x, y, z, d, h, d, (k * 1.7) % 6.28, variant, tint));
                }
              }
            }
          }
        }
        // Stock-state tag on the kick plate.
        const [tx, tz] = at(F, a0 + slen / 2, f * (t / 2 + 0.01));
        sec.tags.push(F.vertical ? addTag(tx, tz, 0.03, slen * 0.86) : addTag(tx, tz, slen * 0.86, 0.03));
      }
      scatter(sec, order);
    });
  }

  /** Face-out wall racks along the side wall next to apparel. */
  private buildApparelWall(L: StoreLayout, B: Batches, prods: ProdInst[][]) {
    const dept = L.departments.find((d) => d.id === "apparel");
    if (!dept) return;
    const metal = C(0xb8bcc3);
    for (const z of dept.zones) {
      const right = L.w - 0.5 - (z.x + z.w);
      const left = z.x - 0.5;
      if (Math.min(right, left) > 6) continue;
      const east = right <= left;
      const wx = east ? L.w - 0.5 : 0.5;
      const s = east ? -1 : 1;
      // Slatwall panel.
      B.paint.slab(east ? wx - 0.06 : wx, z.y, 0.06, z.h, 0, 4.4, C(0xe6e1d8));
      for (let y = 0.4; y < 4.4; y += 0.25) B.paint.slab(east ? wx - 0.07 : wx + 0.06, z.y, 0.01, z.h, y, 0.02, C(0xc9c3b8));
      const r = rng(hash(dept.id + z.y));
      for (let zz = z.y + 1; zz < z.y + z.h - 1; zz += 2.2) {
        // Waterfall arm with five face-out garments, and a shelf of folded stock under it.
        B.metal.box(wx + s * 0.35, 3.1, zz, 0.7, 0.03, 0.03, metal);
        const c = new THREE.Color().setHSL(r(), 0.35 + r() * 0.3, 0.3 + r() * 0.35);
        for (let k = 0; k < 5; k++) {
          const m = new THREE.Matrix4().compose(
            new THREE.Vector3(wx + s * (0.15 + k * 0.1), 3.08, zz),
            new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, Math.PI / 2),
            new THREE.Vector3(0.62, 1.2, 1),
          );
          prods[GARMENT].push({ m, tile: 0, tint: c.clone().offsetHSL(0, 0, (k % 2) * 0.03) });
        }
        B.paint.box(wx + s * 0.3, 1.2, zz, 0.6, 0.05, 1.6, C(0xe6e1d8));
        for (let k = 0; k < 4; k++) B.paint.box(wx + s * 0.3, 1.27 + k * 0.08, zz - 0.5 + (k % 2) * 0.05, 0.5, 0.07, 0.55, C(0x3a4a6b).offsetHSL(0, 0, k * 0.03));
        for (let k = 0; k < 4; k++) B.paint.box(wx + s * 0.3, 1.27 + k * 0.08, zz + 0.4, 0.5, 0.07, 0.55, C(0x6b5a48).offsetHSL(0, 0, k * 0.03));
      }
    }
  }

  /** A row of nested carts beside the entrance. */
  private buildCartCorral(L: StoreLayout, B: Batches) {
    const door = L.doors.find((d) => d.kind === "entrance");
    if (!door) return;
    const zc = L.h - 1.4;
    const free = (x0: number, x1: number) =>
      x0 >= 0.6 && x1 <= L.w - 0.6 && ![...L.fixtures, ...L.counters, ...L.shelves].some((r) => r.x < x1 && r.x + r.w > x0 && r.y < zc + 0.7 && r.y + r.h > zc - 0.7);
    const n = 6;
    const span = 1.6 + (n - 1) * 0.42;
    let x0 = door.x - 0.6 - span;
    if (!free(x0, x0 + span)) {
      x0 = door.x + door.w + 0.6;
      if (!free(x0, x0 + span) || L.doors.some((d) => d !== door && d.x < x0 + span && d.x + d.w > x0)) return;
    }
    const { frame, wire } = cartGeometry();
    const wires = new Batch();
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < n; i++) {
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x0 + 0.8 + i * 0.42, 0, zc), new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, Math.PI), new THREE.Vector3(2, 2, 2));
      B.metal.add(frame, m, white);
      wires.add(wire, m, white, [1, 1]);
    }
    const mesh = batchMesh(wires, cartWireMaterial(), { receive: false });
    if (mesh) {
      mesh.renderOrder = 2;
      this.statics.add(mesh);
    }
    frame.dispose();
    wire.dispose();
  }

  /** Hanging department signs and aisle blade signs. */
  private buildSigns(L: StoreLayout, theme: Theme) {
    for (const d of L.departments) {
      const z = d.zones[0];
      if (!z) continue;
      const big = z.h > 6;
      this.hangingSign(d.name.toUpperCase(), z.x + z.w / 2, big ? z.y - 0.6 : z.y + z.h / 2, big ? 7.6 : 6.6, {
        bg: `hsl(${d.hue} 52% 38%)`,
        fg: "#ffffff",
        h: 1.7,
        tilt: 0.55,
      });
    }
    for (const a of aisleLabelSpots(L)) {
      const info = L.aisles.find((x) => x.id === a.aisle);
      const code = info?.code || String(a.aisle);
      this.hangingSign(code, a.x, a.bottom + 0.6, 5.4, { bg: theme.accent, fg: "#ffffff", sub: info?.name, h: 1.8, tilt: 0.7 });
    }
  }

  /** Open ceiling: steel joists, a duct and light fixtures. Hidden when looking from above. */
  private buildCeiling(L: StoreLayout, B: Batches) {
    const steel = C(0x5b6068);
    const duct = C(0xb5b9bf);
    // Roof deck and the walls above the cut line.
    const deck = C(0x8d9096);
    // Everything stays inside the walls, which butt together at the corners.
    const inW = L.w - 1;
    const inH = L.h - 1;
    B.ceiling.box(L.w / 2, CEIL_H + 0.65, L.h / 2, inW, 0.1, inH, deck);
    const wall = C(0xe4e0d9);
    const y0 = WALL_H + 0.04; // on top of the cut wall's dark cap
    const up = CEIL_H + 0.7 - y0;
    B.ceiling.slab(0, 0, L.w, 0.5, y0, up, wall);
    B.ceiling.slab(0, 0.5, 0.5, L.h - 0.5, y0, up, wall);
    B.ceiling.slab(L.w - 0.5, 0.5, 0.5, L.h - 0.5, y0, up, wall);
    B.ceiling.slab(0.5, L.h - 0.5, inW, 0.5, 5.2, CEIL_H + 0.7 - 5.2, C(0xd8dadd));
    for (let x = 6; x < L.w; x += 8) {
      B.ceiling.box(x, CEIL_H, L.h / 2, 0.18, 0.6, inH, steel);
      B.ceiling.box(x, CEIL_H - 0.28, L.h / 2, 0.5, 0.05, inH, steel);
    }
    for (let z = 4; z < L.h; z += 6) B.ceiling.box(L.w / 2, CEIL_H + 0.35, z, inW, 0.14, 0.12, steel);
    B.ceiling.add(new THREE.CylinderGeometry(0.5, 0.5, inW, 16).rotateZ(Math.PI / 2), new THREE.Matrix4().makeTranslation(L.w / 2, CEIL_H - 0.9, L.h * 0.35), duct);
    for (let z = 5; z < L.h - 2; z += 5)
      for (let x = 4; x < L.w - 2; x += 8) {
        B.ceiling.box(x, CEIL_H - 1.6, z, 3, 0.12, 0.4, C(0xd9dbe0));
        B.ceilingGlow.box(x, CEIL_H - 1.67, z, 2.8, 0.02, 0.3, C(0xfff7e8));
        B.ceiling.box(x - 1.2, CEIL_H - 0.8, z, 0.02, 1.6, 0.02, steel);
        B.ceiling.box(x + 1.2, CEIL_H - 0.8, z, 0.02, 1.6, 0.02, steel);
      }
  }

  /** Dome cameras on drop rods, bullet cameras on wall brackets; view cones. */
  private buildCameras(L: StoreLayout, theme: Theme) {
    const dark = theme.dark;
    const housing = new THREE.MeshStandardMaterial({ color: 0xeeeeee, roughness: 0.35, metalness: 0.1 });
    const smoke = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.05, metalness: 0.5, transparent: true, opacity: 0.85 });
    const rodMat = new THREE.MeshStandardMaterial({ color: 0x3a3d42, roughness: 0.4, metalness: 0.7 });
    const ledMat = new THREE.MeshBasicMaterial({ color: color(theme.danger), toneMapped: false });
    const accent = color(theme.accent);
    for (const cam of L.cameras) {
      const a = THREE.MathUtils.degToRad(cam.angle);
      const g = new THREE.Group();
      g.position.set(cam.x, CAM_H, cam.y);
      const nearBack = cam.y < 2.2;
      const nearSide = cam.x < 2.2 || cam.x > L.w - 2.2;
      let head: THREE.Group | null = null;
      let domeLed: THREE.Mesh | null = null;
      const tag = (m: THREE.Mesh) => {
        m.userData.cameraId = cam.id;
        this.cameraMeshes.push(m);
        return m;
      };
      if (nearBack || nearSide) {
        // Bullet camera on an arm from the nearest tall wall.
        const wx = cam.x < 2.2 ? 0.5 : cam.x > L.w - 2.2 ? L.w - 0.5 : cam.x;
        const wz = nearBack ? 0.5 : cam.y;
        const dx = wx - cam.x;
        const dz = wz - cam.y;
        const armLen = Math.hypot(dx, dz);
        if (armLen > 0.05) {
          const arm = new THREE.Mesh(new THREE.BoxGeometry(armLen, 0.08, 0.08), rodMat);
          arm.position.set(dx / 2, 0.35, dz / 2);
          arm.rotation.y = -Math.atan2(dz, dx);
          const plate = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.4, 0.3), rodMat);
          plate.position.set(dx, 0.35, dz);
          plate.rotation.y = -Math.atan2(dz, dx);
          g.add(arm, plate);
        }
        const drop = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.35, 8), rodMat);
        drop.position.y = 0.18;
        g.add(drop);
        head = new THREE.Group();
        head.rotation.y = -a;
        const tilt = new THREE.Group();
        tilt.rotation.z = -Math.atan2(CAM_H, cam.range * 0.5);
        const body = tag(new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.3, 0.32), housing));
        const shield = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.03, 0.4), housing);
        shield.position.set(0.05, 0.18, 0);
        const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.04, 16).rotateZ(Math.PI / 2), smoke);
        lens.position.x = 0.41;
        const led = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), ledMat);
        led.position.set(0.41, -0.09, 0.1);
        tilt.add(body, shield, lens, led);
        head.add(tilt);
        g.add(head);
      } else {
        // Dome: rod to the ceiling, mounting box, white base, smoked bubble.
        const rodLen = CEIL_H - CAM_H;
        const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, rodLen, 6), rodMat);
        rod.position.set(cam.x, CAM_H + rodLen / 2 + 0.2, cam.y);
        this.ceiling.add(rod);
        const stub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 8), rodMat.clone());
        stub.position.y = 0.45;
        const base = tag(new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.36, 0.16, 20), housing));
        base.position.y = 0.12;
        const dome = tag(new THREE.Mesh(new THREE.SphereGeometry(0.28, 18, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), smoke));
        dome.position.y = 0.05;
        const led = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), ledMat);
        led.position.set(Math.cos(a) * 0.3, 0.1, Math.sin(a) * 0.3);
        domeLed = led;
        g.add(stub, base, dome, led);
      }
      this.statics.add(g);

      // Cone: a sheet from the lens to the arc on the floor, and the floor sector. Redrawn as the camera turns.
      const mat = (opacity: number) => new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
      const sheet = new THREE.Mesh(new THREE.BufferGeometry(), mat(dark ? 0.06 : 0.07));
      const fan = new THREE.Mesh(new THREE.BufferGeometry(), mat(dark ? 0.12 : 0.14));
      sheet.renderOrder = fan.renderOrder = 1;
      const lines = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.5, toneMapped: false }));
      this.conesGroup.add(sheet, fan, lines);
      const view: CamView = { cam, head: domeLed ? null : head, led: domeLed, sheet, fan, lines, drawn: null, alert: null };
      this.camViews.push(view);
      this.drawCone(view, cam, L);
    }
  }

  /** A camera's cone for where it points now. */
  private drawCone(v: CamView, aim: Aim, L: StoreLayout) {
    const n = 24;
    const a = THREE.MathUtils.degToRad(aim.angle);
    const arc: THREE.Vector3[] = [];
    for (let i = 0; i <= n; i++) {
      const t = a + THREE.MathUtils.degToRad(-aim.fov / 2 + (aim.fov * i) / n);
      arc.push(
        new THREE.Vector3(
          THREE.MathUtils.clamp(v.cam.x + Math.cos(t) * aim.range, 0.5, L.w - 0.5),
          0.06,
          THREE.MathUtils.clamp(v.cam.y + Math.sin(t) * aim.range, 0.5, L.h - 0.5),
        ),
      );
    }
    const apex = new THREE.Vector3(v.cam.x, CAM_H, v.cam.y);
    const centre = new THREE.Vector3(v.cam.x, 0.06, v.cam.y);
    const sheet: number[] = [];
    const fan: number[] = [];
    for (let i = 0; i < n; i++) {
      sheet.push(...apex.toArray(), ...arc[i].toArray(), ...arc[i + 1].toArray());
      fan.push(...centre.toArray(), ...arc[i].toArray(), ...arc[i + 1].toArray());
    }
    sheet.push(...apex.toArray(), ...centre.toArray(), ...arc[0].toArray());
    sheet.push(...apex.toArray(), ...centre.toArray(), ...arc[n].toArray());
    const put = (mesh: THREE.Mesh | THREE.Line, geo: THREE.BufferGeometry) => {
      mesh.geometry.dispose();
      mesh.geometry = geo;
    };
    put(v.sheet, new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(sheet, 3)));
    put(v.fan, new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(fan, 3)));
    put(v.lines, new THREE.BufferGeometry().setFromPoints([arc[0], apex, arc[n], ...arc.slice().reverse()]));
    if (v.head) v.head.rotation.y = -a;
    if (v.led) v.led.position.set(Math.cos(a) * 0.3, 0.1, Math.sin(a) * 0.3);
    v.drawn = { angle: aim.angle, fov: aim.fov, range: aim.range };
  }

  /** Cameras turn toward a flagged person: follow them, and draw their cones in the alert's colour. */
  private aimCameras(sim: StoreSim | null, t: number) {
    const L = this.layout;
    if (!L || !this.theme) return;
    const tracking = new Set(sim?.trackingCameras() ?? []);
    const level = sim?.trackedLevel ?? "severe";
    const accent = color(this.theme.accent);
    const pulse = 0.5 + 0.5 * Math.sin(t * 6);
    for (const v of this.camViews) {
      const aim = sim?.aims.get(v.cam.id) ?? v.cam;
      const d = v.drawn;
      if (!d || Math.abs(d.angle - aim.angle) > 0.2 || Math.abs(d.range - aim.range) > 0.05 || Math.abs(d.fov - aim.fov) > 0.2) this.drawCone(v, aim, L);
      const on = tracking.has(v.cam.id);
      const alert = on ? level : null;
      if (alert !== v.alert) {
        v.alert = alert;
        for (const m of [v.sheet.material, v.fan.material, v.lines.material] as (THREE.MeshBasicMaterial | THREE.LineBasicMaterial)[]) m.color.copy(alert ? color(ALERT_COLOR[alert]) : accent);
      }
      const dark = this.theme.dark;
      (v.sheet.material as THREE.MeshBasicMaterial).opacity = on ? 0.035 + 0.02 * pulse : dark ? 0.06 : 0.07;
      (v.fan.material as THREE.MeshBasicMaterial).opacity = on ? 0.07 + 0.04 * pulse : dark ? 0.12 : 0.14;
      (v.lines.material as THREE.LineBasicMaterial).opacity = on ? 0.9 : 0.5;
    }
  }

  /* ---------------- Per frame ---------------- */

  private updateStock(sim: StoreSim | null) {
    const tags = this.tagMesh;
    if (!tags || this.prodMeshes.length === 0) return;
    const dirty = new Set<number>();
    let tagDirty = false;
    for (const sec of this.sections) {
      const left = sim ? (sim.stock.get(sec.productId) ?? 0) : sec.fallback;
      const ratio = sec.max > 0 ? Math.max(0, Math.min(1, left / sec.max)) : 0;
      const shown = left <= 0 ? 0 : Math.max(1, Math.round(ratio * sec.slots.length));
      const status = left <= 0 ? 2 : ratio <= 0.25 ? 1 : 0;
      if (shown !== sec.shown) {
        sec.slots.forEach((s, j) => {
          this.prodMeshes[s.kind].setMatrixAt(s.idx, j < shown ? sec.matrices[j] : HIDDEN);
          dirty.add(s.kind);
        });
        sec.shown = shown;
      }
      if (status !== sec.status) {
        for (const t of sec.tags) tags.setColorAt(t, this.statusColors[status]);
        sec.status = status;
        tagDirty = true;
      }
    }
    for (const k of dirty) this.prodMeshes[k].instanceMatrix.needsUpdate = true;
    if (tagDirty && tags.instanceColor) tags.instanceColor.needsUpdate = true;
  }

  /** What a standing shopper looks at: the nearest shelf face. */
  private lookAt(x: number, z: number): { x: number; z: number } | null {
    let best: { x: number; z: number } | null = null;
    let bd = 3.5;
    for (const r of this.shelfRects) {
      const px = Math.max(r.x, Math.min(x, r.x + r.w));
      const pz = Math.max(r.y, Math.min(z, r.y + r.h));
      const d = Math.hypot(px - x, pz - z);
      if (d < bd) {
        bd = d;
        best = { x: px, z: pz };
      }
    }
    return best;
  }

  private updatePeople(list: Shopper[], f: Frame3D) {
    const out = this.people;
    out.length = 0;
    for (const s of list) {
      if (out.length >= MAX_PEOPLE - this.staff.length) break;
      const x = s.x + s.ox;
      const z = s.y + s.oy;
      const standing = s.action === "browse" || s.action === "conceal";
      out.push({
        id: s.id,
        x,
        z,
        action: s.action,
        backpack: s.backpack,
        items: s.basket.length,
        look: standing ? this.lookAt(x, z) : s.action === "pay" ? { x: x - 1, z } : null,
        flagged: f.flagged.get(s.id),
      });
    }
    for (const st of this.staff) out.push(st);
    this.crowd.update(out, f.dt, f.now);
    this.record(f.sim?.time ?? null, out);
  }

  private updateDoors(list: Shopper[], dt: number) {
    for (const d of this.doors) {
      const near = list.some((s) => Math.abs(s.x + s.ox - d.cx) < d.w / 2 + 1.5 && Math.abs(s.y + s.oy - d.cz) < 3.2);
      d.open += ((near ? 1 : 0) - d.open) * Math.min(1, dt * 3);
      const slide = d.open * (d.w / 2 - 0.15);
      d.left.position.x = d.cx - d.w / 4 - slide;
      d.right.position.x = d.cx + d.w / 4 + slide;
    }
  }

  private updateLabels(list: Shopper[], f: Frame3D) {
    let used = 0;
    const w = this.width;
    const h = this.height;
    for (const s of list) {
      const flagged = f.flagged.get(s.id);
      if (!flagged && !(f.detections && s.seenBy)) continue;
      const x = s.x + s.ox;
      const z = s.y + s.oy;
      const feet = this.tmpV.set(x, 0, z).project(this.camera);
      if (feet.z > 1 || feet.z < -1) continue;
      const fx = (feet.x * 0.5 + 0.5) * w;
      const fy = (-feet.y * 0.5 + 0.5) * h;
      const top = this.tmpV.set(x, PERSON_H, z).project(this.camera);
      const ty = (-top.y * 0.5 + 0.5) * h;
      const tx = (top.x * 0.5 + 0.5) * w;
      const bh = Math.max(14, fy - ty + 4);
      const bw = Math.max(10, bh * 0.5);
      const cx = (fx + tx) / 2;
      if (cx < -bw || cx > w + bw || fy < 0 || ty > h) continue;
      let el = this.labelPool[used];
      if (!el) {
        el = document.createElement("div");
        el.style.cssText = "position:absolute;left:0;top:0;box-sizing:border-box;border-radius:3px;will-change:transform;";
        const tab = document.createElement("span");
        tab.style.cssText =
          "position:absolute;left:-1.5px;bottom:100%;white-space:nowrap;padding:1px 4px;font:600 10px ui-monospace,'SF Mono',Menlo,monospace;color:#fff;border-radius:3px 3px 0 0;";
        el.append(tab);
        this.labels.append(el);
        this.labelPool.push(el);
      }
      const col = flagged ? (flagged === "severe" ? f.theme.danger : ALERT_COLOR.warning) : f.theme.success;
      el.style.display = "block";
      el.style.zIndex = flagged ? "1" : "0";
      el.style.width = `${bw}px`;
      el.style.height = `${bh}px`;
      el.style.border = `${flagged ? 2 : 1.5}px solid ${col}`;
      el.style.transform = `translate(${cx - bw / 2}px, ${ty - 4}px)`;
      const tab = el.firstChild as HTMLSpanElement;
      tab.style.background = col;
      tab.style.color = flagged === "warning" ? "#000" : "#fff";
      // Only the flagged person is named; for everyone else the box says enough.
      tab.style.display = flagged ? "block" : "none";
      const text = `Flagged #${s.id}`;
      if (tab.textContent !== text) tab.textContent = text;
      used++;
    }
    for (let i = used; i < this.labelPool.length; i++) this.labelPool[i].style.display = "none";
  }

  private updateRoute(f: Frame3D) {
    const pts = f.found?.route ?? null;
    if (pts !== this.routeKey) {
      this.detachRoute();
      this.routeKey = pts;
      if (pts && pts.length >= 2) {
        const accent = color(f.theme.accent);
        const half = 0.35;
        const pos: number[] = [];
        const uv: number[] = [];
        const idx: number[] = [];
        let u = 0;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[Math.max(0, i - 1)];
          const b = pts[Math.min(pts.length - 1, i + 1)];
          let dx = b.x - a.x;
          let dz = b.y - a.y;
          const l = Math.hypot(dx, dz) || 1;
          dx /= l;
          dz /= l;
          if (i > 0) u += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
          pos.push(pts[i].x - dz * half, 0.07, pts[i].y + dx * half, pts[i].x + dz * half, 0.07, pts[i].y - dx * half);
          uv.push(u / 1.4, 0, u / 1.4, 1);
          if (i > 0) {
            const k = i * 2;
            idx.push(k - 2, k - 1, k, k - 1, k + 1, k);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
        geo.setIndex(idx);
        const under = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
        const dashes = new THREE.Mesh(
          geo.clone(),
          new THREE.MeshBasicMaterial({ color: accent, map: this.dashTex, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
        );
        // The dash texture is shared; don't let disposeTree dispose it.
        (dashes.material as THREE.MeshBasicMaterial).userData.shared = true;
        under.renderOrder = 4;
        dashes.renderOrder = 5;
        const start = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.1, 20), new THREE.MeshBasicMaterial({ color: color(f.theme.success), toneMapped: false }));
        start.position.set(pts[0].x, 0.08, pts[0].y);
        this.route.add(under, dashes, start);
      }
    }
    this.dashTex.offset.x = -(f.now / 1000) * 1.2;
  }

  frame(f: Frame3D): void {
    this.current = f;
    this.resize();
    if (f.layout !== this.layout || f.theme !== this.theme) {
      // The dash texture lives on the route meshes; detach them before the rebuild.
      this.detachRoute();
      this.build(f.layout, f.theme);
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.renderer.getPixelRatio() !== dpr) {
      this.renderer.setPixelRatio(dpr);
      this.width = 0;
    }
    this.resize();
    if (this.width === 0 || this.height === 0) return;

    const sim = f.sim && f.sim.layout === f.layout ? f.sim : null;
    const t = f.now / 1000;

    // A new alert: fly to the person and keep them framed.
    const focusId = f.focus?.id ?? null;
    if (focusId !== this.lastFocus) {
      this.lastFocus = focusId;
      // Another view is already on the flagged person, or the viewer is moving about freely: leave this one where it is.
      if (f.focus && !f.flaggedInPane && !this.free.active) {
        const ev = f.focus;
        if (sim?.shoppers.some((s) => s.id === ev.shopperId)) this.startFollow(ev.shopperId, sim);
        else {
          const target = new THREE.Vector3(ev.x, 1.5, ev.y);
          this.followId = null;
          this.framed = null;
          this.flyTo(() => ({ pos: target.clone().add(new THREE.Vector3(0, 15, 14)), target }));
        }
      }
    }

    this.updateStock(sim);
    const shoppers = sim?.shoppers ?? [];
    const inStore = (id?: number) => shoppers.some((s) => s.id === id && f.flagged.has(s.id));
    const focused = f.focus?.shopperId;
    this.flaggedId = inStore(focused) ? focused! : ([...f.flagged.keys()].reverse().find(inStore) ?? null);
    this.updatePeople(shoppers, f);
    this.aimCameras(sim, t);
    this.updateDoors(shoppers, f.dt);
    if (this.beltTex && sim) this.beltTex.offset.y = (this.beltTex.offset.y + f.dt * 0.5) % 1;

    // Heat map.
    this.heatPlane.visible = f.heat && !!sim;
    if (sim && f.heat && f.now - this.heatAt > 300) {
      paintHeat(this.heatCanvas, sim);
      this.heatTex.needsUpdate = true;
      this.heatAt = f.now;
    }

    // Alert rings on flagged shoppers.
    const pulse = (t * 1.5) % 1;
    let r = 0;
    for (const s of shoppers) {
      const level = f.flagged.get(s.id);
      if (!level || r >= this.rings.length) continue;
      const ring = this.rings[r];
      const beam = this.beams[r];
      ring.visible = beam.visible = true;
      for (const m of [ring, beam]) (m.material as THREE.MeshBasicMaterial).color.set(ALERT_COLOR[level]);
      ring.position.set(s.x + s.ox, 0.08, s.y + s.oy);
      ring.scale.setScalar(1 + pulse * 1.6);
      (ring.material as THREE.MeshBasicMaterial).opacity = 1 - pulse * 0.8;
      beam.position.set(s.x + s.ox, 0, s.y + s.oy);
      (beam.material as THREE.MeshBasicMaterial).opacity = 0.12 + 0.1 * Math.sin(t * 6);
      r++;
    }
    for (; r < this.rings.length; r++) this.rings[r].visible = this.beams[r].visible = false;
    if (f.focus) {
      this.marker.visible = true;
      this.marker.position.set(f.focus.x, 0.07, f.focus.y);
      this.marker.scale.setScalar(1.3);
      (this.marker.material as THREE.MeshBasicMaterial).color.set(ALERT_COLOR[f.focus.level]);
      (this.marker.material as THREE.MeshBasicMaterial).opacity = 0.5 + 0.4 * Math.sin(t * 5);
    } else this.marker.visible = false;

    // Selected shelf outline; found shelf glow and pin.
    const L = f.layout;
    const sel = f.selected ? L.shelves.find((s) => s.id === f.selected) : null;
    this.outline.visible = !!sel;
    if (sel) {
      this.outline.position.set(sel.x + sel.w / 2, 0, sel.y + sel.h / 2);
      this.outline.scale.set(sel.w + 0.3, shelfHeight(sel) + 0.3, sel.h + 0.3);
    }
    const kiosk = f.selected ? L.kiosks.find((k) => k.id === f.selected) : null;
    if (kiosk) {
      this.outline.visible = true;
      this.outline.position.set(kiosk.x + 0.5, 0, kiosk.y + 0.5);
      this.outline.scale.set(1.3, KIOSK_H + 0.2, 1.3);
    }
    const found = f.found ? L.shelves.find((s) => s.id === f.found!.shelfId) : null;
    this.highlight.visible = this.pin.visible = !!found;
    if (found && f.found) {
      const h = shelfHeight(found);
      this.highlight.position.set(found.x + found.w / 2, 0, found.y + found.h / 2);
      this.highlight.scale.set(found.w + 0.4, h + 0.4, found.h + 0.4);
      (this.highlight.material as THREE.MeshBasicMaterial).opacity = 0.16 + 0.1 * Math.sin(t * 4);
      const sr = found.products.length > 0 ? sectionRect(found, f.found.section, found.products.length) : found;
      this.pin.position.set(sr.x + sr.w / 2, h + 0.8 + Math.abs(Math.sin(t * 2.5)) * 0.6, sr.y + sr.h / 2);
    }
    this.updateRoute(f);

    this.ringOn = this.rings.map((x) => x.visible);
    this.markerOn = this.marker.visible;
    this.updateReplay(f.now, f.dt);
    this.updateCamera(f.now, f.dt, sim);
    this.extra.render();
    this.stageReplay(false);
    this.dress(this.camera, f.dt, f.cones, this.followId !== null ? [this.controls.target, this.tmpS.copy(this.controls.target).setY(PERSON_H * 0.6)] : [this.controls.target]);
    this.renderer.render(this.scene, this.camera);
    this.updateLabels(shoppers, f);
  }

  /* ---------------- Replay ---------------- */

  private record(time: number | null, people: PersonIn[]) {
    if (time === null) return;
    const h = this.history;
    const last = h[h.length - 1];
    if (last && time < last.t) h.length = 0; // a new day
    else if (last && time - last.t < 0.08) return;
    h.push({ t: time, people: people.map((p) => ({ ...p, look: p.look ? { ...p.look } : null })) });
    while (h.length > 2 && h[0].t < time - 45) h.shift();
    // An incident's stretch is over: keep a copy of it (the frames themselves don't change).
    this.recording = this.recording.filter((c) => {
      if (time < c.to) return true;
      c.frames = h.filter((x) => x.t >= c.from - 0.2 && x.t <= c.to + 0.2);
      this.clips.set(c.id, c);
      while (this.clips.size > MAX_CLIPS) this.clips.delete(this.clips.keys().next().value!);
      return false;
    });
  }

  /**
   * Play an incident back in the replay views at real-life speed, one second a
   * second whatever the sim speed: from a little before the person picked the
   * item up until just after the camera flagged them. Watching it again later
   * plays the same stretch, kept when it was over.
   */
  startReplay(ev: ConcealmentEvent): void {
    let clip = this.clips.get(ev.id) ?? this.recording.find((c) => c.id === ev.id);
    if (!clip) {
      const took = [...ev.trail].reverse().find((x) => x.kind === "take" && x.time <= ev.time)?.time;
      const first = this.history[0]?.t ?? ev.time;
      const from = Math.max(first, Math.min(ev.time - 4, (took ?? ev.time - 6) - 2.5));
      clip = { id: ev.id, shopperId: ev.shopperId, cameraId: ev.cameraId, x: ev.x, z: ev.y, from, to: ev.time + 1.5, frames: null };
      this.recording.push(clip);
    }
    const ms = Math.max(1000, (clip.to - clip.from) * 1000);
    this.replay = { shopperId: clip.shopperId, from: clip.from, to: clip.to, t0: performance.now(), ms, at: new THREE.Vector3(clip.x, 0, clip.z), cameraId: clip.cameraId, startedNow: true, frames: clip.frames };
  }

  /** Whether this incident can be played (again). */
  canReplay(id: number): boolean {
    return this.clips.has(id) || this.recording.some((c) => c.id === id);
  }

  /** Seconds played and in all, while a replay plays. */
  get replayClock(): { at: number; of: number } | null {
    const r = this.replay;
    return r ? { at: Math.min(r.ms, performance.now() - r.t0) / 1000, of: r.ms / 1000 } : null;
  }

  /** 0 to 1 while a replay plays; null when there is none. */
  get replayProgress(): number | null {
    const r = this.replay;
    return r ? Math.min(1, (performance.now() - r.t0) / r.ms) : null;
  }

  stopReplay(): void {
    this.replay = null;
  }

  private updateReplay(now: number, dt: number) {
    const r = this.replay;
    if (!r) return;
    const k = Math.min(1, (performance.now() - r.t0) / r.ms);
    // Up to "to", but never past what has been recorded.
    const h = r.frames ?? this.history;
    const time = Math.min(r.from + (r.to - r.from) * k, h[h.length - 1]?.t ?? r.to);
    let i = h.findIndex((x) => x.t >= time);
    if (i < 0) i = h.length - 1;
    const b = h[i];
    const a = h[Math.max(0, i - 1)];
    if (!b) return;
    const u = b.t > a.t ? (time - a.t) / (b.t - a.t) : 1;
    const byId = new Map(a.people.map((p) => [p.id, p]));
    const list = b.people.map((p) => {
      const q = byId.get(p.id);
      return q ? { ...p, x: q.x + (p.x - q.x) * u, z: q.z + (p.z - q.z) * u } : p;
    });
    if (r.startedNow) {
      // Fresh poses: don't let the replay crowd walk over from where it was last time.
      this.replayCrowd.update([], 0, now);
      r.startedNow = false;
    }
    this.replayCrowd.update(list, dt, now);
    const me = list.find((p) => p.id === r.shopperId);
    if (me) r.at.set(me.x, 0, me.z);
    this.replayRing.position.set(r.at.x, 0.08, r.at.z);
    this.replayRing.scale.setScalar(1.4);
  }

  /** Replay views show the recorded crowd and none of the live alert marks; every other view the reverse. */
  private stageReplay(on: boolean) {
    const r = on && !!this.replay;
    this.crowd.group.visible = !r;
    this.replayCrowd.group.visible = r;
    this.replayRing.visible = r;
    this.rings.forEach((x, i) => (x.visible = !r && !!this.ringOn[i]));
    this.beams.forEach((x, i) => (x.visible = !r && !!this.ringOn[i]));
    this.marker.visible = !r && this.markerOn;
  }

  /** Whatever depends on where the viewer stands. Every view, main or extra, calls this right before it renders. */
  private dress(camera: THREE.PerspectiveCamera, dt: number, cones: boolean, goals: THREE.Vector3[]) {
    const L = this.layout;
    const cp = camera.position;
    // Cutaway: the ceiling only shows when the camera is down inside the store.
    this.ceiling.visible = !!L && cp.y < CEIL_H - 0.8 && cp.x > 0 && cp.x < L.w && cp.z > 0 && cp.z < L.h;
    this.conesGroup.visible = cones;
    this.fadeSigns(camera, dt, goals);
  }

  /** Signs hanging between a camera and what it looks at turn see-through, for that camera only. */
  private fadeSigns(camera: THREE.PerspectiveCamera, dt: number, goals: THREE.Vector3[]) {
    const cam = camera.position;
    for (const s of this.signs) {
      let hit = false;
      for (const g of goals) {
        this.ray.origin.copy(cam);
        this.ray.direction.copy(g).sub(cam);
        const len = this.ray.direction.length();
        this.ray.direction.divideScalar(len || 1);
        const p = this.ray.intersectBox(s.box, this.tmpV);
        if (p && p.distanceTo(cam) < len) {
          hit = true;
          break;
        }
      }
      const want = hit ? 0.18 : 1;
      const shown = s.shown.get(camera) ?? want;
      s.mat.opacity = Math.abs(shown - want) > 0.001 ? shown + (want - shown) * Math.min(1, dt * 6) : want;
      s.shown.set(camera, s.mat.opacity);
    }
  }

  private detachRoute() {
    for (const o of this.route.children) {
      const mat = (o as THREE.Mesh).material as THREE.MeshBasicMaterial;
      if (mat?.userData?.shared) mat.map = null;
    }
    disposeTree(this.route);
    this.route.clear();
    this.routeKey = null;
  }
}

function productColor(id: string): THREE.Color {
  return new THREE.Color().setHSL((hash(id) % 360) / 360, 0.5, 0.45);
}

/** Which shapes a department's shelves hold. */
function productStyle(dept: string, aisleName: string, kind: string): { shapes: number[]; small?: boolean; flat?: boolean } {
  const n = aisleName.toLowerCase();
  if (kind === "fridge") return { shapes: [BOTTLE, BOX, BOTTLE, CAN] };
  if (/drink|coffee|beverage/.test(n)) return { shapes: [BOTTLE, BOTTLE, CAN, BOX] };
  if (dept === "grocery") return { shapes: [BOX, CAN, BOX, BOTTLE] };
  if (dept === "beauty") return { shapes: [BOTTLE, BOX, BOTTLE], small: true };
  if (dept === "pharmacy") return { shapes: [BOX, BOTTLE, BOX], small: true };
  if (dept === "electronics") return { shapes: [BOX], flat: true };
  if (dept === "home" && /bath|bed/.test(n)) return { shapes: [BOX, BOTTLE] };
  return { shapes: [BOX] };
}
