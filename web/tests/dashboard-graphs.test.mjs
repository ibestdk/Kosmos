import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GRAPH_WIDGET_IDS,
  buildDonutSlices,
  buildGaugeArcPath,
  buildRadarGeometry,
  buildTreemapRects,
  computeBarPct,
  graphWidgetAccess,
  wellKnownPortService,
} from "../components/kosmos/dashboard-graphs-model.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dashboardLayoutSrc = readFileSync(resolve(here, "../components/kosmos/dashboard-layout.ts"), "utf8");
const backendGraphsSrc = readFileSync(resolve(here, "../../backend/DashboardGraphs.cs"), "utf8");
const backendDashboardSrc = readFileSync(resolve(here, "../../backend/Dashboard.cs"), "utf8");

test("registers all 10 Graph & Diagram widget IDs consistently across frontend and backend", () => {
  assert.equal(GRAPH_WIDGET_IDS.length, 10);
  assert.ok(backendDashboardSrc.includes("DashboardGraphs.WidgetIds"));
  for (const id of GRAPH_WIDGET_IDS) {
    assert.ok(dashboardLayoutSrc.includes(`"${id}"`), `dashboard-layout.ts must include ${id}`);
    assert.ok(backendGraphsSrc.includes(`"${id}"`), `DashboardGraphs.cs must include ${id}`);
  }
});

test("enforces Operate role boundary on Firewall & Traffic Area Graph widget", () => {
  assert.equal(graphWidgetAccess("graph-area-traffic", false), false);
  assert.equal(graphWidgetAccess("graph-area-traffic", true), true);
  assert.equal(graphWidgetAccess("graph-neural-topology", false), true);
  assert.equal(graphWidgetAccess("graph-pie-severity", false), true);
});

test("maps well-known ports and bar percentages cleanly for OPNsense insight cards", () => {
  assert.equal(wellKnownPortService(443), "HTTPS");
  assert.equal(wellKnownPortService(53), "DNS");
  assert.equal(wellKnownPortService(5355), "LLMNR");
  assert.equal(wellKnownPortService(5353), "mDNS");
  assert.equal(wellKnownPortService(21027), "Syncthing");
  assert.equal(wellKnownPortService(61999), null);
  assert.equal(computeBarPct(0, 100), 0);
  assert.equal(computeBarPct(100, 100), 100);
  assert.ok(computeBarPct(1, 1000) >= 4);
});

test("computes valid SVG geometry for donut pie, radar spider, treemap, and radial gauge", () => {
  const slices = buildDonutSlices(
    [
      { label: "Critical", value: 10, color: "#f43f5e" },
      { label: "High", value: 30, color: "#f97316" },
      { label: "Low", value: 60, color: "#38bdf8" },
    ],
    90,
    90,
    70,
    40,
  );
  assert.equal(slices.length, 3);
  assert.equal(slices[0].pct, 10);
  assert.ok(slices[0].path.startsWith("M ") && slices[0].path.endsWith(" Z"));

  const radar = buildRadarGeometry(
    [
      { label: "A", score: 100 },
      { label: "B", score: 80 },
      { label: "C", score: 60 },
      { label: "D", score: 90 },
      { label: "E", score: 75 },
      { label: "F", score: 95 },
    ],
    150,
    120,
    75,
  );
  assert.equal(radar.points.length, 6);
  assert.equal(radar.rings.length, 4);
  assert.ok(radar.polygonPoints.split(" ").length === 6);

  const rects = buildTreemapRects(
    [
      { id: "1", label: "Core", category: "zabbix", value: 60 },
      { id: "2", label: "Edge", category: "wazuh", value: 40 },
    ],
    500,
    200,
  );
  assert.equal(rects.length, 2);
  assert.equal(Math.round(rects[0].w + rects[1].w), 500);

  const arc = buildGaugeArcPath(90, 88, 66, 85);
  assert.ok(arc.startsWith("M ") && arc.includes("A 66 66"));
});
