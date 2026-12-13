/**
 * Directions from a kiosk (or the entrance) to a product: the route on the plan
 * and the same route in words. Pure TypeScript, no DOM.
 */
import { doorCells, findPath, nearestFree, smoothPath, type Cell, type Grid, type ProductInfo } from "./engine";
import { aisleCode, type Kiosk, type StoreLayout } from "./layout";
import { aisleLabelSpots, sectionRect } from "./render";

/** One cell is about half a metre. */
const METRES_PER_CELL = 0.5;
const WALK_METRES_PER_MIN = 70;

export interface Point {
  x: number;
  y: number;
}

/** Where a customer stands when they ask, and which way they are looking. */
export interface StartPoint {
  cell: Cell;
  /** Degrees: 0 is right, 90 is down, like the cameras. */
  heading: number;
}

/** In front of the kiosk's screen, looking at it; without a kiosk, in the entrance looking in. */
export function startPoint(layout: StoreLayout, g: Grid, kiosk: Kiosk | null): StartPoint | null {
  if (kiosk) {
    const a = (kiosk.facing * Math.PI) / 180;
    const cell = nearestFree(g, kiosk.x + Math.round(Math.cos(a)), kiosk.y + Math.round(Math.sin(a)));
    return cell && { cell, heading: (kiosk.facing + 180) % 360 };
  }
  const doors = doorCells(layout, "entrance");
  return doors.length > 0 ? { cell: doors[Math.floor(doors.length / 2)], heading: 270 } : null;
}

/** The way to a product as points for drawing (cell centres), or null when it can't be reached. */
export function routeFrom(g: Grid, start: StartPoint | null, info: ProductInfo): Point[] | null {
  if (!start || !info.access) return null;
  const cells = findPath(g, start.cell, info.access);
  if (!cells) return null;
  return [{ x: start.cell.x + 0.5, y: start.cell.y + 0.5 }, ...smoothPath(g, cells)];
}

export type StepKind = "straight" | "left" | "right" | "back" | "arrive";

export interface Step {
  kind: StepKind;
  text: string;
  /** Length of this leg; 0 for the arrival. */
  metres: number;
}

export interface Directions {
  steps: Step[];
  metres: number;
  minutes: number;
}

/** Drops wiggles smaller than `eps` cells, so cutting a corner doesn't read as two turns (Douglas-Peucker). */
function simplify(pts: Point[], eps: number): Point[] {
  if (pts.length <= 2) return pts;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  let worst = 0;
  let at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = len < 1e-6 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / len;
    if (d > worst) {
      worst = d;
      at = i;
    }
  }
  if (worst <= eps) return [a, b];
  return [...simplify(pts.slice(0, at + 1), eps).slice(0, -1), ...simplify(pts.slice(at), eps)];
}

/** Signed turn in degrees, -180 to 180; positive is to the right (y grows downwards). */
function turn(from: number, to: number): number {
  return ((((to - from + 180) % 360) + 360) % 360) - 180;
}

