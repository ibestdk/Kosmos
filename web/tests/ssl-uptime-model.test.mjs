import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateUptimeChecks,
  classifyTlsCertificate,
  filterAggregatedChecks,
  summarizeAggregatedChecks,
} from "../components/kosmos/ssl-uptime-model.ts";

const NOW = Date.parse("2026-12-26T16:00:00Z");

test("classifies TLS certificate expiry windows accurately without synthetic dates", () => {
  assert.equal(classifyTlsCertificate(null, NOW).status, "none");
  assert.equal(classifyTlsCertificate("2026-12-25T00:00:00Z", NOW).status, "expired");
  assert.equal(classifyTlsCertificate("2027-01-05T00:00:00Z", NOW).status, "critical");
  assert.equal(classifyTlsCertificate("2027-01-20T00:00:00Z", NOW).status, "warning");
  assert.equal(classifyTlsCertificate("2027-06-01T00:00:00Z", NOW).status, "valid");
});

test("aggregates, sorts by urgency, filters, and summarizes checks across services", () => {
  const rows = aggregateUptimeChecks(
    [
      {
        service: { id: "s1", name: "Web Portal", site: "HQ" },
        checks: [
          {
            id: "c-valid",
            name: "Homepage",
            url: "https://web.example/",
            enabled: true,
            state: "Up",
            overall: "Up",
            latest: { outcome: "Passed", statusCode: 200, durationMs: 42, certificateUntil: "2027-06-01T00:00:00Z" },
          },
          {
            id: "c-expiring",
            name: "Checkout TLS",
            url: "https://pay.example/",
            enabled: true,
            state: "Up",
            overall: "Up",
            latest: { outcome: "Passed", statusCode: 200, durationMs: 65, certificateUntil: "2027-01-04T00:00:00Z" },
          },
        ],
      },
      {
        service: { id: "s2", name: "DR API", site: "DR" },
        checks: [
          {
            id: "c-down",
            name: "Health endpoint",
            url: "https://dr.example/health",
            enabled: true,
            state: "Down",
            overall: "One site down",
            latest: { outcome: "Failed", statusCode: 503, durationMs: 210 },
          },
          {
            id: "c-paused",
            name: "Staging check",
            url: "http://stage.example/",
            enabled: false,
            state: "Pending",
          },
        ],
      },
    ],
    NOW,
  );

  // Urgent checks sort first: Down -> Expiring TLS -> Healthy -> Paused
  assert.deepEqual(
    rows.map(r => r.check.id),
    ["c-down", "c-expiring", "c-valid", "c-paused"],
  );

  assert.deepEqual(summarizeAggregatedChecks(rows), {
    total: 4,
    up: 2,
    down: 1,
    paused: 1,
    expiredTls: 0,
    expiringSoonTls: 1,
  });

  assert.equal(filterAggregatedChecks(rows, { site: "HQ" }).length, 2);
  assert.equal(filterAggregatedChecks(rows, { filter: "down" }).length, 1);
  assert.equal(filterAggregatedChecks(rows, { filter: "expiring" }).length, 1);
  assert.equal(filterAggregatedChecks(rows, { filter: "paused" }).length, 1);
  assert.equal(filterAggregatedChecks(rows, { search: "pay.example" }).length, 1);
});
