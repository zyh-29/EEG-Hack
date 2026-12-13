/**
 * Household consumables in the house simulator: how full each one is. Plain
 * TypeScript, no DOM. The family uses them up as house time passes, sped up so
 * a demo shows it: one hour of house time is one day of use.
 *
 * Kept in localStorage, so a trip to Bilt's checkout page and back doesn't
 * refill everything; a paid order refills what was bought.
 */

export interface Consumable {
  id: string;
  name: string;
  unit: string;
  /** Placeholder price, same as the backend's catalog (app/services/restock.py). */
  price_cents: number;
  /** Days one pack lasts this family. */
  days: number;
  /** How full it is when the demo starts, staggered so some are low early. */
  start: number;
}

export const CONSUMABLES: Consumable[] = [
  { id: "milk", name: "Milk", unit: "1 gallon", price_cents: 429, days: 5, start: 0.32 },
  { id: "eggs", name: "Eggs", unit: "dozen", price_cents: 399, days: 7, start: 0.7 },
  { id: "coffee", name: "Coffee", unit: "12 oz bag", price_cents: 999, days: 10, start: 0.28 },
  { id: "toilet_paper", name: "Toilet paper", unit: "12 rolls", price_cents: 1199, days: 14, start: 0.55 },
  { id: "paper_towels", name: "Paper towels", unit: "6 rolls", price_cents: 1099, days: 14, start: 0.2 },
  { id: "dish_soap", name: "Dish soap", unit: "20 oz", price_cents: 349, days: 21, start: 0.8 },
  { id: "trash_bags", name: "Trash bags", unit: "40 count", price_cents: 1299, days: 30, start: 0.6 },
  { id: "detergent", name: "Laundry detergent", unit: "92 oz", price_cents: 1399, days: 30, start: 0.45 },
];

/** Seconds of house time per day of use. */
const SECONDS_PER_DAY = 3600;
export const LOW_LEVEL = 0.25;
const KEY = "recall.sim.consumables";

type Saved = Record<string, number>;

export class Pantry {
  private base: Record<string, { level: number; at: number }> = {};

  constructor(t: number, saved: Saved | null) {
    for (const c of CONSUMABLES) this.base[c.id] = { level: saved?.[c.id] ?? c.start, at: t };
  }

  static load(t: number): Pantry {
    let saved: Saved | null = null;
    try {
      saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    } catch {
      saved = null;
    }
    return new Pantry(t, saved);
  }

  level(id: string, t: number): number {
    const c = CONSUMABLES.find((x) => x.id === id);
    const b = this.base[id];
    if (!c || !b) return 0;
    return Math.max(0, b.level - Math.max(0, t - b.at) / (c.days * SECONDS_PER_DAY));
  }

  levels(t: number): Record<string, number> {
    return Object.fromEntries(CONSUMABLES.map((c) => [c.id, this.level(c.id, t)]));
  }

  refill(ids: string[], t: number) {
    for (const id of ids) if (this.base[id]) this.base[id] = { level: 1, at: t };
    this.save(t);
  }

  /** Back to the demo's starting levels. */
  reset(t: number) {
    for (const c of CONSUMABLES) this.base[c.id] = { level: c.start, at: t };
    this.save(t);
  }

  save(t: number) {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.levels(t)));
    } catch {
      // private mode: levels just don't survive a reload
    }
  }
}

export function statusFor(level: number): "ok" | "low" | "out" {
  if (level <= 0) return "out";
  return level <= LOW_LEVEL ? "low" : "ok";
}
