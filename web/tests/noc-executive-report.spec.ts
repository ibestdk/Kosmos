import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3133";
test.use({ baseURL });

test("Executive SLA & Incident Briefing renders KPIs, SLA table, Geo origins, and triggers Print / PDF", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "best-noc", role: "Admin" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 2, openIncidents: 1, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/operations/services") return route.fulfill({ json: [] });
    if (path === "/api/v1/noc/capacity") return route.fulfill({ json: { summary: { totalAssets: 42, critical: 0, watch: 2, noTelemetry: 0 }, items: [] } });
    if (path === "/api/v1/noc/reports/executive") {
      const days = Number(url.searchParams.get("days") || 30);
      return route.fulfill({
        json: {
          generatedAt: "2026-12-28T03:15:00Z",
          days,
          site: url.searchParams.get("site") || null,
          sites: ["HQ-BKK", "DR-CNX"],
          assets: { total: 42, healthy: 41, problem: 1, stale: 0, unknown: 0, availabilityPct: 97.62 },
          sla: {
            totalServices: 2,
            meeting: 2,
            breached: 0,
            services: [
              { id: "s1", name: "Checkout API", site: "HQ-BKK", target: 99.9, availability: 99.982, observedMinutes: 43200, posture: "Meeting SLA" },
              { id: "s2", name: "Customer Portal", site: "DR-CNX", target: 99.5, availability: 99.91, observedMinutes: 43200, posture: "Meeting SLA" },
            ],
          },
          alerts: { active: 2, windowTotal: 84, critical: 0, high: 1, medium: 1, low: 0, info: 0 },
          incidents: { open: 1, resolvedInWindow: 6, avgMttaMinutes: 4.5, avgMttrMinutes: 28.0, recent: [] },
          integrations: { total: 5, active: 5, stale: 0 },
          traffic: {
            firewallObservations: 145000,
            firewallPassed: 141200,
            firewallBlocked: 3800,
            haproxyObservations: 62000,
            haproxyErrors5xx: 12,
            traefikObservations: 48000,
            traefikErrors5xx: 3,
          },
          topCountries: [
            { country: "US", count: 4200 },
            { country: "CN", count: 2900 },
            { country: "TH", count: 1800 },
          ],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.addInitScript(() => {
    (window as unknown as { __printed?: boolean }).__printed = false;
    window.print = () => {
      (window as unknown as { __printed?: boolean }).__printed = true;
    };
  });

  await page.goto("/noc/reports-and-analytics/performance-reports");
  await expect(page.getByRole("heading", { name: "Executive SLA & Incident Briefing" })).toBeVisible();
  await expect(page.getByText("97.62%")).toBeVisible();
  await expect(page.getByText("Checkout API")).toBeVisible();
  await expect(page.getByText("United States")).toBeVisible();
  await expect(page.getByText("145,000")).toBeVisible();

  // Switch window to 7 days
  await page.getByLabel("Executive report window").selectOption("7");
  await expect(page.getByText(/Window: Last 7 days/)).toBeVisible();

  // Trigger Print / Export PDF
  await page.getByRole("button", { name: "Print / Export PDF" }).click();
  const printed = await page.evaluate(() => (window as unknown as { __printed?: boolean }).__printed);
  expect(printed).toBe(true);
});
