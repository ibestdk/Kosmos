import assert from "node:assert/strict";
import test from "node:test";
import { canOpenNoc, nocPages } from "../components/kosmos/noc-routes.ts";

test("Wave 1 dedicated presets and role accessibility on NOC routes", () => {
  const byTitle = new Map(nocPages.map(p => [p.title, p]));

  assert.equal(byTitle.get("Network Overview")?.destination?.view, "noc-network");
  assert.equal(byTitle.get("Network Overview")?.destination?.query?.section, "overview");

  const aiOverview = byTitle.get("AI Overview");
  assert.equal(aiOverview?.destination?.view, "noc-ai");
  assert.equal(aiOverview?.destination?.query?.section, "overview");
  assert.equal(canOpenNoc(aiOverview, "Viewer"), true);
  assert.equal(canOpenNoc(aiOverview, "Operator"), true);
  assert.equal(canOpenNoc(aiOverview, "Admin"), true);

  const opRecords = byTitle.get("Operation Records");
  assert.equal(opRecords?.destination?.view, "noc-ops");
  assert.equal(opRecords?.destination?.query?.section, "records");
  assert.equal(canOpenNoc(opRecords, "Viewer"), false);
  assert.equal(canOpenNoc(opRecords, "Operator"), true);
  assert.equal(canOpenNoc(opRecords, "Admin"), true);

  assert.equal(byTitle.get("SLA / SLO")?.destination?.view, "noc-reports");
  assert.equal(byTitle.get("SLA / SLO")?.destination?.query?.section, "slo");

  assert.equal(byTitle.get("Incident Timeline")?.destination?.query?.mode, "timeline");
  assert.equal(byTitle.get("Root Cause Analysis")?.destination?.query?.mode, "rca");
});
