import test from "node:test";
import assert from "node:assert/strict";
import { buildSwitchFaceplates, classifyPortState, formatSpeedLabel } from "../components/kosmos/noc-switch-matrix-model.ts";

test("classifies switch port LEDs across up, high-utilization, down/error, and empty", () => {
  assert.equal(classifyPortState("Online", 22, 0), "up");
  assert.equal(classifyPortState("Online", 84.5, 0), "hot");
  assert.equal(classifyPortState("Online", 10, 12), "down");
  assert.equal(classifyPortState("Down", 0, 0), "down");
  assert.equal(classifyPortState("Unknown", 0, 0), "empty");
  assert.equal(formatSpeedLabel(10_000), "10G");
  assert.equal(formatSpeedLabel(1_000), "1G");
});

test("builds 24/48-port RJ45 and SFP+ switch faceplates grouped by device", () => {
  const plates = buildSwitchFaceplates([
    { id: "1", title: "core-sw-01 gi1/0/1", site: "HQ", status: "Online", metadata: { device: "core-sw-01", ifName: "Gi1/0/1", speedMbps: 1000, inMbps: 240, outMbps: 110, errors: 0, vlan: "100" } },
    { id: "2", title: "core-sw-01 gi1/0/28", site: "HQ", status: "Online", metadata: { device: "core-sw-01", ifName: "Gi1/0/28", speedMbps: 1000, inMbps: 910, outMbps: 500, errors: 0, vlan: "200" } },
    { id: "3", title: "core-sw-01 sfp1", site: "HQ", status: "Online", metadata: { device: "core-sw-01", ifName: "Te1/1/1", speedMbps: 10000, inMbps: 3400, outMbps: 2100, errors: 0, vlan: "trunk" } },
  ]);

  assert.equal(plates.length, 1);
  assert.equal(plates[0].rj45Count, 48);
  assert.equal(plates[0].rj45Ports[0].state, "up");
  assert.equal(plates[0].rj45Ports[27].state, "hot");
  assert.equal(plates[0].sfpPorts[0].speedLabel, "10G");
  assert.equal(plates[0].summary.up, 2);
  assert.equal(plates[0].summary.hot, 1);
});
