import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { fitNear } from "../depth";

export interface Pose {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  /** Vertical field of view in degrees; the scene's own when left out. */
  fov?: number;
  /** Follows its subject every frame and can't be dragged (a CCTV camera, a person). */
  locked?: boolean;
}

interface View {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  angle: string;
  w: number;
  h: number;
  /** Place the camera again: new angle, or new shape before anyone dragged it. */
  stale: boolean;
  moved: boolean;
}

export interface ExtraViewOptions {
  fov: number;
  near: number;
  far: number;
  minDistance: number;
  maxDistance: number;
  maxPolarAngle: number;
  /** Where to stand for an angle, given the pane's width / height. Null: keep the last picture's position. */
  pose: (angle: string, aspect: number) => Pose | null;
  /** Set up whatever depends on where the viewer stands (roof, walls in the way). The main view must do the same for its own camera afterwards. */
  before?: (camera: THREE.PerspectiveCamera, angle: string) => void;
}

/**
 * More angles on a scene that already has a main view. Each is drawn with the
 * scene's own renderer and copied to a plain 2D canvas, so there is one WebGL
 * context however many views are open (phones allow only a few).
 *
 * Call render() right before the main view renders: it uses the main canvas as
 * scratch space.
 */
export class ExtraViews {
  private views = new Map<number, View>();
  private size = new THREE.Vector2();

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    private o: ExtraViewOptions,
  ) {}

  set(index: number, canvas: HTMLCanvasElement, angle: string): void {
    const old = this.views.get(index);
    if (old?.canvas === canvas) {
      if (old.angle !== angle) {
        old.angle = angle;
        old.stale = true;
        old.moved = false;
      }
      return;
    }
    this.remove(index);
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    const camera = new THREE.PerspectiveCamera(this.o.fov, 1, this.o.near, this.o.far);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.1;
    controls.minDistance = this.o.minDistance;
    controls.maxDistance = this.o.maxDistance;
    controls.maxPolarAngle = this.o.maxPolarAngle;
    const view: View = { canvas, ctx, camera, controls, angle, w: 0, h: 0, stale: true, moved: false };
    controls.addEventListener("start", () => (view.moved = true));
    this.views.set(index, view);
  }

  remove(index: number): void {
    this.views.get(index)?.controls.dispose();
    this.views.delete(index);
  }

  dispose(): void {
    for (const i of [...this.views.keys()]) this.remove(i);
  }

  render(): void {
    const { renderer } = this;
    renderer.shadowMap.autoUpdate = true;
    if (this.views.size === 0) return;
    renderer.getSize(this.size);
    if (this.size.x < 2 || this.size.y < 2) return;
    const dpr = renderer.getPixelRatio();

    for (const v of this.views.values()) {
      const w = v.canvas.clientWidth;
      const h = v.canvas.clientHeight;
      if (w < 2 || h < 2) continue;
      if (w !== v.w || h !== v.h) {
        v.w = w;
        v.h = h;
        if (!v.moved) v.stale = true;
      }
      this.place(v, w / h);

      // Never larger than the main canvas, which is where it's drawn first.
      const k = Math.min(1, this.size.x / w, this.size.y / h);
      const pw = Math.max(1, Math.floor(w * k * dpr));
      const ph = Math.max(1, Math.floor(h * k * dpr));
      if (v.canvas.width !== pw || v.canvas.height !== ph) {
        v.canvas.width = pw;
        v.canvas.height = ph;
      }
      v.camera.updateMatrixWorld();
      this.o.before?.(v.camera, v.angle);
      renderer.setViewport(0, this.size.y - h * k, w * k, h * k);
      renderer.render(this.scene, v.camera);
      v.ctx.drawImage(renderer.domElement, 0, 0, pw, ph, 0, 0, pw, ph);
      // The shadows are the same from every angle: draw them once a frame.
      renderer.shadowMap.autoUpdate = false;
    }
    renderer.setViewport(0, 0, this.size.x, this.size.y);
  }

  private place(v: View, aspect: number): void {
    const pose = v.stale || !v.controls.enabled ? this.o.pose(v.angle, aspect) : null;
    if (pose) {
      v.stale = false;
      v.controls.enabled = !pose.locked;
      v.camera.position.copy(pose.pos);
      v.controls.target.copy(pose.target);
      v.camera.fov = pose.fov ?? this.o.fov;
      v.camera.lookAt(pose.target);
    }
    v.camera.aspect = aspect;
    v.camera.updateProjectionMatrix();
    if (v.controls.enabled) v.controls.update();
    fitNear(v.camera, v.controls.target, this.o.near);
  }
}
