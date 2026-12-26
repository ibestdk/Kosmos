import assert from "node:assert/strict";
import test from "node:test";
import {
  correlateTrafficTraces,
  filterCorrelatedTraces,
  summarizeCorrelatedTraces,
} from "../components/kosmos/traffic-trace-match.ts";

const sampleData = {
  traces: [
    {
      integrationId: "int-hq",
      id: "tr-1",
      requestId: "req-1",
      occurredAt: "2026-12-26T15:00:00Z",
      clientIp: "198.51.100.10",
      host: "shop.example",
      router: "shop-r",
      service: "shop-s",
      backendAddress: "10.0.0.10:8080",
      status: 200,
      durationMs: 24.5,
    },
    {
      integrationId: "int-hq",
      id: "tr-2",
      requestId: "req-amb",
      occurredAt: "2026-12-26T15:10:00Z",
      clientIp: "198.51.100.11",
      host: "api.example",
      router: "api-r",
      service: "api-s",
      backendAddress: "10.0.0.99:9000",
      status: 502,
      durationMs: 312.0,
    },
  ],
  proxies: [
    {
      requestId: "req-1",
      occurredAt: "2026-12-26T15:00:30Z",
      receivedAt: "2026-12-26T15:00:31Z",
      firewall: "fw-hq",
      sourceIp: "198.51.100.10",
      frontend: "https-in",
      backend: "shop-be",
      backendServer: "app1",
      httpStatus: 200,
    },
    // Outside 120s window — must not trigger ambiguity for req-1
    {
      requestId: "req-1",
      occurredAt: "2026-12-26T15:05:00Z",
      receivedAt: "2026-12-26T15:05:01Z",
      firewall: "fw-hq",
      sourceIp: "198.51.100.10",
    },
    // Two events inside 120s window — must be marked ambiguous for req-amb
    {
      requestId: "req-amb",
      occurredAt: "2026-12-26T15:10:05Z",
      receivedAt: "2026-12-26T15:10:05Z",
      firewall: "fw-hq",
      sourceIp: "198.51.100.11",
    },
    {
      requestId: "req-amb",
      occurredAt: "2026-12-26T15:10:10Z",
      receivedAt: "2026-12-26T15:10:10Z",
      firewall: "fw-hq",
      sourceIp: "198.51.100.11",
    },
  ],
  bindings: [{ id: "b-1", integrationId: "int-hq", assetId: "asset-1", backendAddress: "10.0.0.10:8080" }],
  assets: [{ id: "asset-1", name: "shop-app-01", site: "HQ" }],
  applications: [{ assetId: "asset-1", requestId: "req-1", occurredAt: "2026-12-26T15:00:01Z", status: 200 }],
};

test("correlates proxy, binding, asset, and application events within the 120s window", () => {
  const correlated = correlateTrafficTraces(sampleData);
  assert.equal(correlated.length, 2);

  const [first, second] = correlated;
  assert.equal(first.proxyState, "matched");
  assert.equal(first.proxy?.backend, "shop-be");
  assert.equal(first.asset?.name, "shop-app-01");
  assert.equal(first.applicationState, "matched");
  assert.equal(first.hasError, false);

  assert.equal(second.proxyState, "ambiguous");
  assert.equal(second.proxyMatchCount, 2);
  assert.equal(second.binding, undefined);
  assert.equal(second.applicationState, "unbound");
  assert.equal(second.isServerError, true);
});

test("filters correlated traces and computes accurate summary counts", () => {
  const correlated = correlateTrafficTraces(sampleData);
  const summary = summarizeCorrelatedTraces(correlated);
  assert.deepEqual(summary, {
    total: 2,
    proxyMatched: 1,
    assetBound: 1,
    appMatched: 1,
    errors: 1,
    serverErrors: 1,
  });

  assert.equal(filterCorrelatedTraces(correlated, "matched-proxy").length, 1);
  assert.equal(filterCorrelatedTraces(correlated, "bound-asset").length, 1);
  assert.equal(filterCorrelatedTraces(correlated, "errors").length, 1);
  assert.equal(filterCorrelatedTraces(correlated, "all").length, 2);
});
