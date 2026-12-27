import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3136";
test.use({ baseURL });

test("Live Service Status Page renders hero banner, 30-day uptime bars, maintenance and incidents", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  const days = Array.from({ length: 30 }, (_, i) => ({
    date: `2026-12-${String(i + 1).padStart(2, "0")}`,
    state: i === 28 ? "degraded" : "up",
    uptimePct: i === 28 ? 97.5 : 100,
  }));

  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "best-noc", role: "Admin" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 1, openIncidents: 1, activeMaintenance: 1, pendingApprovals: 0 } });
    if (path === "/api/v1/operations/services") return route.fulfill({ json: [] });
    if (path === "/api/v1/noc/status-page") {
      return route.fulfill({
        json: {
          generatedAt: "2026-12-28T03:45:00Z",
          site: null,
          sites: ["HQ-BKK", "DR-CNX"],
          overallState: "Partial Degradation",
          summary: { totalComponents: 3, operational: 2, degraded: 1, outage: 0, activeIncidents: 1, activeMaintenance: 1 },
          groups: [
            {
              id: "web",
              name: "Web, APIs & Monitored Services",
              items: [
                { id: "svc:1", name: "Checkout API", site: "HQ-BKK", status: "Operational", uptime30d: 99.98, detail: "SLO Target 99.9%", days },
                { id: "svc:2", name: "Public Portal", site: "DR-CNX", status: "Degraded", uptime30d: 98.4, detail: "SLO Target 99.5%", days },
              ],
            },
          ],
          maintenances: [
            { id: "m1", title: "Core Switch Firmware Upgrade", site: "HQ-BKK", status: "Scheduled", effectiveAt: "2026-12-29T01:00:00Z" },
          ],
          activeIncidents: [
            { id: "inc1", title: "Elevated latency on DR-CNX link", priority: 3, status: "Open", openedAt: "2026-12-28T03:30:00Z" },
          ],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc/reports-and-analytics/availability-and-uptime");
  await expect(page.getByRole("heading", { name: "Live Service Status Page" })).toBeVisible();
  await expect(page.getByText("Partial Degradation")).toBeVisible();
  await expect(page.getByText("Core Switch Firmware Upgrade")).toBeVisible();
  await expect(page.getByText("Elevated latency on DR-CNX link")).toBeVisible();
  await expect(page.getByRole("img", { name: "30-day uptime bar for Checkout API" })).toBeVisible();
});
