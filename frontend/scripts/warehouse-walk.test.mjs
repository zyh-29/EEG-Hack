import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

// The sim imports its neighbours without an extension, as Next.js does.
registerHooks({
  resolve: (spec, ctx, next) => next(/^\.\.?\//.test(spec) && !/\.\w+$/.test(spec) ? `${spec}.ts` : spec, ctx),
});
const dir = new URL("../src/components/simulator/warehouse/", import.meta.url).href;
const { FURNITURE, PRESET_LAYOUT } = await import(`${dir}catalog.ts`);
const { applyLayout, canPlaceRack, createSim, rackRect, tick } = await import(`${dir}sim.ts`);
const { SHAPES, touching } = await import(`${dir}traffic.ts`);

/** Distance from a point to a box on the floor; 0 inside it. */
const dist = (p, r) => Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));
const asPose = (r) => [{ x: r.x + r.w / 2, y: r.y + r.h / 2, heading: 0 }, { back: r.w / 2, front: r.w / 2, side: r.h / 2 }];
const furniture = FURNITURE.map(asPose);

/** Run for `seconds`, checking every step; `each(s, i)` may change things on the way. */
function watch(s, seconds, each = () => {}) {
  const out = { hits: [], nearest: Infinity, rack: Infinity, inFurniture: 0, wait: 0, shipped: 0, skipped: 0 };
  let top = s.log[0]?.id ?? 0;
  const stood = new Map();
  for (let i = 0; i < seconds * 10; i++) {
    each(s, i);
    const t0 = performance.now();
    tick(s, 0.1);
    out.slowest = Math.max(out.slowest ?? 0, performance.now() - t0);
    const racks = s.layout.racks.map(rackRect);
    s.agents.forEach((a, n) => {
      for (const b of s.agents.slice(n + 1)) {
        if (touching(a, SHAPES[a.kind], b, SHAPES[b.kind])) out.hits.push(`${a.kind} ${a.id} and ${b.kind} ${b.id} at ${s.t.toFixed(1)}`);
      }
      out.nearest = Math.min(out.nearest, ...FURNITURE.map((f) => dist(a, f)));
      out.rack = Math.min(out.rack, ...racks.map((r) => dist(a, r)));
      if (a.kind === "forklift" && furniture.some(([p, shape]) => touching(a, SHAPES.forklift, p, shape))) out.inFurniture++;
      // Standing still on the way somewhere
      const was = stood.get(a.id);
      const still = was && was.x === a.x && was.y === a.y && was.heading === a.heading && ["toSource", "toDest"].includes(a.phase);
      stood.set(a.id, { x: a.x, y: a.y, heading: a.heading, for: still ? was.for + 0.1 : 0 });
      out.wait = Math.max(out.wait, stood.get(a.id).for);
    });
    for (const l of s.log) {
      if (l.id <= top) break;
      if (/packed and shipped/.test(l.text)) out.shipped++;
      if (/can't reach/.test(l.text)) out.skipped++;
    }
    top = s.log[0]?.id ?? top;
  }
  if (process.env.SHOW) console.log(JSON.stringify({ ...out, hits: out.hits.length, first: out.hits[0], tasks: s.tasks.length }));
  return out;
}

test("nobody in the warehouse runs into tables, racks or each other, and orders still ship", () => {
  for (const seed of [20261212, 7, 99]) {
    const r = watch(createSim(PRESET_LAYOUT, seed), 7200);
    assert.deepEqual(r.hits, []);
    assert.ok(r.nearest >= 0.2, `someone came within ${r.nearest} m of furniture`);
    assert.ok(r.rack >= 0.2, `someone came within ${r.rack} m of a rack`);
    assert.equal(r.inFurniture, 0, "a forklift inside a table");
    assert.equal(r.skipped, 0);
    assert.ok(r.wait < 15, `someone stood waiting for ${r.wait} s`);
    assert.ok(r.shipped > 200, `only ${r.shipped} orders shipped`);
  }
});

test("moving racks while they work makes nobody collide or get stuck", () => {
  const s = createSim(PRESET_LAYOUT, 5);
  let x = 1;
  const rand = (n) => (x = (x * 48271) % 2147483647) % n;
  const r = watch(s, 3600, (sim, i) => {
    if (i % 300 !== 150) return;
    const layout = structuredClone(sim.layout);
    const rack = layout.racks[rand(layout.racks.length)];
    const moved = { ...rack, x: rand(38), y: rand(28), dir: rand(2) ? "h" : "v", bays: 2 + rand(6) };
    if (canPlaceRack(layout, moved, rack.id)) Object.assign(rack, moved);
    applyLayout(sim, layout);
  });
  assert.deepEqual(r.hits, []);
  // Back to the normal floor plan, everything gets going again.
  applyLayout(s, structuredClone(PRESET_LAYOUT));
  const after = watch(s, 1800);
  assert.deepEqual(after.hits, []);
  assert.ok(after.shipped > 30, `only ${after.shipped} orders shipped after`);
});
