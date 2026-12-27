import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MAP_VIEWPORT,
  MAX_MAP_ZOOM,
  MIN_MAP_ZOOM,
  clampMapScale,
  clampMapViewport,
  panMapBy,
  screenToMapPoint,
  zoomMapAtPoint,
} from "../components/kosmos/map-viewport.ts";

test("clamps map zoom scale within bounds and resets translation at 1x", () => {
  assert.equal(clampMapScale(0.2), MIN_MAP_ZOOM);
  assert.equal(clampMapScale(99), MAX_MAP_ZOOM);
  assert.equal(clampMapScale(Number.NaN), MIN_MAP_ZOOM);

  assert.deepEqual(clampMapViewport({ scale: 1, tx: -120, ty: 80 }, 800, 400), DEFAULT_MAP_VIEWPORT);
});

test("keeps the focal point stationary when zooming in around cursor", () => {
  const width = 800;
  const height = 400;
  const focalX = 520;
  const focalY = 180;
  const before = screenToMapPoint(focalX, focalY, DEFAULT_MAP_VIEWPORT);
  const zoomed = zoomMapAtPoint(DEFAULT_MAP_VIEWPORT, 2.5, focalX, focalY, width, height);
  const after = screenToMapPoint(focalX, focalY, zoomed);

  assert.equal(zoomed.scale, 2.5);
  assert.ok(Math.abs(before[0] - after[0]) < 1e-6);
  assert.ok(Math.abs(before[1] - after[1]) < 1e-6);
});

test("pans cleanly within clamped viewport bounds and ignores panning at 1x", () => {
  assert.deepEqual(panMapBy(DEFAULT_MAP_VIEWPORT, 50, -30, 800, 400), DEFAULT_MAP_VIEWPORT);

  const zoomed = zoomMapAtPoint(DEFAULT_MAP_VIEWPORT, 2, 400, 200, 800, 400);
  const panned = panMapBy(zoomed, 120, -60, 800, 400);
  assert.equal(panned.scale, 2);
  assert.ok(panned.tx > zoomed.tx);
  assert.ok(panned.ty < zoomed.ty);

  // Far out-of-bounds pan should clamp cleanly rather than flying off-screen.
  const clamped = panMapBy(zoomed, 5000, -5000, 800, 400);
  assert.equal(clamped.tx, 20);
  assert.equal(clamped.ty, -420);
});
