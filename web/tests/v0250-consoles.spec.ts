import { expect, test, type Page } from "@playwright/test";

const BASE_URL = (process.env.KOSMOS_URL || "http://127.0.0.1:8080").replace(/\/$/, "");

async function setupV0250Mocks(page: Page) {
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (path.endsWith("/auth/me")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ username: "admin", role: "Admin", version: "0.25.1", mfaEnabled: true, providers: [] }),
      });
    }
    if (path.endsWith("/integrations")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([
          {
            id: "int-1", name: "Traefik Edge 1", source: "traefik", instance: "traefik-edge-1", site: "ReadyIDC",
            environment: "Production", keyActive: true, demo: false, failures: 0,
            lastReceived: "2026-12-29T08:59:50Z", lastProcessed: "2026-12-29T08:59:50Z",
            serverVersion: "0.25.1", agentVersion: "0.25.0", updateAvailable: true,
            agentNodes: [{ nodeName: "traefik-1", provider: "traefik", agentVersion: "0.25.0", status: "Online", lastHeartbeatAt: "2026-12-29T08:59:50Z", routeCount: 505, updateAvailable: true }],
          },
          {
            id: "int-2", name: "NPM Prod", source: "npm", instance: "npm-prod", site: "ReadyIDC",
            environment: "Production", keyActive: true, demo: false, failures: 0,
            lastReceived: "2026-12-29T08:59:51Z", lastProcessed: "2026-12-29T08:59:51Z",
            serverVersion: "0.25.1", agentVersion: "0.25.1", updateAvailable: false,
            agentNodes: [{ nodeName: "npm-prod", provider: "npm", agentVersion: "0.25.1", status: "Online", lastHeartbeatAt: "2026-12-29T08:59:51Z", routeCount: 20, updateAvailable: false }],
          },
        ]),
      });
    }
    if (path.endsWith("/sites")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([{ name: "ReadyIDC", environment: "Production" }]),
      });
    }
    if (path.endsWith("/overview")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          now: "2026-12-29T09:00:00Z", freshness: "2026-12-29T08:30:00Z", hours: 24,
          active: 4, assets: 42, availability: 99.1, security: 2, openIncidents: 1,
          latestReceived: "2026-12-29T08:59:00Z", severity: [], states: [], trend: [],
          top: [], recentIncidents: [], integrations: [], ai: { calls: 0, cost: 0 },
        }),
      });
    }
    if (path.endsWith("/overview/layout")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: "null" });
    }
    if (path.endsWith("/overview/host-health")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sampledAtUtc: "2026-12-29T09:00:00Z",
          hostname: "kosmos-vm-01",
          osDescription: "Ubuntu 24.04 LTS Linux",
          kosmosVersion: "0.25.0",
          cpuCores: 8,
          cpuPct: 31.4,
          loadAverage: { m1: 0.85, m5: 0.72, m15: 0.64 },
          memory: { usedGb: 5.2, totalGb: 16.0, pct: 32.5 },
          disk: { usedGb: 64.2, totalGb: 200.0, pct: 32.1, mount: "/" },
          network: { rxMbps: 18.4, txMbps: 6.2, totalRxBytes: 850_000_000_000, totalTxBytes: 240_000_000_000 },
          database: { sizeMb: 412.5, activeConnections: 14 },
          uptimeSeconds: 982_400,
          history: [
            { at: "2026-12-29T08:58:00Z", cpuPct: 28, ramPct: 32, diskPct: 32, netRxMbps: 14, netTxMbps: 5 },
            { at: "2026-12-29T08:59:00Z", cpuPct: 31.4, ramPct: 32.5, diskPct: 32.1, netRxMbps: 18.4, netTxMbps: 6.2 },
          ],
        }),
      });
    }
    if (path.endsWith("/ingress/fleet")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          hours: 24,
          summary: { totalNodes: 2, onlineNodes: 2, offlineNodes: 0, totalRoutes: 563, totalFiles: 120, totalErrors: 1, totalRequests: 145000, total5xx: 12, totalSuspicious: 44 },
          nodes: [
            { id: "n1", site: "ReadyIDC", provider: "traefik", nodeName: "traefik-1", clusterGroup: "traefik-edge", driftMode: "ActiveActive", version: "3.2.5", agentVersion: "0.25.0", status: "Degraded", watchdogOffline: false, lastHeartbeatAt: "2026-12-29T08:59:50Z", routeCount: 505, serviceCount: 503, middlewareCount: 499, fileCount: 100, errorCount: 1, warningCount: 2, spoolBytes: 0, droppedEvents: 0, requests: 120000, errors4xx: 310, errors5xx: 12, suspicious: 44, avgLatencyMs: 14.2, rps: 1.39 },
            { id: "n2", site: "ReadyIDC", provider: "traefik", nodeName: "traefik-2", clusterGroup: "traefik-edge", driftMode: "ActiveActive", version: "3.2.5", agentVersion: "0.25.0", status: "Online", watchdogOffline: false, lastHeartbeatAt: "2026-12-29T08:59:52Z", routeCount: 58, serviceCount: 56, middlewareCount: 50, fileCount: 20, errorCount: 0, warningCount: 0, spoolBytes: 0, droppedEvents: 0, requests: 25000, errors4xx: 14, errors5xx: 0, suspicious: 0, avgLatencyMs: 9.8, rps: 0.29 },
          ],
        }),
      });
    }
    if (path.endsWith("/ingress/drift")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          comparable: true,
          candidates: [
            { id: "n1", nodeName: "traefik-1", provider: "traefik", routeCount: 505, fileCount: 100, driftMode: "ActiveActive" },
            { id: "n2", nodeName: "traefik-2", provider: "traefik", routeCount: 58, fileCount: 20, driftMode: "ActiveActive" },
          ],
          comparison: {
            driftMode: "ActiveActive",
            nodeA: { id: "n1", nodeName: "traefik-1", provider: "traefik", version: "3.2.5", routeCount: 505, fileCount: 100, errorCount: 1 },
            nodeB: { id: "n2", nodeName: "traefik-2", provider: "traefik", version: "3.2.5", routeCount: 58, fileCount: 20, errorCount: 0 },
            routeSummary: { total: 505, synced: 58, onlyNodeA: 447, onlyNodeB: 0, mismatch: 0, versionMatch: true },
            fileSummary: { total: 100, synced: 20, onlyNodeA: 80, onlyNodeB: 0, hashMismatch: 0 },
            routes: [{ routeKey: "http:akaney@file", name: "akaney@file", projectGroup: "PJM-PD-001", state: "OnlyNodeA", changedFields: ["missing_on_peer"], serviceA: "akaney-svc", backendsA: ["http://172.16.208.10:80"], backendsB: [] }],
            files: [{ relativePath: "PJM-PD-001/akaney.yml", projectGroup: "PJM-PD-001", state: "OnlyNodeA", sha256A: "aaaa1111bbbb", sha256B: null }],
            syncHelper: {
              source: "traefik-1",
              target: "traefik-2",
              dryRunCommand: "rsync -avzn --delete --include='*/' --include='*.yml' --exclude='*.bak*' /etc/traefik/config/ traefik-2:/etc/traefik/config/",
              applyCommand: "rsync -avz --delete --include='*/' --include='*.yml' --exclude='*.bak*' /etc/traefik/config/ traefik-2:/etc/traefik/config/",
              verifyHint: "KOSMOS re-hashes within 30s.",
            },
          },
        }),
      });
    }
    if (path.endsWith("/netbird/forensics/flows")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          hours: 720,
          totalReturned: 1,
          summary: { internalCount: 0, externalCount: 1, anomalyCount: 1, totalBytes: 157286400 },
          items: [{
            id: "fl-1", routerName: "netbird-router-ready-01", occurredAt: "2026-12-29T08:55:00Z",
            sourcePeerIp: "100.72.84.191", natSourceIp: "172.16.204.21", destinationIp: "175.41.165.30",
            destinationPort: 5432, protocol: "tcp", destinationScope: "External",
            matchedResource: "AWS RDS PostgreSQL · boonbuddy-prod", peerName: "DESKTOP-L701IMF",
            userEmail: "analyst@builk.com", peerGroups: ["Infra-Team"], bytesSent: 18000, bytesReceived: 157268400,
            action: "Allowed", anomalyTag: "Data Exfiltration Spike",
          }],
        }),
      });
    }
    if (path.endsWith("/compliance/iso27001/summary")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          standard: "ISO/IEC 27001:2022",
          generatedAtUtc: "2026-12-29T09:00:00Z",
          overallScore: 91,
          passCount: 6,
          attentionCount: 1,
          actionRequiredCount: 1,
          retentionPolicy: { ingressLogDays: 30, netbirdFlowDays: 30, activityAuditImmutable: true },
          controls: [
            { family: "A.5.15-5.18", name: "Access Control, MFA & Privileged Identity", status: "Pass", score: 94, evidence: "100% MFA · 107 NetBird peers", targetView: "noc-netbird" },
            { family: "A.8.15-8.17", name: "Logging Completeness, Watchdog & UTC Clock Sync", status: "Pass", score: 100, evidence: "2/2 agents online · 30d retention", targetView: "ingress-fleet" },
          ],
          attestations: [],
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [], total: 0 }) });
  });
}

