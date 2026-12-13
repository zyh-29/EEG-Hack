import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

// The sim imports its neighbours without an extension, as Next.js does.
registerHooks({
  resolve: (spec, ctx, next) => next(/^\.\.?\//.test(spec) && !/\.\w+$/.test(spec) ? `${spec}.ts` : spec, ctx),
});
const dir = new URL("../src/components/simulator/warehouse/", import.meta.url).href;
const { FURNITURE, PRESET_LAYOUT } = await import(`${dir}catalog.ts`);
const { createSim, tick, rackRect } = await import(`${dir}sim.ts`);

/** Distance from a point to a box on the floor; 0 inside it. */
const dist = (p, r) => Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));

/** Two sim hours per seed: nearest anyone came to furniture and racks, fork tips inside tables, orders done. */
function watch(seed) {
  const s = createSim(PRESET_LAYOUT, seed);
  const racks = PRESET_LAYOUT.racks.map(rackRect);
  const out = { inside: 0, nearest: Infinity, rack: Infinity, forks: 0, skipped: 0, waited: 0, shipped: 0 };
  let top = s.log[0]?.id ?? 0;
  for (let i = 0; i < 72000; i++) {
    tick(s, 0.1);
    for (const a of s.agents) {
      const d = Math.min(...FURNITURE.map((f) => dist(a, f)));
      if (d === 0) out.inside++;
      out.nearest = Math.min(out.nearest, d);
      out.rack = Math.min(out.rack, ...racks.map((r) => dist(a, r)));
      out.waited = Math.max(out.waited, a.waited);
      if (a.kind === "forklift" && a.phase === "unload") {
        const tip = { x: a.x + 2 * Math.cos(a.heading), y: a.y + 2 * Math.sin(a.heading) };
        if (FURNITURE.some((f) => dist(tip, f) === 0)) out.forks++;
      }
    }
    for (const l of s.log) {
      if (l.id <= top) break;
      if (/packed and shipped/.test(l.text)) out.shipped++;
      if (/can't reach/.test(l.text)) out.skipped++;
    }
    top = s.log[0]?.id ?? top;
  }
  return out;
}

test("nobody in the warehouse walks or drives through tables, and orders still ship", () => {
  for (const seed of [20261212, 7, 99]) {
    const r = watch(seed);
    if (process.env.SHOW) console.log(seed, JSON.stringify(r));
    assert.ok(r.nearest >= 0.2, `someone came within ${r.nearest} m of furniture`);
    assert.ok(r.rack >= 0.2, `someone came within ${r.rack} m of a rack`);
    assert.equal(r.forks, 0, "forks inside a table");
    assert.equal(r.skipped, 0);
    assert.ok(r.shipped > 200, `only ${r.shipped} orders shipped`);
  }
});
