import test from "node:test";
import assert from "node:assert/strict";
import { computeSurgeIntensity } from "../components/kosmos/use-live-pulse.ts";

test("computeSurgeIntensity decays linearly from 1 to 0 over the surge window", () => {
  assert.equal(computeSurgeIntensity(1000, 3400, 2400), 1);
  assert.equal(computeSurgeIntensity(2200, 3400, 2400), 0.5);
  assert.equal(computeSurgeIntensity(3400, 3400, 2400), 0);
  assert.equal(computeSurgeIntensity(5000, 3400, 2400), 0);
  assert.equal(computeSurgeIntensity(1000, 0, 2400), 0);
});
