import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3126";
test.use({ baseURL });

test("Modern animated SVG flow visuals render across Topology, WAN/ISP, VPN Mesh, Database, and Containers", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "admin", role: "Admin" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/overview") return route.fulfill({ json: { demo: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 0, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/noc/topology") {
      return route.fulfill({
        json: {
          site: null,
          sites: ["HQ-BKK"],
          assets: [{ id: "a1", name: "core-sw-01", site: "HQ-BKK", environment: "Prod", status: "Healthy", lastSeen: "2026-12-28T01:00:00Z", tags: [], latestMetric: { occurredAt: "2026-12-28T01:00:00Z", latencyMs: 6.5, packetLossPct: 0, networkBps: 450_000_000 } }],
          services: [{ id: "s1", name: "Checkout API", site: "HQ-BKK", dependencyAssetIds: ["a1"] }],
          proxyBindings: [{ serviceId: "s1", firewall: "OPNsense-HQ", backend: "be-checkout" }],
          trafficBindings: [],
        },
      });
    }
    if (path === "/api/v1/assets") {
      return route.fulfill({
        json: {
          items: [{ id: "a1", name: "wan-gw-bkk", site: "HQ-BKK", environment: "Prod", status: "Healthy", lastSeen: "2026-12-28T01:00:00Z", tags: [], metrics: { latencyMs: 11.2, packetLossPct: 0, networkBps: 320_000_000 } }],
          total: 1,
          page: 1,
          pageSize: 50,
        },
      });
    }
    if (path === "/api/v1/uptime-probes") {
      return route.fulfill({ json: [{ id: "p1", name: "Singapore Probe", site: "HQ-BKK", enabled: true, lastSeenAt: "2026-12-28T01:00:00Z" }] });
    }
    if (path === "/api/v1/noc/netbird/peers") {
      return route.fulfill({
        json: {
          configured: true,
          enabled: true,
          site: "HQ-BKK",
          sourceInstance: "netbird-bkk",
          lastSyncAt: "2026-12-28T01:00:00Z",
          evaluatedAtUtc: "2026-12-28T01:00:00Z",
          freshnessThresholdSeconds: 300,
          siteAccessDenied: false,
          summary: { total: 2, connected: 1, disconnected: 1, stale: 0, unknown: 0, duplicateObservationsMerged: 0, rejectedInvalidRecords: 0 },
          peers: [
            { site: "HQ-BKK", sourceInstance: "netbird-bkk", peerKey: "k1", providerPeerId: "p1", displayName: "bkk-edge-01", overlayIp: "100.64.10.1", reportedState: "connected", availabilityState: "connected", freshness: "fresh", observedAtUtc: "2026-12-28T00:59:45Z", ageSeconds: 15, duplicateObservations: 0 },
            { site: "HQ-BKK", sourceInstance: "netbird-bkk", peerKey: "k2", providerPeerId: "p2", displayName: "cnx-branch-02", overlayIp: "100.64.10.2", reportedState: "disconnected", availabilityState: "disconnected", freshness: "fresh", observedAtUtc: "2026-12-28T00:58:00Z", ageSeconds: 120, duplicateObservations: 0 },
          ],
        },
      });
    }
    if (path === "/api/v1/noc/netbird/config") return route.fulfill({ json: { configured: true, enabled: true, baseUrl: "https://api.netbird.example", site: "HQ-BKK", sourceInstance: "netbird-bkk", freshnessThresholdSeconds: 300, pollIntervalSeconds: 300, hasToken: true } });
    if (path === "/api/v1/integrations/openvpn-status") return route.fulfill({ json: { state: "Disabled", sessions: 0, usableSessions: 0, checkedAt: "2026-12-28T01:00:00Z" } });
    if (path === "/api/v1/auth-audit") return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } });
    if (path === "/api/v1/noc/records/vpn-peer") return route.fulfill({ json: [] });
    if (path === "/api/v1/noc/database-health") {
      return route.fulfill({
        json: {
          status: "Healthy",
          engine: "PostgreSQL",
          pingMs: 1.8,
          checkedAt: "2026-12-28T01:00:00Z",
          lastRestore: "2026-12-27T02:00:00Z",
          tables: { assets: 12, metrics: 4200, alerts: 3, incidents: 1, services: 4, deliveriesQueued: 0, deliveriesFailed: 0, firewallEvents: 0, trafficTraces: 0, applicationTraces: 0, nocRecords: 10 },
        },
      });
    }
    if (path === "/api/v1/noc/records/external-db") {
      return route.fulfill({
        json: [{ id: "db1", domain: "external-db", site: "HQ-BKK", title: "Orders PG Primary", status: "Healthy", metadata: { engine: "PostgreSQL 16", latencyMs: 3.1 }, createdBy: "collector", createdAt: "2026-12-28T00:00:00Z", updatedAt: "2026-12-28T01:00:00Z" }],
      });
    }
    if (path === "/api/v1/noc/records/container-item") {
      return route.fulfill({
        json: [
          { id: "c1", domain: "container-item", site: "HQ-BKK", title: "checkout-api", status: "Healthy", metadata: { category: "workloads", replicas: "3/3", restarts: 0 }, createdBy: "k8s", createdAt: "2026-12-28T00:00:00Z", updatedAt: "2026-12-28T01:00:00Z" },
          { id: "c2", domain: "container-item", site: "HQ-BKK", title: "payment-worker", status: "Degraded", metadata: { category: "workloads", replicas: "1/3", restarts: 6 }, createdBy: "k8s", createdAt: "2026-12-28T00:00:00Z", updatedAt: "2026-12-28T01:00:00Z" },
        ],
      });
    }
    return route.fulfill({ json: {} });
  });

  // 1. Network Topology
  await page.goto("/noc/network/network-topology");
  await expect(page.getByRole("img", { name: "Network topology graph" })).toBeVisible();
  await expect(page.locator("svg.noc-flow-svg animateMotion").first()).toBeAttached();

  // 2. WAN & ISP
  await page.goto("/noc/network/wan-and-isp");
  await expect(page.getByRole("img", { name: "Animated WAN and ISP uplink quality flow" })).toBeVisible();
  await expect(page.locator("svg.noc-flow-svg")).toContainText("wan-gw-bkk");

  // 3. VPN Monitoring
  await page.goto("/noc/network/vpn-monitoring");
  await expect(page.getByRole("img", { name: "Animated NetBird and VPN mesh tunnel topology" })).toBeVisible();
  await expect(page.locator("svg.noc-flow-svg")).toContainText("NetBird Mesh Hub");

  // 4. Database Monitoring
  await page.goto("/noc/services/database-monitoring");
  await expect(page.getByRole("img", { name: "Animated database and ingestion pipeline flow" })).toBeVisible();
  await expect(page.locator("svg.noc-flow-svg")).toContainText("PostgreSQL Core");

  // 5. Containers Cluster Overview
  await page.goto("/noc/containers/cluster-overview");
  await expect(page.getByRole("img", { name: "Animated Kubernetes and container mesh flow" })).toBeVisible();
  await expect(page.locator("svg.noc-flow-svg")).toContainText("payment-worker");
});