test("v0.25.0: renders KOSMOS Host VM Health & ISO 27001 widgets, Ingress Fleet Drift + Sync Helper, NetBird Forensics, and ISO 27001 Console", async ({ page }) => {
  await setupV0250Mocks(page);
  await page.goto(`${BASE_URL}/`);

  // 1. Add KOSMOS Host VM Health & ISO 27001 Readiness widgets via Visual Widget Picker Modal
  await page.getByRole("button", { name: "Customize dashboard" }).click();
  await page.getByRole("button", { name: /^Add widget/ }).click();
  const dialog = page.getByRole("dialog", { name: "Add dashboard widget" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Add KOSMOS Host VM Health", exact: true }).click();
  await dialog.getByRole("button", { name: "Add ISO 27001 Readiness", exact: true }).click();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();

  await expect(page.getByLabel("KOSMOS Host VM resource status")).toBeVisible();
  await expect(page.getByText("31.4%")).toBeVisible();
  await expect(page.getByText("412.5 MB")).toBeVisible();
  await expect(page.getByLabel("ISO 27001 readiness summary")).toBeVisible();
  await expect(page.getByText("91%")).toBeVisible();

  // 2. Navigate to Ingress Fleet -> Node Parity & Sync Drift
  await page.getByRole("button", { name: "Ingress Fleet", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Ingress Fleet & Config Audit" })).toBeVisible();
  await expect(page.getByText("traefik-1")).toBeVisible();
  await page.getByRole("button", { name: "Node Parity & Sync Drift" }).click();
  await expect(page.getByText(/Safe Traefik Sync Helper/)).toBeVisible();
  await expect(page.getByText(/rsync -avzn/)).toBeVisible();

  // 3. Navigate to NetBird Forensics
  await page.getByRole("button", { name: "NetBird Forensics", exact: true }).click();
  await expect(page.getByRole("heading", { name: "NetBird VPN Forensics & Audit" })).toBeVisible();
  await expect(page.getByText("analyst@builk.com")).toBeVisible();
  await expect(page.getByText("Data Exfiltration Spike")).toBeVisible();

  // 4. Navigate to ISO 27001 Compliance Console
  await page.getByRole("button", { name: "ISO 27001", exact: true }).click();
  await expect(page.getByRole("heading", { name: /ISO\/IEC 27001:2022 Compliance/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export Auditor Evidence Pack" })).toBeVisible();

  // 5. Verify KOSMOS version badge & Integrations Agent Version status pills
  await expect(page.getByTestId("kosmos-version-badge")).toHaveText("v0.25.1");
  await page.getByRole("button", { name: "Integrations", exact: true }).click();
  await expect(page.getByText("v0.25.0 → Update")).toBeVisible();
  await expect(page.getByText("v0.25.1 · Up to date")).toBeVisible();
});
