import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildAgentDeploySnippet,
  buildSparklinePath,
  computeParityPct,
  formatBytes,
  formatUptime,
  resourceTone,
} from "../components/kosmos/v0250-models.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dashboardLayoutSrc = readFileSync(resolve(here, "../components/kosmos/dashboard-layout.ts"), "utf8");
const backendDashboardSrc = readFileSync(resolve(here, "../../backend/Dashboard.cs"), "utf8");

test("registers kosmos-host-health and iso27001-readiness widgets in both frontend and backend", () => {
  for (const id of ["kosmos-host-health", "iso27001-readiness"]) {
    assert.ok(dashboardLayoutSrc.includes(`"${id}"`), `dashboard-layout.ts must register ${id}`);
    assert.ok(backendDashboardSrc.includes(`"${id}"`), `backend/Dashboard.cs must register ${id}`);
  }
});

test("formats bytes, uptime, resource tones, parity percentage, and sparkline SVG paths accurately", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.50 KB");
  assert.equal(formatBytes(150 * 1024 * 1024), "150 MB");
  assert.equal(formatUptime(90061), "1d 1h");
  assert.equal(formatUptime(3660), "1h 1m");
  assert.equal(resourceTone(42), "ok");
  assert.equal(resourceTone(80), "warn");
  assert.equal(resourceTone(93), "crit");
  assert.equal(computeParityPct(58, 505), 11.5);
  assert.equal(computeParityPct(0, 0), 100);

  const spark = buildSparklinePath([10, 45, 70, 30], 120, 26, 100);
  assert.ok(spark.startsWith("M 0.0 ") && spark.includes("L 120.0 "));
});

test("generates copyable dynamic deployment snippets for traefik, npm, k3s, and netbird-router agents", () => {
  const tr = buildAgentDeploySnippet("traefik", "abc123", "https://kosmos.builk.id/", "traefik-edge-2");
  assert.ok(tr && tr.includes("KOSMOS_INGRESS_PROVIDER=traefik") && tr.includes("KOSMOS_NODE_NAME=traefik-edge-2") && tr.includes("KOSMOS_CLUSTER_GROUP=traefik-edge"));

  const npm = buildAgentDeploySnippet("npm", "abc123", "https://kosmos.builk.id", "npm-prod");
  assert.ok(npm && npm.includes("KOSMOS_INGRESS_PROVIDER=npm") && npm.includes("KOSMOS_NODE_NAME=npm-prod") && npm.includes("NPM_LETSENCRYPT_HOST_DIR="));

  const k3s = buildAgentDeploySnippet("k3s", "abc123", "https://kosmos.builk.id", "k3s-softsquare");
  assert.ok(k3s && k3s.includes("kubectl apply -f k8s/kosmos-k3s-agent.yaml") && k3s.includes("KOSMOS_NODE_NAME=\"k3s-softsquare\""));

  const nb = buildAgentDeploySnippet("netbird-router", "abc123", "https://kosmos.builk.id", "netbird-router-ready-02");
  assert.ok(nb && nb.includes("NETBIRD_NETWORK_MODE=host") && nb.includes("KOSMOS_NODE_NAME=netbird-router-ready-02"));

  assert.equal(buildAgentDeploySnippet("zabbix", "abc123", "https://kosmos.builk.id"), null);
});
