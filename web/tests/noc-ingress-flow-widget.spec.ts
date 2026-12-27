import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3120";
test.use({ baseURL });

test("NOC Dashboard renders animated Ingress Traffic Flow widget (Internet -> Firewall -> Traefik/NPM/K3s/HAProxy/Other)", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 1, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/overview/layout") return route.fulfill({ json: null });
    if (path === "/api/v1/overview") {
      return route.fulfill({
        json: {
          now: "2026-12-28T01:00:00Z",
          freshness: "2026-12-28T00:45:00Z",
          hours: 24,
          active: 1,
          assets: 8,
          availability: 99.98,
          security: 0,
          openIncidents: 0,
          latestReceived: "2026-12-28T00:59:00Z",
          severity: [{ severity: 2, count: 1 }],
          states: [{ status: "Healthy", count: 8 }],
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
          sites: ["HQ-BKK", "DR-CNX"],
          generatedAt: "2026-12-28T01:00:00Z",
          internet: { totalEvents: 4820, allowedEvents: 4710, blockedEvents: 110, activeAlerts: 1, status: "Healthy" },
          firewalls: [
            { id: "fw:opnsense-hq", name: "opnsense-hq", kind: "OPNsense / Gateway", events: 3400, blocked: 110, allowed: 3290, status: "Healthy" },
          ],
          sources: [
            { id: "traefik", label: "Traefik", subtitle: "4 routed services", events: 1420, errors: 0, warnings: 3, avgLatencyMs: 18.4, objects: 4, status: "Healthy", targetView: "traffic-trace", targetSection: "" },
            { id: "npm", label: "NPM", subtitle: "Nginx Proxy Manager", events: 6, errors: 0, warnings: 0, avgLatencyMs: null, objects: 6, status: "Healthy", targetView: "operations", targetSection: "Service health" },
            { id: "k3s", label: "K3s Ingress Cluster", subtitle: "12 cluster objects", events: 12, errors: 1, warnings: 0, avgLatencyMs: null, objects: 12, status: "Degraded", targetView: "noc-containers", targetSection: "ingress" },
            { id: "haproxy", label: "HAProxy / LB", subtitle: "3 backend bindings", events: 520, errors: 0, warnings: 0, avgLatencyMs: null, objects: 3, status: "Healthy", targetView: "firewall", targetSection: "HAProxy" },
            { id: "other", label: "Other Sources", subtitle: "5 services · 2 DNS · 1 DB", events: 8, errors: 0, warnings: 0, avgLatencyMs: null, objects: 8, status: "Healthy", targetView: "service-dependency-map", targetSection: "" },
          ],
          totals: { assets: 8, healthyAssets: 8, problemAssets: 0, services: 5 },
        },
      });
    }
    if (path === "/api/v1/traffic-trace") return route.fulfill({ json: { traces: [] } });
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc/dashboard/noc-dashboard");
  await expect(page.getByRole("heading", { name: "NOC Dashboard" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ingress traffic flow" })).toBeVisible();
  const svg = page.locator("svg.noc-flow-svg");
  await expect(svg).toBeVisible();
  await expect(svg).toContainText("Internet");
  await expect(svg).toContainText("opnsense-hq");
  await expect(svg).toContainText("Traefik");
  await expect(svg).toContainText("NPM");
  await expect(svg).toContainText("K3s Ingress Cluster");
  await expect(svg).toContainText("HAProxy / LB");
  await expect(svg).toContainText("Other Sources");
  await expect(svg.locator("animateMotion").first()).toBeAttached();

  // Pause & Play animation toggle
  await page.getByRole("button", { name: "Pause traffic animation" }).click();
  await expect(page.locator(".noc-flow-shell")).toHaveClass(/is-paused/);
  await page.getByRole("button", { name: "Play traffic animation" }).click();
  await expect(page.locator(".noc-flow-shell")).not.toHaveClass(/is-paused/);

  // Click Traefik node -> drills down to Traffic Trace
  await svg.getByRole("button", { name: /Traefik:/ }).click();
  await expect(page.getByRole("heading", { name: /Traffic Trace/i })).toBeVisible();
});
