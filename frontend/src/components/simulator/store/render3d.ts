/**
 * The store in 3D. Plain three.js, outside React. It owns no simulation state:
 * every frame the simulator hands it the same StoreSim the 2D plan draws from.
 *
 * World units: one unit is one grid cell (about half a metre). Cell (x, y) is
 * world (x, height, y), so the front wall with the doors is at +z.
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { ExtraViews, type Pose } from "../shared/extra-views";
import type { ConcealmentEvent, Shopper, StoreSim } from "./engine";
import type { Shelf, StoreLayout } from "./layout";
import { aisleLabelSpots, drawFloor, paintHeat, sectionRect, type Theme } from "./render";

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
  flagged: Set<number>;
  focus: ConcealmentEvent | null;
  selected: string | null;
  found: { shelfId: string; section: number; route: { x: number; y: number }[] | null } | null;
  /** An extra view follows the flagged shopper, so the main one stays put on a new alert. */
  flaggedInPane: boolean;
}

const SHELF_H = 3.4;
const LEVELS = [0.35, 1.35, 2.35];
const WALL_H = 4.6;
const FRONT_H = 1.4;
const CAM_H = 5.4;
/** Just under the camera housing. */
const CCTV_Y = CAM_H - 0.35;
const PERSON_H = 3.3;
const MAX_SHOPPERS = 96;

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

function color(css: string): THREE.Color {
  const c = new THREE.Color();
  try {
    c.setStyle(css);
  } catch {
    c.set(0x888888);
  }
  return c;
}

/** A text label as a sprite (canvas texture). Height in world units. */
function textSprite(text: string, opts: { bg: string; fg: string; height: number; bold?: boolean }): THREE.Sprite {
  const px = 64;
  const font = `${opts.bold === false ? 600 : 800} ${px * 0.62}px -apple-system, system-ui, sans-serif`;
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = font;
  const w = Math.ceil(probe.measureText(text).width + px * 0.8);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = px;
  const ctx = canvas.getContext("2d")!;
  ctx.beginPath();
  ctx.roundRect(0, 0, w, px, px / 2);
  ctx.fillStyle = opts.bg;
  ctx.fill();
  ctx.font = font;
  ctx.fillStyle = opts.fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, w / 2, px / 2 + 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sprite.scale.set((opts.height * w) / px, opts.height, 1);
  return sprite;
}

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

/** One product section on a shelf: its product blocks (slots) and the stock tag(s). */
interface Section {
  productId: string;
  max: number;
  fallback: number;
  /** Instance indices in the product mesh, in the order they disappear as stock runs out (last first). */
  slots: number[];
  matrices: THREE.Matrix4[];
  tags: number[];
  shown: number;
  status: number;
}

const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);

export class StoreScene3D {
  onPick: (id: string | null) => void = () => {};

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(42, 1, 0.5, 600);
  private controls: OrbitControls;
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

  private layout: StoreLayout | null = null;
  private theme: Theme | null = null;
  private statics = new THREE.Group();
  private conesGroup = new THREE.Group();
  private sections: Section[] = [];
  private productMesh: THREE.InstancedMesh | null = null;
  private tagMesh: THREE.InstancedMesh | null = null;
  private structMesh: THREE.InstancedMesh | null = null;
  /** Shelf id for each instance of the structure / product meshes, for picking. */
  private structOwner: string[] = [];
  private productOwner: string[] = [];
  private statusColors: THREE.Color[] = [];

  private heatCanvas = document.createElement("canvas");
  private heatTex: THREE.CanvasTexture;
  private heatPlane: THREE.Mesh;
  private heatAt = 0;

  private bodies: THREE.InstancedMesh;
  private heads: THREE.InstancedMesh;
  private packs: THREE.InstancedMesh;
  private blobs: THREE.InstancedMesh;
  private pose = new Map<number, { x: number; y: number; yaw: number; phase: number }>();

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
  private tmpC = new THREE.Color();

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.domElement.className = "block size-full touch-none";
    host.append(this.renderer.domElement);
    this.labels = document.createElement("div");
    this.labels.className = "pointer-events-none absolute inset-0 overflow-hidden";
    host.append(this.labels);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8a96, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(20, 60, 40);
    this.scene.add(sun);
    this.scene.add(this.statics, this.conesGroup, this.route);

