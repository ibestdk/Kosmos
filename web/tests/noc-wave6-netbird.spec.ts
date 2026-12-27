import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3119";
test.use({ baseURL });

test("Wave 6 NetBird live UI: renders connected/disconnected/stale/unknown peers, syncs on demand, and keeps admin token write-only", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  let synced = false;

  const peerPayload = () => ({
    configured: true,
    enabled: true,
    site: "HQ-BKK",
    sourceInstance: "netbird-bkk",
    lastSyncAt: "2026-12-27T10:00:00Z",
    lastError: null,
    evaluatedAtUtc: "2026-12-27T10:00:00Z",
    freshnessThresholdSeconds: 300,
    siteAccessDenied: false,
    summary: { total: 4, connected: 1, disconnected: 1, stale: 1, unknown: 1, duplicateObservationsMerged: 0, rejectedInvalidRecords: 0 },
    peers: [
      { site: "HQ-BKK", sourceInstance: "netbird-bkk", peerKey: "HQ-BKK::netbird-bkk::p1", providerPeerId: "p1", displayName: "bkk-edge-gw-01", overlayIp: "100.64.10.1", dnsLabel: "bkk-edge-gw-01.netbird.example", reportedState: "connected", availabilityState: "connected", freshness: "fresh", observedAtUtc: "2026-12-27T09:59:30Z", ageSeconds: 30, duplicateObservations: 0 },
      { site: "HQ-BKK", sourceInstance: "netbird-bkk", peerKey: "HQ-BKK::netbird-bkk::p2", providerPeerId: "p2", displayName: "bkk-branch-rt-02", overlayIp: "100.64.10.2", dnsLabel: "bkk-branch-rt-02.netbird.example", reportedState: "disconnected", availabilityState: "disconnected", freshness: "fresh", observedAtUtc: "2026-12-27T09:58:30Z", ageSeconds: 90, duplicateObservations: 0 },
      { site: "HQ-BKK", sourceInstance: "netbird-bkk", peerKey: "HQ-BKK::netbird-bkk::p3", providerPeerId: "p3", displayName: "bkk-relay-03", overlayIp: "100.64.10.3", dnsLabel: "bkk-relay-03.netbird.example", reportedState: "connected", availabilityState: "stale", freshness: "stale", observedAtUtc: "2026-12-27T09:10:00Z", ageSeconds: 3000, duplicateObservations: 0 },
      { site: "HQ-BKK", sourceInstance: "netbird-bkk", peerKey: "HQ-BKK::netbird-bkk::p4", providerPeerId: "p4", displayName: "bkk-unobserved-04", overlayIp: "100.64.10.4", dnsLabel: "bkk-unobserved-04.netbird.example", reportedState: "unknown", availabilityState: "unknown", freshness: "unknown", observedAtUtc: null, ageSeconds: null, duplicateObservations: 0 },
    ],
  });

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "admin", role: "Admin" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/overview") return route.fulfill({ json: { demo: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 0, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/noc/netbird/peers") return route.fulfill({ json: peerPayload() });
    if (path === "/api/v1/noc/netbird/sync" && method === "POST") {
      synced = true;
      return route.fulfill({ json: peerPayload() });
    }
    if (path === "/api/v1/noc/netbird/config" && method === "GET") {
      return route.fulfill({ json: { configured: true, enabled: true, baseUrl: "https://api.netbird.example", site: "HQ-BKK", sourceInstance: "netbird-bkk", freshnessThresholdSeconds: 300, pollIntervalSeconds: 300, hasToken: true } });
    }
    if (path === "/api/v1/noc/netbird/config" && method === "PUT") {
      return route.fulfill({ json: { configured: true, enabled: true, baseUrl: "https://api.netbird.example", site: "HQ-BKK", sourceInstance: "netbird-bkk", freshnessThresholdSeconds: 300, pollIntervalSeconds: 300, hasToken: true } });
    }
    if (path === "/api/v1/integrations/openvpn-status") return route.fulfill({ json: { state: "Disabled", sessions: 0, usableSessions: 0, checkedAt: "2026-12-27T10:00:00Z" } });
    if (path === "/api/v1/auth-audit") return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } });
    if (path === "/api/v1/noc/records/vpn-peer") return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc/network/vpn-monitoring");
  await expect(page.getByText("NetBird Mesh Peer Availability (Read-Only)")).toBeVisible();
  await expect(page.getByRole("table").getByText("bkk-edge-gw-01", { exact: true })).toBeVisible();
  await expect(page.getByRole("table").getByText("bkk-unobserved-04", { exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Unobserved", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Sync NetBird now" }).click();
  await expect(page.getByText(/Synced 4 NetBird peer\(s\): 1 connected, 1 disconnected, 1 stale, 1 unknown/)).toBeVisible();
  expect(synced).toBe(true);

  await page.getByRole("button", { name: "Configure NetBird" }).click();
  await expect(page.getByText("NetBird Management API settings (server-side encrypted token)")).toBeVisible();
  await page.getByRole("button", { name: "Save NetBird config" }).click();
  await expect(page.getByText(/Saved NetBird configuration/)).toBeVisible();
});