const bearing = (a: Point, b: Point) => (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;

/** Something with a sign near a turning point: the end of an aisle, or a service counter. */
function landmark(layout: StoreLayout, p: Point): string | null {
  let best = 5;
  let name: string | null = null;
  const offer = (d: number, text: string) => {
    if (d < best) {
      best = d;
      name = text;
    }
  };
  for (const s of aisleLabelSpots(layout))
    offer(Math.min(Math.hypot(s.x - p.x, s.top - p.y), Math.hypot(s.x - p.x, s.bottom - p.y)), `Aisle ${aisleCode(layout, s.aisle)}`);
  for (const f of layout.fixtures) {
    if (!f.label) continue;
    const dx = Math.max(0, f.x - p.x, p.x - (f.x + f.w));
    const dy = Math.max(0, f.y - p.y, p.y - (f.y + f.h));
    offer(Math.hypot(dx, dy), /counter|caf/i.test(f.label) ? `the ${f.label}` : f.label);
  }
  return name;
}

interface Leg {
  /** 0, 90, 180 or 270. */
  dir: number;
  cells: number;
  end: Point;
}

/** A leg shorter than this is stepping around something, not a turn worth saying. */
const SHORT_LEG = 3;

/**
 * The route as straight legs along the aisles. People cut corners, but shelves
 * stand on a grid, so each leg is called by the nearest of the four directions.
 */
function toLegs(route: Point[]): Leg[] {
  const join = (legs: Leg[]) => {
    const out: Leg[] = [];
    for (const l of legs) {
      const prev = out[out.length - 1];
      if (prev && prev.dir === l.dir) {
        prev.cells += l.cells;
        prev.end = l.end;
      } else out.push({ ...l });
    }
    return out;
  };
  const pts = simplify(route, 1.5);
  const raw: Leg[] = [];
  for (let i = 1; i < pts.length; i++) {
    const real = bearing(pts[i - 1], pts[i]);
    const prev = raw[raw.length - 1];
    // Drifting diagonally is still "the same way" until it is clearly a turn.
    const dir = prev && Math.abs(turn(prev.dir, real)) < 50 ? prev.dir : (((Math.round(real / 90) * 90) % 360) + 360) % 360;
    raw.push({ dir, cells: Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y), end: pts[i] });
  }
  let legs = join(raw);
  for (;;) {
    // The last leg is usually the turn into the aisle: keep it unless it is a single step.
    // A short leg between two opposite ones goes round the end of a shelf: keep that too.
    const i = legs.findIndex((l, k) => {
      const uTurn = k > 0 && k < legs.length - 1 && Math.abs(turn(legs[k - 1].dir, legs[k + 1].dir)) === 180;
      return !uTurn && l.cells < (k === legs.length - 1 ? 1.5 : SHORT_LEG);
    });
    if (i < 0 || legs.length === 1) return legs;
    const into = legs[i === 0 ? 1 : i - 1];
    into.cells += legs[i].cells;
    if (i > 0) into.end = legs[i].end;
    legs = join(legs.filter((_, k) => k !== i));
  }
}

/** The route in words, starting from the way the customer is looking. */
export function directions(layout: StoreLayout, start: StartPoint, route: Point[], info: ProductInfo): Directions {
  const total = route.reduce((sum, p, i) => (i === 0 ? 0 : sum + Math.hypot(p.x - route[i - 1].x, p.y - route[i - 1].y)), 0);
  const aisle = `Aisle ${aisleCode(layout, info.aisle)}`;
  const steps: Step[] = [];
  let heading = start.heading;
  let said: string | null = null;

  const legs = toLegs(route);
  // The very last steps into the aisle can be too short to survive toLegs, but they decide which hand the shelf is on.
  const end = route[route.length - 1];
  const final = legs[legs.length - 1];
  if (final && route.length > 1) {
    const before = route[route.length - 2];
    const dir = (((Math.round(bearing(before, end) / 90) * 90) % 360) + 360) % 360;
    const alongShelf = info.shelf.h >= info.shelf.w === (dir === 90 || dir === 270);
    if (alongShelf && Math.abs(turn(final.dir, dir)) === 90) legs.push({ dir, cells: Math.hypot(end.x - before.x, end.y - before.y), end });
  }
  legs.forEach((leg, i) => {
    const t = turn(heading, leg.dir);
    heading = leg.dir;
    const last = i === legs.length - 1;
    const mark = last ? aisle : landmark(layout, leg.end);
    const where = mark && (last || mark !== said) ? ` to ${mark}` : "";
    said = mark;
    const metres = Math.max(1, Math.round(leg.cells * METRES_PER_CELL));
    const side = t > 0 ? "right" : "left";
    if (Math.abs(t) < 45) steps.push({ kind: "straight", text: `Go straight ahead${where}`, metres });
    else if (Math.abs(t) > 135) steps.push({ kind: "back", text: `Turn around and walk${where}`, metres });
    else steps.push({ kind: side, text: last && i > 0 ? `Turn ${side} into ${aisle}` : `Turn ${side} and walk${where}`, metres });
  });

  // Which hand the shelf is on, from the nearest point of the product's section.
  const r = sectionRect(info.shelf, info.section - 1, Math.max(1, info.shelf.products.length));
  const near = { x: Math.max(r.x, Math.min(r.x + r.w, end.x)), y: Math.max(r.y, Math.min(r.y + r.h, end.y)) };
  const t = turn(heading, bearing(end, near));
  const hand = Math.abs(t) < 35 ? "Straight in front of you" : Math.abs(t) > 145 ? "Right behind you" : t > 0 ? "On your right" : "On your left";
  const n = info.shelf.products.length;
  steps.push({ kind: "arrive", text: `${hand}: shelf ${info.shelf.label}${n > 1 ? `, section ${info.section} of ${n}` : ""}`, metres: 0 });

  const metres = Math.round(total * METRES_PER_CELL);
  return { steps, metres, minutes: Math.max(1, Math.round(metres / WALK_METRES_PER_MIN)) };
}
