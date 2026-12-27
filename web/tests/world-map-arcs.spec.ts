import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3127";
test.use({ baseURL });

test("WorldMap renders animated arcs flowing from origin countries into Thailand with Pause/Play control", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "admin", role: "Admin" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 2, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/overview/layout") return route.fulfill({ json: null });
    if (path === "/api/v1/overview") {
      return route.fulfill({
        json: {
          now: "2026-12-28T02:15:00Z",
          freshness: "2026-12-28T02:00:00Z",
          hours: 24,
          active: 2,
          assets: 12,
          availability: 99.95,
          security: 5,
          openIncidents: 0,
          latestReceived: "2026-12-28T02:14:00Z",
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
          total: 4250,
          unknown: 12,
          geoIpConfigured: true,
          maxMindAttribution: false,
          dbIpAttribution: false,
          countries: [
            { country: "US", count: 1480 },
            { country: "CN", count: 960 },
            { country: "DE", count: 640 },
            { country: "SG", count: 490 },
            { country: "RU", count: 320 },
            { country: "JP", count: 210 },
            { country: "BR", count: 90 },
            { country: "TH", count: 60 },
          ],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc");
  const mapCard = page.getByRole("article", { name: "Connection origins" }).or(page.locator("section", { hasText: "Connection origins" })).first();
  await expect(mapCard).toBeVisible();
  await expect(page.locator("canvas.origin-canvas")).toBeVisible();

  // Pause & Play arc animation toggle
  await page.getByRole("button", { name: "Pause arc animation" }).click();
  await expect(page.getByRole("button", { name: "Play arc animation" })).toBeVisible();
  await page.getByRole("button", { name: "Play arc animation" }).click();
  await expect(page.getByRole("button", { name: "Pause arc animation" })).toBeVisible();

  // Clicking Thailand keeps existing selection behavior intact
  const thailandBtn = page.getByRole("button", { name: /Thailand/ });
  await expect(thailandBtn).toBeVisible();
  await thailandBtn.click();
  await expect(thailandBtn).toHaveAttribute("aria-pressed", "true");
});
