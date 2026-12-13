/**
 * Warehouse traffic: timed trips that never cross.
 *
 * A trip is a list of poses, one per plan step, plus how far along it its owner
 * is at every step (standing still repeats a pose). A new trip is fitted around
 * everyone's booked trips, waiting wherever it would hit someone. Every trip ends
 * at its owner's own parking spot, which nobody else's trip touches, so there is
 * always a way to finish: no collisions and no standoffs.
 *
 * Pure TypeScript, like sim.ts.
 */

export interface Pose {
  x: number;
  y: number;
  heading: number;
}

/** Size on the floor, along the heading (back, front) and to each side, in metres. */
export interface Shape {
  back: number;
  front: number;
  side: number;
}

/** As drawn: a person holding a carton; a forklift from counterweight to fork tips. */
export const SHAPES: Record<"person" | "forklift", Shape> = {
  person: { back: 0.25, front: 0.5, side: 0.27 },
  forklift: { back: 1.28, front: 2, side: 0.58 },
};

export interface Trip {
  shape: Shape;
  poses: Pose[];
  /** Plan step the trip starts at. */
  start: number;
  /** Index into poses at each step from start; the last one holds for good. */
  at: number[];
}

/** Seconds per plan step. */
export const PLAN_DT = 0.2;
/** Kept free around everyone, in metres. */
const MARGIN = 0.1;
/** Longest anyone waits along one trip, in plan steps. */
const MAX_WAIT = 450;

/** A box on the floor: middle, direction, half length and half width. */
interface Box {
  x: number;
  y: number;
  c: number;
  s: number;
  l: number;
  w: number;
}

function boxOf(p: Pose, shape: Shape, margin: number): Box {
  const c = Math.cos(p.heading);
  const s = Math.sin(p.heading);
  const mid = (shape.front - shape.back) / 2;
  return { x: p.x + mid * c, y: p.y + mid * s, c, s, l: (shape.front + shape.back) / 2 + margin, w: shape.side + margin };
}

/** Separating axis test for two boxes. */
function overlap(a: Box, b: Box): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const reach = a.l + a.w + b.l + b.w;
  if (dx * dx + dy * dy > reach * reach) return false;
  const c = Math.abs(a.c * b.c + a.s * b.s);
  const s = Math.abs(a.c * b.s - a.s * b.c);
  return (
    Math.abs(dx * a.c + dy * a.s) < a.l + b.l * c + b.w * s &&
    Math.abs(dy * a.c - dx * a.s) < a.w + b.l * s + b.w * c &&
    Math.abs(dx * b.c + dy * b.s) < b.l + a.l * c + a.w * s &&
    Math.abs(dy * b.c - dx * b.s) < b.w + a.l * s + a.w * c
  );
}

/** Do two of them touch, standing like this? */
export function touching(a: Pose, as: Shape, b: Pose, bs: Shape, margin = 0): boolean {
  return overlap(boxOf(a, as, margin / 2), boxOf(b, bs, margin / 2));
}

/** Halfway between two poses, turning the short way. */
export function between(a: Pose, b: Pose, u: number): Pose {
  if (a === b) return a;
  const turn = Math.atan2(Math.sin(b.heading - a.heading), Math.cos(b.heading - a.heading));
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, heading: a.heading + turn * u };
}

/** Someone standing still for good. */
export const parked = (pose: Pose, shape: Shape, start: number): Trip => ({ shape, poses: [pose], start, at: [0] });

export const tripEnd = (t: Trip) => t.start + t.at.length - 1;

/** Longest stretch of waiting on the way, in plan steps. */
export function longestWait(t: Trip): number {
  let most = 0;
  let run = 0;
  for (let i = 1; i < t.at.length; i++) {
    run = t.at[i] === t.at[i - 1] ? run + 1 : 0;
    if (run > most) most = run;
  }
  return most;
}

/** Where its owner is at a (possibly fractional) plan step. */
export function poseAt(t: Trip, step: number): Pose {
  const i = Math.max(0, Math.min(t.at.length - 1, step - t.start));
  const i0 = Math.floor(i);
  const a = t.poses[t.at[i0]];
  return i === i0 ? a : between(a, t.poses[t.at[i0 + 1]], i - i0);
}

/**
 * Fit a trip around the booked ones: the same poses in the same order, waiting as
 * late and as little as it takes to touch nobody. Null if it can't be done now.
 */
export function fit(poses: Pose[], shape: Shape, start: number, booked: Trip[]): Trip | null {
  const L = poses.length;
  const end = Math.max(start, ...booked.map(tripEnd));
  // Everyone else at every half step from now until all of them stand still.
  const n = (end - start) * 2 + 1;
  const others = booked.map((t) => Array.from({ length: n }, (_, i) => boxOf(poseAt(t, start + i / 2), t.shape, MARGIN / 2)));
  const mine = poses.map((p) => boxOf(p, shape, MARGIN / 2));
  const half = poses.map((p, k) => (k + 1 < L ? boxOf(between(p, poses[k + 1], 0.5), shape, MARGIN / 2) : mine[k]));
  const clear = (b: Box, i: number) => {
    const k = Math.min(i, n - 1);
    for (const o of others) if (overlap(b, o[k])) return false;
    return true;
  };
  // reach[w][k]: can stand at pose k having waited w steps, so at step w + k.
  const reach: Uint8Array[] = [];
  for (let w = 0; w <= MAX_WAIT; w++) {
    const row = new Uint8Array(L);
    const prev = reach[w - 1];
    let any = false;
    for (let k = 0; k < L; k++) {
      const i = (w + k) * 2;
      const came =
        w + k === 0 ||
        (k > 0 && row[k - 1] === 1 && clear(half[k - 1], i - 1)) ||
        (prev !== undefined && prev[k] === 1 && clear(mine[k], i - 1));
      if (came && clear(mine[k], i)) {
        row[k] = 1;
        any = true;
      }
    }
    if (!any) return null;
    reach.push(row);
    if (!row[L - 1]) continue;
    // Its last spot has to stay free for good.
    let free = true;
    for (let i = (w + L - 1) * 2; i < n && free; i++) free = clear(mine[L - 1], i);
    if (!free) continue;
    const at: number[] = [];
    let k = L - 1;
    let v = w;
    for (;;) {
      at.push(k);
      if (k === 0 && v === 0) break;
      const i = (v + k) * 2;
      // Waits go as late as possible, so it gets everywhere as early as it can.
      if (v > 0 && reach[v - 1][k] && clear(mine[k], i - 1)) v--;
      else k--;
    }
    at.reverse();
    return { shape, poses, start, at };
  }
  return null;
}
