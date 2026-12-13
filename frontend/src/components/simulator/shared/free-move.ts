import * as THREE from "three";
import type { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";

export interface FreeMoveOptions {
  /** Walking speed, in scene units a second. */
  speed: number;
  /** Middle of the building, and the radius of a circle around it. */
  center: () => THREE.Vector3;
  radius: () => number;
  /** Lowest the viewer may go. */
  floor: number;
  /** The person took over: stop any flight or following. */
  onTake: () => void;
  /** Switched off: back to a standard view. */
  onOff: () => void;
}

/** Blender's axes: X to the right, Y away from you, Z up. */
export const AXES = [
  { id: "X", dir: new THREE.Vector3(1, 0, 0) },
  { id: "-X", dir: new THREE.Vector3(-1, 0, 0) },
  { id: "Y", dir: new THREE.Vector3(0, 0, -1) },
  { id: "-Y", dir: new THREE.Vector3(0, 0, 1) },
  { id: "Z", dir: new THREE.Vector3(0, 1, 0) },
] as const;
export type AxisId = (typeof AXES)[number]["id"];

const MOVES: Record<string, [right: number, up: number, ahead: number]> = {
  KeyW: [0, 0, 1],
  ArrowUp: [0, 0, 1],
  KeyS: [0, 0, -1],
  ArrowDown: [0, 0, -1],
  KeyA: [-1, 0, 0],
  ArrowLeft: [-1, 0, 0],
  KeyD: [1, 0, 0],
  ArrowRight: [1, 0, 0],
  KeyE: [0, 1, 0],
  KeyQ: [0, -1, 0],
};
const VIEWS: Record<string, AxisId> = { Digit1: "-Y", Numpad1: "-Y", Digit3: "X", Numpad3: "X", Digit7: "Z", Numpad7: "Z" };

/** How far out you can go, in building radii. */
const REACH = 10;

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * Moving about as in Blender: drag or middle-drag to orbit, Shift-drag to pan,
 * scroll to zoom and on through, WASD with Q/E to fly, 1/3/7 for front, right
 * and top. No limits on angle and no walls in the way. Touch screens steer with
 * `stick` and `lift`, set by the on-screen controls.
 */
export class FreeMove {
  stick = { x: 0, y: 0 };
  lift = 0;
  private on = false;
  private keys = new Set<string>();
  private fast = false;
  private saved: Partial<OrbitControls> | null = null;
  private velocity = new THREE.Vector3();
  private push = 0;
  private last = 0;
  private anim: { t0: number; pos: THREE.Vector3; target: THREE.Vector3; toPos: THREE.Vector3; toTarget: THREE.Vector3 } | null = null;
  private ahead = new THREE.Vector3();
  private right = new THREE.Vector3();
  private step = new THREE.Vector3();
  private below = new THREE.Vector3();

  constructor(
    private camera: THREE.PerspectiveCamera,
    private controls: OrbitControls,
    private o: FreeMoveOptions,
  ) {}

  /** Distance to the pivot while flying. */
  private get close(): number {
    return this.o.speed * 0.3;
  }

  get active(): boolean {
    return this.on;
  }

  enable(): void {
    if (this.on) return;
    const c = this.controls;
    this.on = true;
    this.last = performance.now();
    this.saved = {
      minDistance: c.minDistance,
      maxDistance: c.maxDistance,
      maxPolarAngle: c.maxPolarAngle,
      screenSpacePanning: c.screenSpacePanning,
      mouseButtons: { ...c.mouseButtons },
    };
    c.minDistance = 0.05;
    c.maxDistance = this.o.radius() * REACH;
    c.screenSpacePanning = true;
    c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN }; // Shift turns an orbit into a pan
    c.addEventListener("start", this.onStart);
    // Ahead of the orbit's own wheel handling.
    c.domElement?.addEventListener("wheel", this.onWheel as EventListener, { passive: false, capture: true });
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.release);
    this.o.onTake();
  }

  disable(): void {
    if (!this.stop()) return;
    this.o.onOff();
  }

  dispose(): void {
    this.stop();
  }

  private stop(): boolean {
    if (!this.on) return false;
    this.on = false;
    this.release();
    this.anim = null;
    this.velocity.set(0, 0, 0);
    Object.assign(this.controls, this.saved);
    this.controls.removeEventListener("start", this.onStart);
    this.controls.domElement?.removeEventListener("wheel", this.onWheel as EventListener, { capture: true });
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.release);
    return true;
  }

  /** Look at the whole building straight along an axis. */
  view(id: AxisId): void {
    const dir = AXES.find((a) => a.id === id)!.dir;
    const half = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const r = this.o.radius();
    // Seen from the side a building is wide and low, and its near wall is closer than its middle.
    const dist = Math.max(r / (half * this.camera.aspect), (dir.y ? r : r / 2) / half) + (dir.y ? 0 : r / 2);
    const target = this.o.center();
    // Exactly overhead has no "up" for the orbit; a hair off does.
    const pos = target.clone().addScaledVector(dir, dist * 1.05);
    if (dir.y > 0) pos.z += 0.01;
    pos.y = Math.max(pos.y, this.o.floor);
    this.o.onTake();
    this.anim = { t0: performance.now(), pos: this.camera.position.clone(), target: this.controls.target.clone(), toPos: pos, toTarget: target };
  }

  /** Where the axes point on screen: x right, y down, z towards the viewer, each -1 to 1. */
  project(id: AxisId, out: THREE.Vector3): THREE.Vector3 {
    out.copy(AXES.find((a) => a.id === id)!.dir).transformDirection(this.camera.matrixWorldInverse);
    out.y = -out.y;
    return out;
  }

  /** Call once a frame, right before controls.update(). */
  update(): void {
    if (!this.on) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const { camera, controls, o } = this;

    let x = this.stick.x;
    let y = this.lift;
    let z = -this.stick.y;
    for (const k of this.keys) {
      const m = MOVES[k];
      x += m[0];
      y += m[1];
      z += m[2];
    }
    const moving = x !== 0 || y !== 0 || z !== 0;
    if (moving && this.anim) this.anim = null;

    if (this.anim) {
      const a = this.anim;
      const t = Math.min(1, (now - a.t0) / 450);
      const e = 1 - Math.pow(1 - t, 3);
      camera.position.lerpVectors(a.pos, a.toPos, e);
      controls.target.lerpVectors(a.target, a.toTarget, e);
      if (t >= 1) this.anim = null;
      return;
    }

    camera.getWorldDirection(this.ahead);
    this.right.setFromMatrixColumn(camera.matrixWorld, 0);
    // Walking pace inside; faster from high up or far out, where everything is far away.
    const out = Math.max(camera.position.y, camera.position.distanceTo(o.center()) - o.radius());
    const pace = o.speed * Math.max(1, out / (o.speed * 2)) * (this.fast ? 3 : 1);
    this.step.set(0, 0, 0).addScaledVector(this.right, x).addScaledVector(this.ahead, z);
    this.step.y += y;
    if (this.step.lengthSq() > 1) this.step.normalize();
    this.velocity.lerp(this.step.multiplyScalar(pace), 1 - Math.exp(-dt * 10));
    // Let go: come to a full stop instead of creeping on.
    if (!moving && this.velocity.lengthSq() < 0.01 * pace * pace) this.velocity.set(0, 0, 0);

    if (moving) {
      // Flying: turn on the spot from here on, not around something far away.
      controls.target.copy(camera.position).addScaledVector(this.ahead, this.close);
    }
    this.step.copy(this.velocity).multiplyScalar(dt);
    // Scrolling up close carries on through, instead of stopping at the pivot.
    const glide = this.push * (1 - Math.exp(-dt * 10));
    this.push -= glide;
    this.step.addScaledVector(this.ahead, glide);
    camera.position.add(this.step);
    controls.target.add(this.step);
    // Orbiting stops at the ground.
    const d = Math.max(0.01, camera.position.distanceTo(controls.target));
    controls.maxPolarAngle = Math.acos(THREE.MathUtils.clamp((o.floor - controls.target.y) / d, -1, 1));
  }

  /** Call right after controls.update(): keeps the viewer above ground and within reach of the building. */
  limit(): void {
    if (!this.on) return;
    const p = this.camera.position;
    const c = this.o.center();
    const r = this.o.radius() * REACH;
    this.step.set(
      THREE.MathUtils.clamp(p.x, c.x - r, c.x + r) - p.x,
      THREE.MathUtils.clamp(p.y, this.o.floor, r) - p.y,
      THREE.MathUtils.clamp(p.z, c.z - r, c.z + r) - p.z,
    );
    if (this.step.lengthSq() === 0) return;
    p.add(this.step);
    this.controls.target.add(this.step);
  }

  /** What the near plane should be fitted to: the pivot, or the ground when that's further off. */
  depthTarget(): THREE.Vector3 {
    return this.on ? this.below.set(this.camera.position.x, 0, this.camera.position.z) : this.controls.target;
  }

  private onStart = () => {
    this.anim = null;
  };

  private onWheel = (e: WheelEvent) => {
    this.anim = null;
    if (e.deltaY >= 0 || this.camera.position.distanceTo(this.controls.target) > this.close * 2) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const lines = e.deltaMode === 1 ? 33 : 1;
    this.push -= THREE.MathUtils.clamp((e.deltaY * lines) / 100, -1, 1) * this.o.speed * 0.35;
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || document.querySelector(":popover-open, dialog[open]")) return;
    this.fast = e.shiftKey;
    if (VIEWS[e.code]) this.view(VIEWS[e.code]);
    else if (MOVES[e.code]) {
      this.keys.add(e.code);
      this.o.onTake();
    } else return;
    e.preventDefault(); // arrows would scroll the page
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.fast = e.shiftKey;
    this.keys.delete(e.code);
  };

  private release = () => {
    this.keys.clear();
    this.fast = false;
    this.stick = { x: 0, y: 0 };
    this.lift = 0;
  };

  /** On-screen stick and buttons. */
  steer(x: number, y: number): void {
    this.stick = { x, y };
    if (x || y) this.o.onTake();
  }
  rise(v: number): void {
    this.lift = v;
    if (v) this.o.onTake();
  }
}
