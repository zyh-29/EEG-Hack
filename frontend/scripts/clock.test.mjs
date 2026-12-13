import { test } from "node:test";
import assert from "node:assert/strict";
import { estimate, clockFields } from "../src/lib/space/clock-estimate.ts";

test("fast samples reject delay outliers, account for drift and expire on wall jumps", () => {
  const probes = [[10, 222], [11, 221], [9, 223], [800, 398], [450, 300]].map(([rtt, offset]) => ({rtt, offset, wall: 1000, at: 0}));
  assert.equal(estimate(probes.slice(0, 2)), null);
  const sample = estimate(probes);
  assert.equal(sample.offset, 222);
  assert.equal(sample.rtt, 9);
  assert.equal(Number(clockFields(sample, 20000, 21000).clock_uncertainty_ms), sample.uncertainty+2);
  assert.deepEqual(clockFields(sample, 20000, 22000), {});
  assert.deepEqual(clockFields(sample, 46000, 47000), {});
});
