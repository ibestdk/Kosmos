import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3117";
test.use({ baseURL });

test("Wave 3 collectors: SNMP interfaces, external DB meters, 42U rack diagram, and container crash highlights", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/overview") return route.fulfill({ json: { demo: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 0, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/assets") return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 50 } });
    if (path === "/api/v1/overview/source-widgets/firewall-ports") return route.fulfill({ json: [] });
    if (path === "/api/v1/noc/records/net-interface") {
      return route.fulfill({
        json: [{
          id: "if-1",
          domain: "net-interface",
          site: "HQ-BKK",
          title: "core-sw-01 eth0",
          status: "Degraded",
          reference: "core-sw-01::eth0",
          metadata: { device: "core-sw-01", ifName: "eth0", speedMbps: 10000, inMbps: 420.5, outMbps: 310.2, errors: 12, vlan: "100" },
          createdBy: "collector:bkk",
          createdAt: "2026-12-27T09:00:00Z",
          updatedAt: "2026-12-27T09:59:00Z",
        }],
      });
    }
    if (path === "/api/v1/noc/database-health") {
      return route.fulfill({
        json: {
          status: "Healthy",
          engine: "PostgreSQL",
          pingMs: 2.1,
          checkedAt: "2026-12-27T09:59:00Z",
          lastRestore: null,
          tables: { assets: 10, metrics: 500, alerts: 2, incidents: 1, services: 3, deliveriesQueued: 0, deliveriesFailed: 0, firewallEvents: 0, trafficTraces: 0, applicationTraces: 0, nocRecords: 8 },
        },
      });
    }
    if (path === "/api/v1/noc/records/external-db") {
      return route.fulfill({
        json: [{
          id: "db-1",
          domain: "external-db",
          site: "HQ-BKK",
          title: "Orders PostgreSQL Primary",
          status: "Healthy",
          reference: "pg-orders-01:5432",
          metadata: { engine: "PostgreSQL 16", latencyMs: 3.4, activeConnections: 180, maxConnections: 200, replicationLagSec: 0.2, diskUsedPct: 68 },
          createdBy: "collector:bkk",
          createdAt: "2026-12-27T09:00:00Z",
          updatedAt: "2026-12-27T09:59:00Z",
        }],
      });
    }
    if (path === "/api/v1/noc/records/rack") {
      return route.fulfill({
        json: [{
          id: "rk-1",
          domain: "rack",
          site: "HQ-BKK",
          title: "pve-node-01",
          status: "Active",
          reference: "DC1-R04 · U18-U19",
          metadata: { rackCode: "DC1-R04", uStart: 18, uHeight: 2, powerWatts: 520 },
          createdBy: "operator",
          createdAt: "2026-12-27T09:00:00Z",
          updatedAt: "2026-12-27T09:59:00Z",
        }],
      });
    }
    if (path === "/api/v1/noc/records/container-item") {
      return route.fulfill({
        json: [{
          id: "pod-1",
          domain: "container-item",
          site: "HQ-BKK",
          title: "payment-worker",
          status: "Degraded",
          reference: "prod/payment-worker",
          metadata: { category: "workloads", cluster: "k8s-prod", replicas: "1/3", restarts: 7 },
          createdBy: "collector:k8s",
          createdAt: "2026-12-27T09:00:00Z",
          updatedAt: "2026-12-27T09:59:00Z",
        }],
      });
    }
    return route.fulfill({ json: {} });
  });

  // 1. Interfaces & Ports SNMP table
  await page.goto("/noc/network/interfaces-and-ports");
  await expect(page.getByText("SNMP & collector per-interface telemetry (1)")).toBeVisible();
  await expect(page.getByText("10000 Mbps")).toBeVisible();

  // 2. Database Monitoring external DB panel
  await page.goto("/noc/services/database-monitoring");
  await expect(page.getByText("External database health snapshots (1)")).toBeVisible();
  await expect(page.getByText("180/200")).toBeVisible();

  // 3. Visual 42U Rack Elevation diagram
  await page.goto("/noc/asset-management/rack-management");
  await expect(page.getByText("Visual 42U rack elevation (1 cabinet)")).toBeVisible();
  await expect(page.locator(".noc-rack-cabinet")).toContainText("U18–U19");
  await expect(page.locator(".noc-rack-cabinet")).toContainText("520W");

  // 4. Containers Degraded/CrashLoop workload highlight
  await page.goto("/noc/containers/workloads-and-pods");
  await expect(page.getByText("Degraded / high-restart workloads (1)")).toBeVisible();
  await expect(page.getByText("payment-worker").first()).toBeVisible();
});
