import * as THREE from "three";
import type { SpaceCoverage } from "@/types";

const SEGMENTS = 192; // around the whole circle; fine enough to look round
const GLOW_IN = 0.08; // m inside the room's edge where the glow starts
const GLOW_OUT = 0.45; // m beyond the edge where it has faded out
const DASH = 0.012; // half width of the dashed edge line, m
const COLOR = new THREE.Color(0xf0a94a); // soft amber, calmer than the warning yellow
const BREATH_SECONDS = 3.2;
const Y = 0.004; // just above the floor and its grid

/** A soft amber glow on the floor at the room's edge wherever it hasn't been
 * scanned yet, with a faint dashed line along the edge. Fixed geometry whose
 * brightness and radius ease per frame, so a new map never makes it jump. */
export class CoverageRing {
  readonly group = new THREE.Group();
  private geometry = new THREE.BufferGeometry();
  private material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  private center = new THREE.Vector2();
  private unseen: number[] = []; // per slice, eased toward 1 (unseen) or 0
  private reach: number[] = [];
  private target: SpaceCoverage | null = null;
  private placed = false;

  constructor() {
    // Per segment: two glow quads (inward, outward) and one dash quad, 6 vertices each.
    const n = SEGMENTS * 3 * 6;
    this.geometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3));
    this.geometry.setAttribute("color", new THREE.Float32BufferAttribute(new Float32Array(n * 4), 4));
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false; // vertices move every frame; the bounds would go stale
    mesh.renderOrder = 1;
    this.group.add(mesh);
    this.group.visible = false;
  }

  update(coverage: SpaceCoverage | null): void {
    this.target = coverage;
    if (!coverage) {
      this.placed = false;
      return;
    }
    const n = coverage.seen.length;
    if (!this.placed || this.unseen.length !== n) {
      this.center.set(...coverage.center);
      this.unseen = coverage.seen.map(() => 0); // fade in from nothing
      this.reach = [...coverage.reach];
      this.placed = true;
    }
  }

  animate(ease: (rate: number) => number, now: number): void {
    const c = this.target;
    let strongest = 0;
    if (c && this.placed) {
      const rate = ease(2);
      this.center.lerp(new THREE.Vector2(...c.center), rate);
      c.seen.forEach((seen, i) => {
        this.unseen[i] += ((seen ? 0 : 1) - this.unseen[i]) * rate;
        this.reach[i] += (c.reach[i] - this.reach[i]) * rate;
        strongest = Math.max(strongest, this.unseen[i]);
      });
    } else {
      this.unseen = this.unseen.map((u) => u * (1 - ease(3)));
      strongest = Math.max(0, ...this.unseen);
    }
    this.group.visible = strongest > 0.01;
    if (!this.group.visible) return;
    const breath = 0.78 + 0.22 * Math.sin((now / 1000) * ((Math.PI * 2) / BREATH_SECONDS));
    this.draw(breath);
  }

  /** Brightness and edge distance at a bearing, blended between slice middles
   * so the ends of an unseen stretch fade out instead of stopping hard. */
  private at(angle: number): [number, number] {
    const n = this.unseen.length;
    const p = THREE.MathUtils.euclideanModulo(angle / ((Math.PI * 2) / n) - 0.5, n);
    const i = Math.floor(p);
    const j = (i + 1) % n;
    const t = p - i;
    return [this.unseen[i] * (1 - t) + this.unseen[j] * t, this.reach[i] * (1 - t) + this.reach[j] * t];
  }

  private draw(breath: number): void {
    const pos = this.geometry.attributes.position as THREE.BufferAttribute;
    const col = this.geometry.attributes.color as THREE.BufferAttribute;
    let v = 0;
    const put = (angle: number, r: number, alpha: number) => {
      pos.setXYZ(v, this.center.x + Math.cos(angle) * r, Y, this.center.y + Math.sin(angle) * r);
      col.setXYZW(v, COLOR.r, COLOR.g, COLOR.b, alpha);
      v++;
    };
    // A quad between radii r0 and r1 (per end) from angle a to b, alphas inner/outer.
    const quad = (a: number, b: number, ra: [number, number], rb: [number, number], wa: number[], wb: number[]) => {
      put(a, ra[0], wa[0]);
      put(a, ra[1], wa[1]);
      put(b, rb[1], wb[1]);
      put(a, ra[0], wa[0]);
      put(b, rb[1], wb[1]);
      put(b, rb[0], wb[0]);
    };
    for (let k = 0; k < SEGMENTS; k++) {
      const a = (k / SEGMENTS) * Math.PI * 2;
      const b = ((k + 1) / SEGMENTS) * Math.PI * 2;
      const [wa, ra] = this.at(a);
      const [wb, rb] = this.at(b);
      const glowA = 0.32 * wa * breath;
      const glowB = 0.32 * wb * breath;
      quad(a, b, [ra - GLOW_IN, ra], [rb - GLOW_IN, rb], [0, glowA], [0, glowB]);
      quad(a, b, [ra, ra + GLOW_OUT], [rb, rb + GLOW_OUT], [glowA, 0], [glowB, 0]);
      const dash = k % 3 === 0 ? 0 : 0.7; // two segments on, one off
      quad(a, b, [ra - DASH, ra + DASH], [rb - DASH, rb + DASH], [dash * wa, dash * wa], [dash * wb, dash * wb]);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
  }
}
