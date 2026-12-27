import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  MAP_SOURCES,
  SPLIT_MAP_WIDGET_IDS,
  mapSourceAccess,
  splitMapWidgetAccess,
} from "../components/kosmos/map-sources.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dashboardLayoutSrc = readFileSync(resolve(here, "../components/kosmos/dashboard-layout.ts"), "utf8");
const backendDashboardSrc = readFileSync(resolve(here, "../../backend/Dashboard.cs"), "utf8");

test("defines all 6 dedicated per-source WorldMap widgets and keeps frontend/backend registries in sync", () => {
  assert.deepEqual(SPLIT_MAP_WIDGET_IDS, [
    "map-wazuh",
    "map-opnsense",
    "map-haproxy",
    "map-suricata",
    "map-sign-ins",
    "map-other",
  ]);
  for (const id of SPLIT_MAP_WIDGET_IDS) {
    assert.ok(dashboardLayoutSrc.includes(`"${id}"`), `dashboard-layout.ts must register ${id}`);
    assert.ok(backendDashboardSrc.includes(`"${id}"`), `backend/Dashboard.cs must register ${id}`);
  }
  for (const source of Object.values(MAP_SOURCES)) {
    assert.ok(source.title.length > 0);
    assert.ok(source.badge.length > 0);
    assert.ok(backendDashboardSrc.includes(`"${source.id}"`), `backend/Dashboard.cs must support source=${source.id}`);
  }
});

test("enforces role boundaries for split WorldMap widgets", () => {
  // Viewer: Wazuh and Other only
  assert.equal(splitMapWidgetAccess("map-wazuh", false, false), true);
  assert.equal(splitMapWidgetAccess("map-other", false, false), true);
  assert.equal(splitMapWidgetAccess("map-opnsense", false, false), false);
  assert.equal(splitMapWidgetAccess("map-haproxy", false, false), false);
  assert.equal(splitMapWidgetAccess("map-suricata", false, false), false);
  assert.equal(splitMapWidgetAccess("map-sign-ins", false, false), false);

  // Operator: adds OPNsense, HAProxy, Suricata; still denies Sign-ins
  assert.equal(splitMapWidgetAccess("map-opnsense", true, false), true);
  assert.equal(splitMapWidgetAccess("map-haproxy", true, false), true);
  assert.equal(splitMapWidgetAccess("map-suricata", true, false), true);
  assert.equal(splitMapWidgetAccess("map-sign-ins", true, false), false);

  // Admin: all split maps allowed
  assert.equal(splitMapWidgetAccess("map-sign-ins", true, true), true);
  assert.equal(mapSourceAccess("sign-ins", true, true), true);
});
