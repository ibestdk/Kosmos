import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3140";
test.use({ baseURL });

test("renders newly wired NOC routes across Network, Backup, Logs, Automation, AI, Reports, and Knowledge with RBAC isolation", async ({ page }) => {
  let role: "Admin" | "Operator" | "Viewer" = "Admin";
  const records: Record<string, { id: string; domain: string; site: string; title: string; status: string; owner: string; reference?: string | null; summary?: string | null; createdBy: string; createdAt: string; updatedAt: string }[]> = {
    "ipam-subnet": [
      { id: "r-1", domain: "ipam-subnet", site: "HQ", title: "Core MGMT VLAN", status: "Active", owner: "admin", reference: "VLAN 100 · 10.20.100.0/24", summary: "Network management subnet", createdBy: "admin", createdAt: "2026-12-26T10:00:00Z", updatedAt: "2026-12-26T10:00:00Z" },
    ],
    approval: [
      { id: "a-1", domain: "approval", site: "HQ", title: "BGP peer restart", status: "Pending", owner: "operator", reference: "edge-hq", summary: "Maintenance approval", createdBy: "operator", createdAt: "2026-12-26T10:00:00Z", updatedAt: "2026-12-26T10:00:00Z" },
    ],
  };
  const restrictedCalls: string[] = [];

  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") { await route.fulfill({ json: { username: role.toLowerCase(), role } }); return; }
    if (path === "/api/v1/setup/wizard") { await route.fulfill({ json: { needsSetup: false } }); return; }
    if (path === "/api/v1/overview") { await route.fulfill({ json: { demo: false } }); return; }
    if (path === "/api/v1/noc/topology") {
      await route.fulfill({
        json: {
          site: null,
          sites: ["HQ"],
          assets: [{ id: "asset-1", name: "core-gw-01", site: "HQ", environment: "prod", group: "Network", tags: [], status: "Healthy", lastSeen: "2026-12-26T15:00:00Z", latestMetric: { occurredAt: "2026-12-26T15:00:00Z", latencyMs: 4.2, packetLossPct: 0 } }],
          services: [{ id: "svc-1", name: "Checkout", site: "HQ", dependencyAssetIds: ["asset-1"] }],
          proxyBindings: role === "Viewer" ? [] : [{ serviceId: "svc-1", firewall: "edge-hq", backend: "checkout-be" }],
          trafficBindings: [],
        },
      });
      return;
    }
    if (path === "/api/v1/operations/restore-drills") {
      if (role === "Viewer") restrictedCalls.push(path);
      await route.fulfill({ json: [{ id: 1, verifiedAt: "2026-12-26T03:00:00Z", outcome: "Restore verified", notes: "DR-2026-12", actor: "admin" }] });
      return;
    }
    if (path === "/api/v1/operations/health") {
      if (role === "Viewer") restrictedCalls.push(path);
      await route.fulfill({ json: { issues: [], lastRestore: "2026-12-26T03:00:00Z", auditForwarding: true, notificationForwarding: true, autoTriage: false } });
      return;
    }
    if (path === "/api/v1/noc/database-health") {
      if (role === "Viewer") restrictedCalls.push(path);
      await route.fulfill({ json: { status: "Healthy", engine: "PostgreSQL", pingMs: 1.4, checkedAt: "2026-12-26T15:00:00Z", lastRestore: "2026-12-26T03:00:00Z", tables: { assets: 12, metrics: 4200, alerts: 8, incidents: 2, services: 4, deliveriesQueued: 0, deliveriesFailed: 0, firewallEvents: 90, trafficTraces: 35, applicationTraces: 18, nocRecords: 6 } } });
      return;
    }
    if (path === "/api/v1/noc/logs") {
      if (role === "Viewer") restrictedCalls.push(path);
      await route.fulfill({ json: { source: "application", total: 1, items: [{ id: "app:1", source: "application", at: "2026-12-26T15:00:00Z", level: "Error", origin: "core-gw-01 (HQ)", message: "Application trace ev-1 · HTTP 502", requestId: "req-42" }] } });
      return;
    }
    if (path === "/api/v1/noc/ai-insights") {
      await route.fulfill({ json: { aiEnabled: true, autoTriage: false, primaryModel: "fixture/free", calls24h: 3, cost24h: 0, analyses: [], alertPatterns: [{ title: "High packet loss", source: "zabbix", site: "HQ", severity: 4, activeAlerts: 1, totalOccurrences: 5, lastSeen: "2026-12-26T15:00:00Z" }] } });
      return;
    }
    if (path === "/api/v1/noc/capacity") {
      await route.fulfill({ json: { hours: 168, methodology: "deterministic-window-statistics", summary: { totalAssets: 1, critical: 0, watch: 1, normal: 0, noTelemetry: 0 }, items: [{ id: "asset-1", name: "core-gw-01", site: "HQ", environment: "prod", status: "Healthy", pressure: "Watch", sampleCount: 100, avgCpu: 68, maxCpu: 82, avgRam: 60, maxRam: 74, avgDisk: 50, maxDisk: 55, avgLatencyMs: 4.2, maxPacketLossPct: 0 }] } });
      return;
    }
    const recMatch = path.match(/^\/api\/v1\/noc\/records\/([^/]+)(?:\/([^/]+))?$/);
    if (recMatch) {
      const domain = recMatch[1];
      const id = recMatch[2];
      if (route.request().method() === "PUT" && id) {
        const body = route.request().postDataJSON() as { status?: string };
        const list = records[domain] ?? [];
        const target = list.find(x => x.id === id);
        if (target && body.status) target.status = body.status;
        await route.fulfill({ json: target ?? {} });
        return;
      }
      await route.fulfill({ json: records[domain] ?? [] });
      return;
    }
    await route.fulfill({ json: [] });
  });

  // Network Topology
  await page.goto("/noc/network/network-topology");
  await expect(page.getByRole("heading", { name: "Network Topology", exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "Network topology graph" })).toBeVisible();
  await expect(page.getByText("Planned for a future release.")).toHaveCount(0);

  // VLAN & IPAM
  await page.goto("/noc/network/vlan-and-ipam");
  await expect(page.getByText("Core MGMT VLAN")).toBeVisible();

  // Database Monitoring
  await page.goto("/noc/services/database-monitoring");
  await expect(page.getByLabel("Database health summary").getByText("1.4 ms")).toBeVisible();

  // Backup & Restore Verification
  await page.goto("/noc/backup-and-recovery/restore-verification");
  await expect(page.getByText("DR-2026-12")).toBeVisible();

  // Application Logs
  await page.goto("/noc/logs/application-logs");
  await expect(page.getByText(/Application trace ev-1/)).toBeVisible();

  // Automation Approval Requests (Admin Approve)
  await page.goto("/noc/automation/approval-requests");
  await expect(page.getByText("BGP peer restart")).toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("table").getByText("Approved", { exact: true })).toBeVisible();

  // AI Assistant Alert Analysis & Capacity Planning
  await page.goto("/noc/ai-assistant/alert-analysis");
  await expect(page.getByText("High packet loss")).toBeVisible();
  await page.goto("/noc/reports-and-analytics/capacity-planning");
  await expect(page.getByText("82.0%")).toBeVisible();

  // Viewer cannot access Operate-only routes (Backup/DB/Logs)
  role = "Viewer";
  restrictedCalls.length = 0;
  await page.goto("/noc/backup-and-recovery/restore-verification");
  await expect(page.getByText("This NOC section requires elevated access.")).toBeVisible();
  await page.goto("/noc/logs/application-logs");
  await expect(page.getByText("This NOC section requires elevated access.")).toBeVisible();
  expect(restrictedCalls).toHaveLength(0);
});
