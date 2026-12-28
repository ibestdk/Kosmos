import test from "node:test";
import assert from "node:assert/strict";
import { classifyTlsExpiry, computeJitterMs, normalizeDiagnosticTarget } from "../components/kosmos/noc-diagnostics-model.ts";

test("normalizeDiagnosticTarget parses bare hosts, host:port, and URLs", () => {
  assert.deepEqual(normalizeDiagnosticTarget("cloudflare.com"), { host: "cloudflare.com" });
  assert.deepEqual(normalizeDiagnosticTarget("api.example.org:8443"), { host: "api.example.org", port: 8443 });
  assert.deepEqual(normalizeDiagnosticTarget("https://status.example.org/health"), { host: "status.example.org", port: 443 });
  assert.deepEqual(normalizeDiagnosticTarget("http://edge.example.org:8080/ping"), { host: "edge.example.org", port: 8080 });
  assert.equal(normalizeDiagnosticTarget("bad host with spaces"), null);
  assert.equal(normalizeDiagnosticTarget("host:99999"), null);
});

test("computeJitterMs computes mean absolute difference between consecutive latencies", () => {
  assert.equal(computeJitterMs([10]), null);
  assert.equal(computeJitterMs([10, 14, 12, 18]), 4);
  assert.equal(computeJitterMs([20, 20, 20]), 0);
});

test("classifyTlsExpiry highlights expired, chain warning, expiring soon, and valid certs", () => {
  assert.equal(classifyTlsExpiry(-2, true, true).tone, "critical");
  assert.equal(classifyTlsExpiry(60, false, false).tone, "high");
  assert.equal(classifyTlsExpiry(5, false, true).tone, "critical");
  assert.equal(classifyTlsExpiry(20, false, true).tone, "medium");
  assert.equal(classifyTlsExpiry(90, false, true).tone, "healthy");
});
