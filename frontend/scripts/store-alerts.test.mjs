import { registerHooks } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";

// The sim imports its neighbours without an extension, as Next.js does.
registerHooks({
  resolve: (spec, ctx, next) => next(/^\.\.?\//.test(spec) && !/\.\w+$/.test(spec) ? `${spec}.ts` : spec, ctx),
});
const dir = new URL("../src/components/simulator/store/", import.meta.url).href;
const { StoreSim } = await import(`${dir}engine.ts`);
const { defaultLayout } = await import(`${dir}layout.ts`);

/** Send one person in who bags an item; returns their events and when they left. */
function incident(seed, pays, shoppers = 14) {
  const sim = new StoreSim(defaultLayout(), { seed, shoppers, randomIncidents: false });
  sim.tick(5);
  const id = sim.spawnConcealer(true, pays);
  const events = [];
  let left = null;
  for (let i = 0; i < 6000 && left === null; i++) {
    sim.tick(0.1);
    for (const e of sim.drainEvents()) if (e.type !== "restock") events.push({ type: e.type, at: sim.time, alert: e.alert ?? e });
    if (!sim.shoppers.some((s) => s.id === id)) left = sim.time;
  }
  assert.ok(left !== null, "they left the store");
  return { sim, id, events, left };
}
const seeds = Array.from({ length: 60 }, (_, i) => i + 1);

test("leaving unpaid: a warning at the bag, then a severe alert before the door", () => {
  const lead = [];
  for (const seed of seeds) {
    const { id, events, left } = incident(seed, false);
    assert.deepEqual(events.map((e) => e.type), ["concealment", "severe"], `seed ${seed}`);
    assert.ok(events.every((e) => e.alert.shopperId === id));
    assert.equal(events[0].alert, events[1].alert);
    assert.equal(events[1].alert.level, "severe");
    lead.push(left - events[1].at);
  }
  console.log(`severe alert ${Math.min(...lead).toFixed(1)} to ${Math.max(...lead).toFixed(1)} s before they are out`);
  assert.ok(Math.min(...lead) > 2);
});

test("paying clears the warning and never gets severe", () => {
  for (const seed of seeds) {
    const { sim, events } = incident(seed, true);
    assert.deepEqual(events.map((e) => e.type), ["concealment", "paid"], `seed ${seed}`);
    const { alert } = events[1];
    assert.equal(alert.level, "warning");
    assert.equal(alert.trail.at(-1).kind, "paid");
    assert.equal(sim.trackedId, null);
  }
});

test("hours of random incidents: nobody else is flagged, and both endings happen", () => {
  const count = { concealment: 0, severe: 0, paid: 0 };
  const sim = new StoreSim(defaultLayout(), { seed: 7, shoppers: 25 });
  const ids = new Set();
  for (let i = 0; i < 4 * 3600 * 2; i++) {
    sim.tick(0.5);
    for (const e of sim.drainEvents()) {
      if (e.type === "restock") continue;
      count[e.type]++;
      if (e.type === "concealment") {
        assert.ok(!ids.has(e.id));
        ids.add(e.id);
      } else assert.ok(ids.has(e.alert.id));
    }
  }
  console.log(count);
  assert.ok(count.severe > 5 && count.paid > 5);
  assert.ok(count.severe + count.paid <= count.concealment);
});
