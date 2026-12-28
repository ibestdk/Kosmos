import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3128";
test.use({ baseURL });

const overviewPayload = {
  now: "2026-12-28T02:30:00Z",
  freshness: "2026-12-28T02:15:00Z",
  hours: 24,
  active: 4,
  assets: 36,
  availability: 99.96,
  security: 8,
  openIncidents: 2,
  latestReceived: "2026-12-28T02:29:50Z",
  severity: [{ severity: 3, count: 2 }, { severity: 2, count: 2 }],
  states: [{ status: "Healthy", count: 34 }, { status: "Problem", count: 2 }],
  trend: [],
  top: [],
  recentIncidents: [],
  integrations: [],
  ai: { calls: 0, cost: 0 },
  demo: false,
};

function setupMockRoutes(page: import("@playwright/test").Page, seenSources: string[]) {
  return Promise.all([
    page.route("**/hubs/updates**", route => route.abort()),
    page.route("**/api/v1/**", async route => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "admin", role: "Admin" } });
      if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
      if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 4, openIncidents: 2, activeMaintenance: 0, pendingApprovals: 0 } });
      if (path === "/api/v1/overview/layout") return route.fulfill({ json: null });
      if (path === "/api/v1/overview") return route.fulfill({ json: overviewPayload });
      if (path === "/api/v1/noc/ingress-flow") {
        return route.fulfill({
          json: {
            hours: 24,
            site: null,
            sites: ["HQ-BKK"],
            generatedAt: "2026-12-28T02:30:00Z",
            internet: { totalEvents: 5000, allowedEvents: 4800, blockedEvents: 200, activeAlerts: 2, status: "Healthy" },
            firewalls: [{ id: "fw1", name: "OPNsense-HQ", kind: "OPNsense", events: 5000, blocked: 200, allowed: 4800, status: "Healthy" }],
            sources: [{ id: "traefik", label: "Traefik", subtitle: "4 routes", events: 2000, errors: 0, warnings: 0, avgLatencyMs: 12, objects: 4, status: "Healthy", targetView: "traffic-trace", targetSection: "" }],
            totals: { assets: 36, healthyAssets: 34, problemAssets: 2, services: 4 },
          },
        });
      }
      if (path === "/api/v1/overview/connections/opnsense") {
        seenSources.push("opnsense");
        return route.fulfill({
          json: {
            total: 3120,
            unknown: 14,
            unique: 215,
            geoRulesConfigured: true,
            mappedAddressLimit: 1000,
            geoIpConfigured: true,
            maxMindAttribution: false,
            dbIpAttribution: false,
            ports: [{ port: 443, count: 1920 }, { port: 22, count: 640 }],
            hosts: [{ key: "203.0.113.10", count: 1400, country: "TH" }],
            countries: [
              { country: "CN", count: 1240 },
              { country: "RU", count: 820 },
              { country: "US", count: 680 },
              { country: "NL", count: 380 },
            ],
          },
        });
      }
      if (path === "/api/v1/overview/connections") {
        const src = url.searchParams.get("source") ?? "wazuh";
        seenSources.push(src);
        const bySource: Record<string, { total: number; countries: { country: string; count: number }[] }> = {
          wazuh: { total: 1840, countries: [{ country: "US", count: 820 }, { country: "DE", count: 540 }, { country: "BR", count: 480 }] },
          haproxy: { total: 4290, countries: [{ country: "SG", count: 1850 }, { country: "JP", count: 1240 }, { country: "AU", count: 720 }, { country: "US", count: 480 }] },
          suricata: { total: 640, countries: [{ country: "RU", count: 380 }, { country: "CN", count: 260 }] },
          "sign-ins": { total: 142, countries: [{ country: "TH", count: 118 }, { country: "SG", count: 24 }] },
          other: { total: 910, countries: [{ country: "GB", count: 410 }, { country: "IN", count: 310 }, { country: "KR", count: 190 }] },
        };
        const data = bySource[src] ?? bySource.wazuh;
        return route.fulfill({
          json: {
            total: data.total,
            unknown: 5,
            geoIpConfigured: true,
            maxMindAttribution: false,
            dbIpAttribution: false,
            countries: data.countries,
          },
        });
      }
      return route.fulfill({ json: {} });
    }),
  ]);
}

test("NOC Dashboard renders dedicated per-source WorldMap widgets for Wazuh, OPNsense, HAProxy, and Other", async ({ page }) => {
  const seenSources: string[] = [];
  await setupMockRoutes(page, seenSources);

  await page.goto("/noc/dashboard/noc-dashboard");
  await expect(page.getByRole("heading", { name: "NOC Dashboard" })).toBeVisible();

  const mapsGrid = page.getByLabel("Connection origin maps by source");
  await expect(mapsGrid).toBeVisible();

  await expect(mapsGrid.getByRole("heading", { name: "Wazuh connection map" })).toBeVisible();
  await expect(mapsGrid.getByRole("heading", { name: "OPNsense connection map" })).toBeVisible();
  await expect(mapsGrid.getByRole("heading", { name: "HAProxy connection map" })).toBeVisible();
  await expect(mapsGrid.getByRole("heading", { name: "Other sources connection map" })).toBeVisible();

  await expect(mapsGrid.getByRole("img", { name: "World map of Wazuh connection origins by country" })).toBeVisible();
  await expect(mapsGrid.getByRole("img", { name: "World map of OPNsense connection origins by country" })).toBeVisible();
  await expect(mapsGrid.getByRole("img", { name: "World map of HAProxy connection origins by country" })).toBeVisible();
  await expect(mapsGrid.getByRole("img", { name: "World map of Other connection origins by country" })).toBeVisible();

  expect(seenSources).toEqual(expect.arrayContaining(["wazuh", "opnsense", "haproxy", "other"]));
});

test("Custom Dashboard allows adding separate Wazuh and OPNsense map widgets independently", async ({ page }) => {
  const seenSources: string[] = [];
  await setupMockRoutes(page, seenSources);

  await page.goto("/noc");
  await page.getByRole("button", { name: "Customize dashboard" }).click();
  await page.getByRole("button", { name: /^Add widget/ }).click();

  const dialog = page.getByRole("dialog", { name: "Add dashboard widget" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("tab", { name: /^Connection Maps/ }).click();

  await dialog.getByRole("button", { name: "Add Wazuh connection map", exact: true }).click();
  await dialog.getByRole("button", { name: "Add OPNsense connection map", exact: true }).click();
  await dialog.getByRole("button", { name: "Add Other sources connection map", exact: true }).click();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();

  await expect(page.getByRole("button", { name: "Move or resize Wazuh connection map", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Move or resize OPNsense connection map", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Move or resize Other sources connection map", exact: true })).toBeVisible();
});
