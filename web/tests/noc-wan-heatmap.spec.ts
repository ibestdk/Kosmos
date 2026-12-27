import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3138";
test.use({ baseURL });

test("WAN & ISP Monitoring renders Multi-ISP Failover graphic and 24-hour Latency/Packet-Loss Heatmap", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  const buckets = Array.from({ length: 24 }, (_, i) => `2026-12-28T${String(i).padStart(2, "0")}:00:00Z`);
  const cellsPrimary = buckets.map((h, i) => ({
    hour: h, samples: 12, avgLatencyMs: i === 23 ? 185 : 22, jitterMs: i === 23 ? 42 : 3, maxLossPct: i === 23 ? 7.5 : 0,
  }));
  const cellsBackup = buckets.map(h => ({
    hour: h, samples: 12, avgLatencyMs: 28, jitterMs: 4, maxLossPct: 0,
  }));

  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 1, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/assets") return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } });
    if (path === "/api/v1/uptime-probes") return route.fulfill({ json: [] });
    if (path === "/api/v1/noc/wan/heatmap") {
      return route.fulfill({
        json: {
          generatedAt: "2026-12-28T03:55:00Z",
          hours: 24,
          site: null,
          sites: ["HQ-BKK"],
          buckets,
          failover: [
            {
              site: "HQ-BKK",
              primaryName: "ISP-AIS-Primary",
              primaryHealth: "Failover Recommended",
              primaryLatencyMs: 185,
              primaryLossPct: 7.5,
              backupName: "ISP-True-Backup",
              backupHealth: "Healthy",
              backupLatencyMs: 28,
              backupLossPct: 0,
              activePath: "failover",
              reason: "Primary ISP breached SLA threshold (loss >= 5% or latency >= 150ms); backup path recommended.",
            },
          ],
          links: [
            { assetId: "a1", name: "ISP-AIS-Primary", site: "HQ-BKK", role: "Primary", health: "Failover Recommended", avgLatencyMs: 28.8, avgJitterMs: 4.6, latestLatencyMs: 185, peakLossPct: 7.5, latestLossPct: 7.5, cells: cellsPrimary },
            { assetId: "a2", name: "ISP-True-Backup", site: "HQ-BKK", role: "Backup", health: "Healthy", avgLatencyMs: 28, avgJitterMs: 4, latestLatencyMs: 28, peakLossPct: 0, latestLossPct: 0, cells: cellsBackup },
          ],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc/network/wan-and-isp");
  await expect(page.getByRole("heading", { name: "Multi-ISP Failover Path & 24h Latency / Packet-Loss Heatmap" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Animated Multi-ISP Primary and Backup Failover path" })).toBeVisible();
  await expect(page.getByText("FAILOVER ACTIVE")).toBeVisible();
  await expect(page.getByRole("table", { name: "24-hour WAN latency and packet-loss heatmap" })).toBeVisible();
  await page.getByRole("button", { name: "Packet Loss (%)" }).click();
  await expect(page.locator(".noc-heatmap-cell[data-tone='crit']").first()).toBeVisible();
});