    // Heat map: a canvas one pixel per cell, stretched over the floor.
    this.heatTex = new THREE.CanvasTexture(this.heatCanvas);
    this.heatTex.colorSpace = THREE.SRGBColorSpace;
    this.heatTex.magFilter = THREE.LinearFilter;
    this.heatTex.minFilter = THREE.LinearFilter;
    this.heatTex.generateMipmaps = false;
    this.heatPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: this.heatTex, transparent: true, depthWrite: false, opacity: 0.9 }),
    );
    this.heatPlane.renderOrder = 2;
    this.heatPlane.visible = false;
    this.scene.add(this.heatPlane);

    // Shoppers: capsule body, head, backpack, soft shadow; all instanced.
    const bodyGeo = new THREE.CapsuleGeometry(0.42, 1.6, 3, 10).translate(0, 1.25, 0);
    this.bodies = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ roughness: 0.7 }), MAX_SHOPPERS);
    this.heads = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.36, 12, 8).translate(0, 2.9, 0),
      new THREE.MeshStandardMaterial({ roughness: 0.6 }),
      MAX_SHOPPERS,
    );
    this.packs = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.34, 0.8, 0.62).translate(-0.5, 1.75, 0),
      new THREE.MeshStandardMaterial({ color: 0x7a4f24, roughness: 0.8 }),
      MAX_SHOPPERS,
    );
    this.blobs = new THREE.InstancedMesh(
      new THREE.CircleGeometry(0.6, 16).rotateX(-Math.PI / 2).translate(0, 0.03, 0),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18, depthWrite: false }),
      MAX_SHOPPERS,
    );
    for (const m of [this.bodies, this.heads, this.packs, this.blobs]) {
      m.count = 0;
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.scene.add(m);
    }
    // instanceColor buffers exist from the start, so the first frame isn't a recompile.
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < MAX_SHOPPERS; i++) {
      this.bodies.setColorAt(i, white);
      this.heads.setColorAt(i, white);
    }

    // Alert rings and beams (a few, reused), the alert spot marker.
    const ringGeo = new THREE.RingGeometry(0.85, 1.15, 40).rotateX(-Math.PI / 2);
    const beamGeo = new THREE.CylinderGeometry(0.7, 0.7, 14, 20, 1, true).translate(0, 7, 0);
    for (let i = 0; i < 4; i++) {
      const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      ring.visible = false;
      ring.renderOrder = 3;
      const beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.18, depthWrite: false, side: THREE.DoubleSide }));
      beam.visible = false;
      this.rings.push(ring);
      this.beams.push(beam);
      this.scene.add(ring, beam);
    }
    this.marker = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.marker.visible = false;
    this.scene.add(this.marker);

    // Find-an-item: a glowing box around the shelf, a pin over the section, an outline for the selected shelf.
    this.highlight = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0),
      new THREE.MeshBasicMaterial({ color: 0x0071e3, transparent: true, opacity: 0.2, depthWrite: false }),
    );
    this.highlight.visible = false;
    this.outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)),
      new THREE.LineBasicMaterial({ color: 0x0071e3 }),
    );
    this.outline.visible = false;
    this.pin = new THREE.Group();
    const pinMat = new THREE.MeshStandardMaterial({ color: 0xff3b30, roughness: 0.4 });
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
    this.controls.maxPolarAngle = Math.PI / 2 - 0.08;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 160;
    this.controls.screenSpacePanning = false;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener("start", () => {
      this.fly = null;
      this.framed = null;
    });

    this.extra = new ExtraViews(this.renderer, this.scene, {
      fov: this.camera.fov,
      near: this.camera.near,
      far: this.camera.far,
      minDistance: this.controls.minDistance,
      maxDistance: this.controls.maxDistance,
      maxPolarAngle: this.controls.maxPolarAngle,
      pose: (angle, aspect) => this.anglePose(angle, aspect),
    });
    // A CCTV view looks out through its own cone: leave the cones out of it.
    this.scene.onBeforeRender = (_r, _s, camera) => {
      this.conesGroup.visible = !!this.current?.cones && (camera === this.camera || camera.position.y !== CCTV_Y);
    };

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
    this.controls.dispose();
    disposeTree(this.scene);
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
    if (this.framed) this.preset(this.framed, null, new Set());
  };

  /* ---------------- Camera ---------------- */

  preset(p: Preset, sim: StoreSim | null, flagged: Set<number>): void {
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
      const cam = L.cameras.find((c) => c.id === angle.slice(4));
      if (!cam) return this.wholeStore(L, "overview", aspect);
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
    if (angle === "follow" || angle === "flagged") {
      const followed = this.follows.get(angle);
      const list = this.current?.sim?.shoppers ?? [];
      const flagged = angle === "flagged" ? list.find((x) => x.id === this.flaggedId) : undefined;
      const s = flagged ?? list.find((x) => x.id === followed?.id) ?? list[0];
      if (!s) {
        this.follows.delete(angle);
        return { ...this.wholeStore(L, "overview", aspect), locked: true };
      }
      const target = this.glide(angle, s);
      return { pos: target.clone().add(new THREE.Vector3(0, 13, 11)), target, locked: true };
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
      const target = new THREE.Vector3(s.x + s.ox, 1.5, s.y + s.oy);
      return { pos: target.clone().add(new THREE.Vector3(0, 20, 18)), target };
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
        const goal = this.tmpV.set(s.x + s.ox, 1.5, s.y + s.oy).sub(this.controls.target);
        goal.multiplyScalar(1 - Math.exp(-dt * 5));
        this.controls.target.add(goal);
        this.camera.position.add(goal);
      }
    }
    const L = this.layout;
    if (L) {
      const t = this.controls.target;
      t.x = THREE.MathUtils.clamp(t.x, -4, L.w + 4);
      t.z = THREE.MathUtils.clamp(t.z, -4, L.h + 4);
      t.y = THREE.MathUtils.clamp(t.y, 0, 8);
    }
    this.controls.update();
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
    const targets: THREE.Object3D[] = [];
    if (this.structMesh) targets.push(this.structMesh);
    if (this.productMesh) targets.push(this.productMesh);
    this.statics.traverse((o) => {
      if (o.userData.cameraId) targets.push(o);
    });
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    if (!hit) return this.onPick(null);
    if (hit.object === this.structMesh && hit.instanceId !== undefined) return this.onPick(this.structOwner[hit.instanceId] || null);
    if (hit.object === this.productMesh && hit.instanceId !== undefined) return this.onPick(this.productOwner[hit.instanceId] || null);
    this.onPick((hit.object.userData.cameraId as string) ?? null);
  };

  /* ---------------- Building the store ---------------- */

  private build(L: StoreLayout, theme: Theme) {
    const firstTime = this.layout === null;
    disposeTree(this.statics);
    this.statics.clear();
    disposeTree(this.conesGroup);
    this.conesGroup.clear();
    this.sections = [];
    this.layout = L;
    this.theme = theme;
    this.routeKey = null;
    const dark = theme.dark;
    this.scene.background = new THREE.Color(dark ? 0x0b0b0e : 0xe9ebf0);
    this.statusColors = [color(theme.success), color(theme.warning), color(theme.danger)];
    (this.highlight.material as THREE.MeshBasicMaterial).color = color(theme.accent);
    (this.outline.material as THREE.LineBasicMaterial).color = color(theme.accent);

    // Floor: the 2D plan (zones, labels, aisle signs) painted into a texture.
    const fc = document.createElement("canvas");
    const cell = Math.min(28, Math.floor(2048 / Math.max(L.w, L.h)));
    fc.width = L.w * cell;
    fc.height = L.h * cell;
    const fctx = fc.getContext("2d")!;
    drawFloor(fctx, L, { cell, theme, showGrid: true, showCones: false, showCameras: false });
    const floorTex = new THREE.CanvasTexture(fc);
    floorTex.colorSpace = THREE.SRGBColorSpace;
    floorTex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(L.w, L.h).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.95 }));
    floor.position.set(L.w / 2, 0, L.h / 2);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(L.w * 6, L.h * 6).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: dark ? 0x111114 : 0xdfe1e6 }),
    );
    ground.position.set(L.w / 2, -0.05, L.h / 2);
    this.statics.add(floor, ground);
    this.heatPlane.scale.set(L.w, 1, L.h);
    this.heatPlane.position.set(L.w / 2, 0.04, L.h / 2);

    // Static boxes (walls, shelf frames, counters, fixtures) share one instanced mesh.
    type Box = { x: number; y: number; z: number; w: number; h: number; d: number; color: THREE.Color; owner?: string };
    const boxes: Box[] = [];
    const box = (x0: number, z0: number, w: number, d: number, y0: number, h: number, c: THREE.Color, owner?: string) =>
      boxes.push({ x: x0 + w / 2, y: y0 + h / 2, z: z0 + d / 2, w, h, d, color: c, owner });
    const wallC = color(dark ? "#5a5a62" : "#c9cbd2");
    const frameC = color(dark ? "#4a4a52" : "#b4b7bf");
    const boardC = color(dark ? "#34343b" : "#eceef2");
    const counterC = color(dark ? "#3a3a42" : "#cfd2d8");
    const fixtureC = color(dark ? "#4a3f55" : "#d9cfe6");
    const darkC = color("#2a2a30");

    // Walls: tall at the back and sides, low at the front so you can see in.
    box(0, 0, L.w, 0.5, 0, WALL_H, wallC);
    box(0, 0, 0.5, L.h, 0, WALL_H, wallC);
    box(L.w - 0.5, 0, 0.5, L.h, 0, WALL_H, wallC);
    const doors = [...L.doors].sort((a, b) => a.x - b.x);
    let x0 = 0;
    for (const d of doors) {
      if (d.x > x0) box(x0, L.h - 0.5, d.x - x0, 0.5, 0, FRONT_H, wallC);
      x0 = d.x + d.w;
      // Door frame: two posts and a header in the door's colour.
      const dc = color(d.kind === "entrance" ? theme.success : theme.subtle);
      box(d.x, L.h - 0.5, 0.2, 0.5, 0, 4, dc);
      box(d.x + d.w - 0.2, L.h - 0.5, 0.2, 0.5, 0, 4, dc);
      box(d.x, L.h - 0.5, d.w, 0.5, 3.6, 0.4, dc);
      const sign = textSprite(d.kind === "entrance" ? "ENTRANCE" : "EXIT", { bg: d.kind === "entrance" ? theme.success : theme.subtle, fg: "#fff", height: 0.9 });
      sign.position.set(d.x + d.w / 2, 4.7, L.h - 0.25);
      this.statics.add(sign);
    }
    if (L.w > x0) box(x0, L.h - 0.5, L.w - x0, 0.5, 0, FRONT_H, wallC);

    // Counters: checkout lanes and self-checkouts.
    for (const c of L.counters) {
      const lane = c.h > 1 || c.w > 1;
      box(c.x + 0.1, c.y + 0.1, c.w - 0.2, c.h - 0.2, 0, lane ? 1.8 : 2.0, counterC);
      if (lane) box(c.x + 0.2, c.y + 0.2, c.w - 0.4, c.h - 0.4, 1.8, 0.06, darkC);
      box(c.x + c.w * 0.3, c.y + c.h - 0.6, c.w * 0.4, 0.15, lane ? 1.8 : 2.0, 0.7, darkC);
      if (c.label) {
        const s = textSprite(c.label, { bg: dark ? "rgba(40,40,46,0.9)" : "rgba(255,255,255,0.92)", fg: dark ? "#f5f5f7" : "#1d1d1f", height: 0.8, bold: false });
        s.position.set(c.x + c.w / 2, 3.2, c.y + c.h / 2);
        this.statics.add(s);
      }
    }
    // Fixtures: café, service desks, tables.
    for (const f of L.fixtures) {
      const table = !f.label && f.w === 1 && f.h === 1;
      if (table) {
        const t = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 1.5, 16).translate(0, 0.75, 0), new THREE.MeshStandardMaterial({ color: fixtureC }));
        t.position.set(f.x + 0.5, 0, f.y + 0.5);
        this.statics.add(t);
      } else box(f.x + 0.05, f.y + 0.05, f.w - 0.1, f.h - 0.1, 0, 2.1, fixtureC);
      if (f.label) {
        const s = textSprite(f.label, { bg: dark ? "rgba(60,50,72,0.92)" : "rgba(255,255,255,0.92)", fg: dark ? "#f5f5f7" : "#3a2f4a", height: 0.9, bold: false });
        s.position.set(f.x + f.w / 2, 3.4, f.y + f.h / 2);
        this.statics.add(s);
      }
    }

    // Shelves.
    const slots: { m: THREE.Matrix4; color: THREE.Color; owner: string }[] = [];
    const tags: { m: THREE.Matrix4 }[] = [];
    const glassMat = new THREE.MeshStandardMaterial({ color: 0xbfe6ff, transparent: true, opacity: 0.18, roughness: 0.1, depthWrite: false });
    const ringMat = new THREE.MeshStandardMaterial({ color: dark ? 0xc0c0c8 : 0x8e8e96, metalness: 0.6, roughness: 0.35 });
    const q = new THREE.Quaternion();
    const addSlot = (x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, c: THREE.Color, owner: string) => {
      q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, yaw);
      slots.push({ m: new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q.clone(), new THREE.Vector3(sx, sy, sz)), color: c, owner });
      return slots.length - 1;
    };
    const addTag = (x: number, z: number, sx: number, sz: number) => {
      tags.push({ m: new THREE.Matrix4().compose(new THREE.Vector3(x, 0.18, z), new THREE.Quaternion(), new THREE.Vector3(sx, 0.22, sz)) });
      return tags.length - 1;
    };
    for (const s of L.shelves) this.buildShelf(s, L, box, addSlot, addTag, { frameC, boardC, glassMat, ringMat, dark });

    // The instanced meshes.
    const unit = new THREE.BoxGeometry(1, 1, 1);
    const struct = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ roughness: 0.75 }), Math.max(1, boxes.length));
    this.structOwner = [];
    boxes.forEach((b, i) => {
      struct.setMatrixAt(i, this.tmpM.compose(this.tmpV.set(b.x, b.y, b.z), this.tmpQ.identity(), this.tmpS.set(b.w, b.h, b.d)));
      struct.setColorAt(i, b.color);
      this.structOwner[i] = b.owner ?? "";
    });
    struct.count = boxes.length;
    struct.computeBoundingSphere();
    this.structMesh = struct;

    const products = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshStandardMaterial({ roughness: 0.6 }), Math.max(1, slots.length));
    products.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.productOwner = [];
    slots.forEach((sl, i) => {
      products.setMatrixAt(i, sl.m);
      products.setColorAt(i, sl.color);
      this.productOwner[i] = sl.owner;
    });
    products.count = slots.length;
    products.computeBoundingSphere();
    this.productMesh = products;

    const tagMesh = new THREE.InstancedMesh(unit.clone(), new THREE.MeshBasicMaterial(), Math.max(1, tags.length));
    tags.forEach((t, i) => {
      tagMesh.setMatrixAt(i, t.m);
      tagMesh.setColorAt(i, this.statusColors[0]);
    });
    tagMesh.count = tags.length;
    this.tagMesh = tagMesh;
    this.statics.add(struct, products, tagMesh);
    // Keep each section's matrices so a slot can be shown again after a restock.
    for (const sec of this.sections) sec.matrices = sec.slots.map((i) => slots[i].m);

    // Department names floating over their zones; aisle signs over the aisles.
    for (const d of L.departments) {
      const z = d.zones[0];
      if (!z) continue;
      const s = textSprite(d.name.toUpperCase(), { bg: `hsl(${d.hue} 55% ${dark ? "34%" : "42%"} / 0.92)`, fg: "#ffffff", height: 1.5 });
      s.position.set(z.x + z.w / 2, z.h <= 6 ? 6.2 : 7.4, z.y + Math.min(z.h / 2, z.h <= 6 ? z.h / 2 : 1));
      this.statics.add(s);
    }
    for (const a of aisleLabelSpots(L)) {
      const code = L.aisles.find((x) => x.id === a.aisle)?.code || String(a.aisle);
      const s = textSprite(code, { bg: theme.accent, fg: "#ffffff", height: 1.1 });
      s.position.set(a.x, SHELF_H + 1.1, a.bottom + 0.5);
      this.statics.add(s);
    }

    // Cameras on poles, with their view cones.
    const camBody = new THREE.BoxGeometry(0.9, 0.42, 0.46);
    const lens = new THREE.CylinderGeometry(0.17, 0.2, 0.2, 14).rotateZ(Math.PI / 2).translate(0.52, 0, 0);
    const pole = new THREE.CylinderGeometry(0.07, 0.07, CAM_H, 8).translate(0, CAM_H / 2, 0);
    const camMat = new THREE.MeshStandardMaterial({ color: dark ? 0xe8e8ec : 0x2a2a30, roughness: 0.4 });
    const lensMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.2, metalness: 0.4 });
    const ledMat = new THREE.MeshBasicMaterial({ color: color(theme.danger) });
    const accent = color(theme.accent);
    for (const cam of L.cameras) {
      const a = THREE.MathUtils.degToRad(cam.angle);
      const g = new THREE.Group();
      g.position.set(cam.x, 0, cam.y);
      const p = new THREE.Mesh(pole, camMat);
      p.userData.cameraId = cam.id;
      g.add(p);
      const head = new THREE.Group();
      head.position.y = CAM_H;
      head.rotation.y = -a;
      const tilt = new THREE.Group();
      tilt.rotation.z = -Math.atan2(CAM_H, cam.range * 0.5);
      const b = new THREE.Mesh(camBody, camMat);
      b.userData.cameraId = cam.id;
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), ledMat);
      led.position.set(-0.2, 0.23, 0.12);
      tilt.add(b, new THREE.Mesh(lens, lensMat), led);
      head.add(tilt);
      g.add(head);
      this.statics.add(g);

      // Cone: a sheet from the lens to the arc on the floor, and the floor sector.
      const n = 24;
      const arc: THREE.Vector3[] = [];
      for (let i = 0; i <= n; i++) {
        const t = a + THREE.MathUtils.degToRad(-cam.fov / 2 + (cam.fov * i) / n);
        arc.push(
          new THREE.Vector3(
            THREE.MathUtils.clamp(cam.x + Math.cos(t) * cam.range, 0.5, L.w - 0.5),
            0.06,
            THREE.MathUtils.clamp(cam.y + Math.sin(t) * cam.range, 0.5, L.h - 0.5),
          ),
        );
      }
      const apex = new THREE.Vector3(cam.x, CAM_H, cam.y);
      const centre = new THREE.Vector3(cam.x, 0.06, cam.y);
      const sheet: number[] = [];
      const fan: number[] = [];
      for (let i = 0; i < n; i++) {
        sheet.push(...apex.toArray(), ...arc[i].toArray(), ...arc[i + 1].toArray());
        fan.push(...centre.toArray(), ...arc[i].toArray(), ...arc[i + 1].toArray());
      }
      sheet.push(...apex.toArray(), ...centre.toArray(), ...arc[0].toArray());
      sheet.push(...apex.toArray(), ...centre.toArray(), ...arc[n].toArray());
      const mk = (pts: number[], opacity: number) => {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
        const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide }));
        m.renderOrder = 1;
        return m;
      };
      const edge = new THREE.BufferGeometry().setFromPoints([arc[0], apex, arc[n], ...arc.slice().reverse()]);
      const lines = new THREE.Line(edge, new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.5 }));
      this.conesGroup.add(mk(sheet, dark ? 0.06 : 0.07), mk(fan, dark ? 0.12 : 0.14), lines);
    }

    if (firstTime) {
      // Start on the overview, no flight.
      this.preset("overview", null, new Set());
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

  private buildShelf(
    s: Shelf,
    L: StoreLayout,
    box: (x0: number, z0: number, w: number, d: number, y0: number, h: number, c: THREE.Color, owner?: string) => void,
    addSlot: (x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, c: THREE.Color, owner: string) => number,
    addTag: (x: number, z: number, sx: number, sz: number) => number,
    m: { frameC: THREE.Color; boardC: THREE.Color; glassMat: THREE.Material; ringMat: THREE.Material; dark: boolean },
  ) {
    const n = Math.max(1, s.products.length);
    const productColor = (id: string) => new THREE.Color().setHSL((hash(id) % 360) / 360, m.dark ? 0.5 : 0.55, m.dark ? 0.5 : 0.55);

    if (s.kind === "rack") {
      const cx = s.x + s.w / 2;
      const cz = s.y + s.h / 2;
      const r = Math.min(s.w, s.h) / 2 - 0.15;
      box(cx - 0.08, cz - 0.08, 0.16, 0.16, 0, 2.9, m.frameC, s.id);
      box(cx - r * 0.7, cz - r * 0.7, r * 1.4, r * 1.4, 0, 0.12, m.frameC, s.id);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.05, 6, 32).rotateX(Math.PI / 2), m.ringMat);
      ring.position.set(cx, 2.8, cz);
      this.statics.add(ring);
      s.products.forEach((p) => {
        const base = productColor(p.id);
        const count = 14;
        const sec: Section = { productId: p.id, max: p.max, fallback: p.stock, slots: [], matrices: [], tags: [], shown: -1, status: -1 };
        for (let k = 0; k < count; k++) {
          const t = (k / count) * Math.PI * 2;
          const c = base.clone().offsetHSL(0, 0, ((k % 3) - 1) * 0.06);
          sec.slots.push(addSlot(cx + Math.cos(t) * r, 1.4, cz + Math.sin(t) * r, 0.62, 1.3, 0.07, -t, c, s.id));
        }
        sec.tags.push(addTag(cx, cz + r * 0.7 + 0.02, 0.9, 0.06));
        this.sections.push(sec);
      });
      return;
    }

    const vertical = s.h >= s.w;
    const fridge = s.kind === "fridge";
    const height = fridge ? 3.8 : SHELF_H;
    // Frame: base, centre spine (or back panel for fridges), boards, top cap.
    box(s.x + 0.05, s.y + 0.05, s.w - 0.1, s.h - 0.1, 0, 0.3, m.frameC, s.id);
    // Faces that hold products: both long sides, or only the side facing the room for fridges.
    let faces: (-1 | 1)[] = [-1, 1];
    if (fridge) {
      const mid = vertical ? s.x + s.w / 2 : s.y + s.h / 2;
      const centre = vertical ? L.w / 2 : L.h / 2;
      faces = [centre > mid ? 1 : -1];
    }
    const thick = vertical ? s.w : s.h;
    if (fridge) {
      const back = faces[0] > 0 ? 0 : thick - 0.15;
      if (vertical) box(s.x + back, s.y, 0.15, s.h, 0, height, m.frameC, s.id);
      else box(s.x, s.y + back, s.w, 0.15, 0, height, m.frameC, s.id);
      if (vertical) {
        box(s.x, s.y, s.w, 0.12, 0, height, m.frameC, s.id);
        box(s.x, s.y + s.h - 0.12, s.w, 0.12, 0, height, m.frameC, s.id);
      } else {
        box(s.x, s.y, 0.12, s.h, 0, height, m.frameC, s.id);
        box(s.x + s.w - 0.12, s.y, 0.12, s.h, 0, height, m.frameC, s.id);
      }
      const glass = new THREE.Mesh(new THREE.BoxGeometry(s.w, height, s.h), m.glassMat);
      glass.position.set(s.x + s.w / 2, height / 2, s.y + s.h / 2);
      glass.renderOrder = 1;
      this.statics.add(glass);
    } else if (vertical) box(s.x + s.w / 2 - 0.06, s.y + 0.05, 0.12, s.h - 0.1, 0, height, m.frameC, s.id);
    else box(s.x + 0.05, s.y + s.h / 2 - 0.06, s.w - 0.1, 0.12, 0, height, m.frameC, s.id);
    for (const ly of LEVELS.slice(1)) box(s.x + 0.05, s.y + 0.05, s.w - 0.1, s.h - 0.1, ly - 0.06, 0.06, m.boardC, s.id);
    box(s.x + 0.05, s.y + 0.05, s.w - 0.1, s.h - 0.1, height - 0.08, 0.08, m.frameC, s.id);

    s.products.forEach((p, i) => {
      const r = sectionRect(s, i, n);
      const len = vertical ? r.h : r.w;
      const per = Math.max(1, Math.floor(len / 0.7));
      const step = len / per;
      const base = productColor(p.id);
      const tall = 0.55 + ((hash(p.id) >> 8) % 30) / 100;
      const sec: Section = { productId: p.id, max: p.max, fallback: p.stock, slots: [], matrices: [], tags: [], shown: -1, status: -1 };
      const order: number[] = [];
      for (const face of faces) {
        const depth = fridge ? thick * 0.7 : thick * 0.36;
        const across = fridge ? thick / 2 + face * (thick * 0.05) : thick / 2 + face * (thick * 0.25);
        for (const ly of LEVELS) {
          for (let k = 0; k < per; k++) {
            const along = (vertical ? r.y : r.x) + step * (k + 0.5);
            const x = vertical ? s.x + across : along;
            const z = vertical ? along : s.y + across;
            const c = base.clone().offsetHSL(0, 0, (((k + ly * 3) % 3) - 1) * 0.05);
            const idx = vertical
              ? addSlot(x, ly, z, depth, tall, step * 0.82, 0, c, s.id)
              : addSlot(x, ly, z, step * 0.82, tall, depth, 0, c, s.id);
            order.push(idx);
          }
        }
        // Shelf-edge tag on the floor-level base, the colour of the stock state.
        const tx = vertical ? s.x + thick / 2 + face * (thick / 2 + 0.01) : r.x + r.w / 2;
        const tz = vertical ? r.y + r.h / 2 : s.y + thick / 2 + face * (thick / 2 + 0.01);
        sec.tags.push(vertical ? addTag(tx, tz, 0.04, len * 0.9) : addTag(tx, tz, len * 0.9, 0.04));
      }
      // Empty in a scattered order, so a half-empty shelf looks picked over, not cut in half.
      const seed = hash(p.id);
      sec.slots = order
        .map((idx, j) => ({ idx, k: (Math.imul(j + 1, 2654435761) ^ seed) >>> 0 }))
        .sort((a, b) => a.k - b.k)
        .map((o) => o.idx);
      this.sections.push(sec);
    });
  }

  /* ---------------- Per frame ---------------- */

  private updateStock(sim: StoreSim | null) {
    const prod = this.productMesh;
    const tags = this.tagMesh;
    if (!prod || !tags) return;
    let dirty = false;
    let tagDirty = false;
    for (const sec of this.sections) {
      const left = sim ? (sim.stock.get(sec.productId) ?? 0) : sec.fallback;
      const ratio = sec.max > 0 ? Math.max(0, Math.min(1, left / sec.max)) : 0;
      const shown = left <= 0 ? 0 : Math.max(1, Math.round(ratio * sec.slots.length));
      const status = left <= 0 ? 2 : ratio <= 0.25 ? 1 : 0;
      if (shown !== sec.shown) {
        sec.slots.forEach((idx, j) => prod.setMatrixAt(idx, j < shown ? sec.matrices[j] : HIDDEN));
        sec.shown = shown;
        dirty = true;
      }
      if (status !== sec.status) {
        for (const t of sec.tags) tags.setColorAt(t, this.statusColors[status]);
        sec.status = status;
        tagDirty = true;
      }
    }
    if (dirty) prod.instanceMatrix.needsUpdate = true;
    if (tagDirty && tags.instanceColor) tags.instanceColor.needsUpdate = true;
  }

  private updateShoppers(list: Shopper[], f: Frame3D) {
    const dark = f.theme.dark;
    let i = 0;
    const seen = new Set<number>();
    const up = THREE.Object3D.DEFAULT_UP;
    for (const s of list) {
      if (i >= MAX_SHOPPERS) break;
      seen.add(s.id);
      const x = s.x + s.ox;
      const z = s.y + s.oy;
      let p = this.pose.get(s.id);
      if (!p) {
        p = { x, y: z, yaw: -Math.PI / 2, phase: 0 };
        this.pose.set(s.id, p);
      }
      const dx = x - p.x;
      const dz = z - p.y;
      const moved = Math.hypot(dx, dz);
      if (moved > 0.002) {
        const want = Math.atan2(dz, dx);
        let diff = want - p.yaw;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        p.yaw += diff * Math.min(1, f.dt * 10);
        p.phase += moved * 3.2;
      }
      p.x = x;
      p.y = z;
      const bob = s.action === "walk" ? Math.abs(Math.sin(p.phase)) * 0.1 : 0;
      this.tmpQ.setFromAxisAngle(up, -p.yaw);
      this.tmpM.compose(this.tmpV.set(x, bob, z), this.tmpQ, this.tmpS.set(1, 1, 1));
      this.bodies.setMatrixAt(i, this.tmpM);
      this.heads.setMatrixAt(i, this.tmpM);
      this.packs.setMatrixAt(i, s.backpack ? this.tmpM : HIDDEN);
      this.blobs.setMatrixAt(i, this.tmpM.compose(this.tmpV.set(x, 0, z), this.tmpQ.identity(), this.tmpS.set(1, 1, 1)));
      this.tmpC.setHSL(s.hue / 360, 0.45, dark ? 0.58 : 0.46);
      this.bodies.setColorAt(i, this.tmpC);
      const skins = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac];
      this.heads.setColorAt(i, this.tmpC.set(skins[s.id % skins.length]));
      i++;
    }
    for (const id of this.pose.keys()) if (!seen.has(id)) this.pose.delete(id);
    for (const m of [this.bodies, this.heads, this.packs, this.blobs]) {
      m.count = i;
      m.instanceMatrix.needsUpdate = true;
    }
    if (this.bodies.instanceColor) this.bodies.instanceColor.needsUpdate = true;
    if (this.heads.instanceColor) this.heads.instanceColor.needsUpdate = true;
  }

  private updateLabels(list: Shopper[], f: Frame3D) {
    let used = 0;
    const w = this.width;
    const h = this.height;
    for (const s of list) {
      const flagged = f.flagged.has(s.id);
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
      const bw = Math.max(10, bh * 0.55);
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
      const col = flagged ? f.theme.danger : f.theme.success;
      el.style.display = "block";
      el.style.zIndex = flagged ? "1" : "0";
      el.style.width = `${bw}px`;
      el.style.height = `${bh}px`;
      el.style.border = `${flagged ? 2 : 1.5}px solid ${col}`;
      el.style.transform = `translate(${cx - bw / 2}px, ${ty - 4}px)`;
      const tab = el.firstChild as HTMLSpanElement;
      tab.style.background = col;
      const text = flagged ? `person #${s.id} · flagged` : `person #${s.id}`;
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
        const under = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide }));
        const dashes = new THREE.Mesh(
          geo.clone(),
          new THREE.MeshBasicMaterial({ color: accent, map: this.dashTex, transparent: true, depthWrite: false, side: THREE.DoubleSide }),
        );
        // The dash texture is shared; don't let disposeTree dispose it.
        (dashes.material as THREE.MeshBasicMaterial).userData.shared = true;
        under.renderOrder = 4;
        dashes.renderOrder = 5;
        const start = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.1, 20), new THREE.MeshBasicMaterial({ color: color(f.theme.success) }));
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
      // Another view is already on the flagged person: leave this one where it is.
      if (f.focus && !f.flaggedInPane) {
        const ev = f.focus;
        if (sim?.shoppers.some((s) => s.id === ev.shopperId)) this.startFollow(ev.shopperId, sim);
        else {
          const target = new THREE.Vector3(ev.x, 1.5, ev.y);
          this.followId = null;
          this.framed = null;
          this.flyTo(() => ({ pos: target.clone().add(new THREE.Vector3(0, 20, 18)), target }));
        }
      }
    }

    this.updateStock(sim);
    const shoppers = sim?.shoppers ?? [];
    const inStore = (id?: number) => shoppers.some((s) => s.id === id && f.flagged.has(s.id));
    const focused = f.focus?.shopperId;
    this.flaggedId = inStore(focused) ? focused! : ([...f.flagged].reverse().find(inStore) ?? null);
    this.updateShoppers(shoppers, f);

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
      if (!f.flagged.has(s.id) || r >= this.rings.length) continue;
      const ring = this.rings[r];
      const beam = this.beams[r];
      ring.visible = beam.visible = true;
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
      (this.marker.material as THREE.MeshBasicMaterial).opacity = 0.5 + 0.4 * Math.sin(t * 5);
    } else this.marker.visible = false;

    // Selected shelf outline; found shelf glow and pin.
    const L = f.layout;
    const sel = f.selected ? L.shelves.find((s) => s.id === f.selected) : null;
    this.outline.visible = !!sel;
    if (sel) {
      this.outline.position.set(sel.x + sel.w / 2, 0, sel.y + sel.h / 2);
      this.outline.scale.set(sel.w + 0.3, (sel.kind === "fridge" ? 3.8 : sel.kind === "rack" ? 3 : SHELF_H) + 0.3, sel.h + 0.3);
    }
    const found = f.found ? L.shelves.find((s) => s.id === f.found!.shelfId) : null;
    this.highlight.visible = this.pin.visible = !!found;
    if (found && f.found) {
      const h = found.kind === "fridge" ? 3.8 : found.kind === "rack" ? 3 : SHELF_H;
      this.highlight.position.set(found.x + found.w / 2, 0, found.y + found.h / 2);
      this.highlight.scale.set(found.w + 0.4, h + 0.4, found.h + 0.4);
      (this.highlight.material as THREE.MeshBasicMaterial).opacity = 0.16 + 0.1 * Math.sin(t * 4);
      const sr = found.products.length > 0 ? sectionRect(found, f.found.section, found.products.length) : found;
      this.pin.position.set(sr.x + sr.w / 2, h + 0.8 + Math.abs(Math.sin(t * 2.5)) * 0.6, sr.y + sr.h / 2);
    }
    this.updateRoute(f);

    this.updateCamera(f.now, f.dt, sim);
    this.extra.render();
    this.renderer.render(this.scene, this.camera);
    this.updateLabels(shoppers, f);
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
