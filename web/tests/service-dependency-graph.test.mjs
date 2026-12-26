import assert from "node:assert/strict";
import test from "node:test";
import {
  assetNodeId,
  backendNodeId,
  buildServiceDependencyGraph,
  filterServiceRecords,
  getNeighborhood,
  serviceNodeId,
} from "../components/kosmos/service-dependency-graph.ts";

function makeService(overrides = {}) {
  return {
    id: "svc-1",
    name: "Checkout API",
    site: "HQ",
    owner: "alice",
    target: 99.9,
    status: "Healthy",
    availability: 99.95,
    observed: 43200,
    expected: 43200,
    burnHour: 0,
    burnSixHours: 0,
    atRisk: false,
    targetMissed: false,
    ...overrides,
  };
}

test("handles empty graph cleanly", () => {
  const graph = buildServiceDependencyGraph([]);
  assert.equal(graph.nodes.length, 0);
  assert.equal(graph.edges.length, 0);
  assert.equal(graph.components.length, 0);
  assert.equal(graph.summary.services, 0);
  assert.equal(graph.summary.cycleEdges, 0);
});

test("lays out upstream HAProxy backends, services, and shared assets with accurate blast radius", () => {
  const graph = buildServiceDependencyGraph([
    {
      service: makeService({ id: "svc-shop", name: "Shop", status: "Problem", atRisk: true }),
      backends: [{ firewall: "fw-hq", backend: "shop-be" }],
      dependencies: [
        { id: "asset-web", name: "web-01", status: "Healthy" },
        { id: "asset-db", name: "db-primary", status: "Problem" },
      ],
    },
    {
      service: makeService({ id: "svc-auth", name: "Auth", status: "Healthy" }),
      backends: [{ firewall: "fw-hq", backend: "auth-be" }],
      dependencies: [{ id: "asset-db", name: "db-primary", status: "Problem" }],
    },
  ]);

  assert.equal(graph.summary.services, 2);
  assert.equal(graph.summary.assets, 2);
  assert.equal(graph.summary.backends, 2);
  assert.equal(graph.summary.sharedAssets, 1);
  assert.equal(graph.summary.components, 1);
  assert.equal(graph.summary.cycleEdges, 0);
  assert.equal(graph.tierColumns.length, 3);

  const dbNode = graph.nodes.find(n => n.id === assetNodeId("asset-db"));
  assert.ok(dbNode);
  assert.equal(dbNode.dependentServiceCount, 2);

  const backendNode = graph.nodes.find(n => n.id === backendNodeId("fw-hq", "shop-be"));
  const shopNode = graph.nodes.find(n => n.id === serviceNodeId("svc-shop"));
  assert.ok(backendNode && shopNode);
  assert.ok(backendNode.x < shopNode.x);
  assert.ok(shopNode.x < dbNode.x);

  const hood = getNeighborhood(graph, dbNode.id);
  assert.ok(hood.upstream.has(serviceNodeId("svc-shop")));
  assert.ok(hood.upstream.has(serviceNodeId("svc-auth")));
  assert.ok(hood.upstream.has(backendNode.id));
  assert.equal(hood.downstream.size, 0);
});

test("separates disconnected subgraphs and isolated nodes without overlap", () => {
  const graph = buildServiceDependencyGraph([
    {
      service: makeService({ id: "svc-a", name: "Healthy Service", status: "Healthy" }),
      dependencies: [{ id: "asset-a", name: "node-a", status: "Healthy" }],
    },
    {
      service: makeService({ id: "svc-b", name: "Degraded Service", status: "Problem" }),
      dependencies: [{ id: "asset-b", name: "node-b", status: "Problem" }],
    },
    {
      service: makeService({ id: "svc-c", name: "Isolated Service", status: "Unknown" }),
      dependencies: [],
    },
  ]);

  assert.equal(graph.summary.components, 3);
  assert.equal(graph.summary.isolatedNodes, 1);
  // Problem component should be sorted first (top band) for immediate operator visibility.
  assert.equal(graph.components[0].hasProblem, true);
  assert.ok(graph.components[0].bottom < graph.components[1].top);
  assert.ok(graph.components[1].bottom < graph.components[2].top);
});

test("detects cyclic service dependencies (2-cycle, 3-cycle, self-loop) and produces finite layout", () => {
  const graph = buildServiceDependencyGraph([
    {
      service: makeService({ id: "a", name: "Service A" }),
      dependencies: [{ id: "asset-1", name: "host-1", status: "Healthy" }],
      serviceDependencies: ["b"],
    },
    {
      service: makeService({ id: "b", name: "Service B" }),
      dependencies: [],
      serviceDependencies: ["c"],
    },
    {
      service: makeService({ id: "c", name: "Service C" }),
      dependencies: [],
      serviceDependencies: ["a"],
    },
    {
      service: makeService({ id: "self", name: "Self Loop" }),
      dependencies: [],
      serviceDependencies: ["self"],
    },
  ]);

  assert.ok(graph.summary.cycleEdges >= 2);
  assert.equal(graph.nodes.find(n => n.id === serviceNodeId("a"))?.inCycle, true);
  assert.equal(graph.nodes.find(n => n.id === serviceNodeId("b"))?.inCycle, true);
  assert.equal(graph.nodes.find(n => n.id === serviceNodeId("c"))?.inCycle, true);
  assert.equal(graph.nodes.find(n => n.id === serviceNodeId("self"))?.inCycle, true);

  for (const node of graph.nodes) {
    assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
  }
  for (const edge of graph.edges) {
    assert.ok(edge.path.startsWith("M ") && !edge.path.includes("NaN"));
  }

  // Neighborhood traversal must remain cycle-safe and terminate cleanly.
  const hood = getNeighborhood(graph, serviceNodeId("a"));
  assert.ok(hood.nodes.has(serviceNodeId("b")));
  assert.ok(hood.nodes.has(serviceNodeId("c")));
  assert.ok(hood.nodes.has(assetNodeId("asset-1")));
});

test("filters records by site, health state, and search text", () => {
  const records = [
    {
      service: makeService({ id: "s1", name: "Billing", site: "HQ", status: "Healthy" }),
      dependencies: [{ id: "a1", name: "billing-db", status: "Healthy" }],
    },
    {
      service: makeService({ id: "s2", name: "Payments", site: "DR", status: "Problem", targetMissed: true }),
      dependencies: [{ id: "a2", name: "pay-node", status: "Problem" }],
    },
    {
      service: makeService({ id: "s3", name: "Portal", site: "HQ", status: "Stale" }),
      dependencies: [{ id: "a3", name: "portal-web", status: "Stale" }],
    },
  ];

  assert.equal(filterServiceRecords(records, { site: "HQ" }).length, 2);
  assert.equal(filterServiceRecords(records, { health: "problem" }).length, 1);
  assert.equal(filterServiceRecords(records, { health: "degraded" }).length, 2);
  assert.equal(filterServiceRecords(records, { search: "billing-db" }).length, 1);
});
