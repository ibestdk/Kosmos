import assert from "node:assert/strict";
import test from "node:test";
import {
  COUNTRY_ANCHOR_OVERRIDES,
  THAILAND_COORDS,
  arcToneColor,
  pointOnQuadratic,
  quadraticControlPoint,
} from "../components/kosmos/map-arcs.ts";

test("WorldMap arc geometry lifts curved flight paths cleanly toward Thailand", () => {
  assert.deepEqual(COUNTRY_ANCHOR_OVERRIDES.TH, THAILAND_COORDS);
  const [cx, cy] = quadraticControlPoint(100, 200, 500, 200, 400);
  assert.equal(cx, 300);
  assert(cy < 200, "Quadratic control point should arch upward above the chord");

  const start = pointOnQuadratic(100, 200, cx, cy, 500, 200, 0);
  const end = pointOnQuadratic(100, 200, cx, cy, 500, 200, 1);
  assert.deepEqual(start, [100, 200]);
  assert.deepEqual(end, [500, 200]);

  const mid = pointOnQuadratic(100, 200, cx, cy, 500, 200, 0.5);
  assert.equal(mid[0], 300);
  assert(mid[1] < 200);
});

test("arcToneColor highlights active selection and distinguishes hot origins", () => {
  assert.equal(arcToneColor(0.1, true), "#38bdf8");
  assert.equal(arcToneColor(0.8, false), "#fb7185");
  assert.equal(arcToneColor(0.3, false), "#fbbf24");
  assert.equal(arcToneColor(0.1, false), "#2dd4bf");
});
