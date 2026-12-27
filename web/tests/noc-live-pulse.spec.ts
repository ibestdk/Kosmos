import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3132";
test.use({ baseURL });

test("Ingress Flow and Split World Maps display Live SignalR stream pills", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 1, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/overview/layout") return route.fulfill({ json: null });
    if (path === "/api/v1/overview") {
      return route.fulfill({
        json: {
          now: "2026-12-28T03:10:00Z",
          freshness: "2026-12-28T02:55:00Z",
          hours: 24,
          active: 1,
          assets: 10,
          availability: 99.98,
          security: 2,
          openIncidents: 0,
          latestReceived: "2026-12-28T03:09:50Z",
          severity: [{ severity: 2, count: 1 }],
          states: [{ status: "Healthy", count: 10 }],
          trend: [],
          top: [],
          recentIncidents: [],
          integrations: [],
          ai: { calls: 0, cost: 0 },
          demo: false,
        },
      });
    }
    if (path === "/api/v1/noc/ingress-flow") {
      return route.fulfill({
        json: {
          hours: 24,
          site: null,
          sites: ["HQ-BKK"],
          generatedAt: "2026-12-28T03:10:00Z",
          internet: { totalEvents: 1200, passedEvents: 1180, allowedEvents: 1180, blockedEvents: 20, otherActionEvents: 0, activeAlerts: 1, status: "Healthy" },
          firewalls: [{ id: "fw1", name: "OPNsense-HQ", kind: "OPNsense", events: 1200, passed: 1180, allowed: 1180, blocked: 20, status: "Healthy" }],
          sources: [{ id: "traefik", label: "Traefik", subtitle: "2 routes", metricKind: "observations", events: 400, errors: 0, warnings: 0, avgLatencyMs: 12, objects: 2, status: "Healthy", targetView: "traffic-trace", targetSection: "" }],
          totals: { assets: 10, healthyAssets: 10, problemAssets: 0, services: 4 },
        },
      });
    }
    if (path === "/api/v1/overview/connections" || path === "/api/v1/overview/connections/opnsense") {
      return route.fulfill({
        json: {
          total: 200,
          unknown: 0,
          geoIpConfigured: true,
          maxMindAttribution: false,
          dbIpAttribution: false,
          countries: [{ country: "US", count: 140 }, { country: "TH", count: 60 }],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc/dashboard/noc-dashboard");
  await expect(page.getByRole("heading", { name: "Ingress traffic flow" })).toBeVisible();
  const livePills = page.locator(".noc-live-pill");
  await expect(livePills.first()).toBeVisible();
  await expect.poll(() => livePills.count()).toBeGreaterThanOrEqual(5);
});
