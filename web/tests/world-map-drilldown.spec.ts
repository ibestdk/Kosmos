import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3130";
test.use({ baseURL });

test("WorldMap country click opens Top Source IPs drill-down and jumps to IP Investigation", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 2, openIncidents: 1, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/overview/layout") return route.fulfill({ json: null });
    if (path === "/api/v1/overview") {
      return route.fulfill({
        json: {
          now: "2026-12-28T03:00:00Z",
          freshness: "2026-12-28T02:45:00Z",
          hours: 24,
          active: 2,
          assets: 12,
          availability: 99.95,
          security: 5,
          openIncidents: 1,
          latestReceived: "2026-12-28T02:59:00Z",
          severity: [{ severity: 3, count: 2 }],
          states: [{ status: "Healthy", count: 12 }],
          trend: [],
          top: [],
          recentIncidents: [],
          integrations: [],
          ai: { calls: 0, cost: 0 },
          demo: false,
        },
      });
    }
    if (path === "/api/v1/overview/connections") {
      return route.fulfill({
        json: {
          total: 2400,
          unknown: 4,
          geoIpConfigured: true,
          maxMindAttribution: false,
          dbIpAttribution: false,
          countries: [
            { country: "US", count: 1400 },
            { country: "CN", count: 960 },
            { country: "TH", count: 40 },
          ],
        },
      });
    }
    if (path === "/api/v1/overview/connections/country-ips") {
      const country = url.searchParams.get("country");
      return route.fulfill({
        json: {
          source: url.searchParams.get("source") || "wazuh",
          country,
          hours: 24,
          totalMatchedIps: 2,
          items: [
            { ip: "198.51.100.77", count: 940, blocked: 210, errors: 12, lastSeen: "2026-12-28T02:58:00Z" },
            { ip: "203.0.113.55", count: 460, blocked: 0, errors: 3, lastSeen: "2026-12-28T02:55:00Z" },
          ],
        },
      });
    }
    if (path.startsWith("/api/v1/investigation")) {
      return route.fulfill({ json: { ip: "198.51.100.77", summary: {}, timeline: [], related: [] } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc");
  const usButton = page.getByRole("button", { name: /United States/ });
  await expect(usButton).toBeVisible();
  await usButton.click();

  const drilldown = page.getByRole("region", { name: "Top source IPs in United States" });
  await expect(drilldown).toBeVisible();
  await expect(drilldown.getByText("198.51.100.77")).toBeVisible();
  await expect(drilldown.getByText("940")).toBeVisible();
  await expect(drilldown.getByText("210 blocked")).toBeVisible();

  await drilldown.getByRole("button", { name: "Investigate" }).first().click();
  await expect(page).toHaveURL(/ip=198\.51\.100\.77/);
});
