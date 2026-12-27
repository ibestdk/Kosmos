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
      const site = url.searchParams.get("site") || null;
      if (site === "DR-CNX") {
        return route.fulfill({
          json: {
            hours: 24,
            site: "DR-CNX",
            sites: ["HQ-BKK", "DR-CNX"],
            generatedAt: "2026-12-28T01:00:00Z",
            coverage: {
              mode: "full-window-aggregate",
              hopSemantics: "per-hop-observations",
              windowHours: 24,
              siteScope: "site-partial",
              firewallScope: "unavailable",
              haproxyScope: "unavailable",
              traefikScope: "site",
              unassignedFirewallObservations: 420,
              unassignedHaproxyObservations: 80,
              unassignedTraefikObservations: 0,
            },
            internet: { totalEvents: 0, passedEvents: 0, allowedEvents: 0, blockedEvents: 0, otherActionEvents: 0, proxyObservations: 190, activeAlerts: 0, status: "Healthy" },
            firewalls: [
              { id: "fw:edge", name: "Unassigned Edge FW", kind: "Site scope unavailable", events: 0, passed: 0, allowed: 0, blocked: 0, otherAction: 0, scope: "unavailable", status: "Idle" },
            ],
            sources: [
              { id: "traefik", label: "Traefik", subtitle: "2 routed services", metricKind: "observations", scope: "site", events: 190, errors: 0, warnings: 1, avgLatencyMs: 11.2, objects: 2, status: "Warning", targetView: "traffic-trace", targetSection: "" },
              { id: "npm", label: "NPM", subtitle: "Nginx Proxy Manager", metricKind: "inventory", scope: "site", events: 0, errors: 0, warnings: 0, avgLatencyMs: null, objects: 2, status: "Healthy", targetView: "operations", targetSection: "Service health" },
              { id: "k3s", label: "K3s Ingress Cluster", subtitle: "4 cluster objects", metricKind: "inventory", scope: "site", events: 0, errors: 0, warnings: 0, avgLatencyMs: null, objects: 4, status: "Healthy", targetView: "noc-containers", targetSection: "ingress" },
              { id: "haproxy", label: "HAProxy / LB", subtitle: "Load Balancers", metricKind: "observations", scope: "unavailable", events: 0, errors: 0, warnings: 0, avgLatencyMs: null, objects: 0, status: "Idle", targetView: "firewall", targetSection: "HAProxy" },
              { id: "other", label: "Other Sources", subtitle: "2 services · 1 DNS · 0 DB", metricKind: "inventory", scope: "site", events: 0, errors: 0, warnings: 0, avgLatencyMs: null, objects: 3, status: "Healthy", targetView: "service-dependency-map", targetSection: "" },
            ],
            totals: { assets: 4, healthyAssets: 4, problemAssets: 0, services: 2 },
          },
        });
      }
      return route.fulfill({
        json: {
          hours: 24,
          site,
          sites: ["HQ-BKK", "DR-CNX"],
          generatedAt: "2026-12-28T01:00:00Z",
          coverage: {
            mode: "full-window-aggregate",
            hopSemantics: "per-hop-observations",
            windowHours: 24,
            siteScope: site ? "site" : "deployment",
            firewallScope: site ? "site" : "deployment",
            haproxyScope: site ? "site" : "deployment",
            traefikScope: site ? "site" : "deployment",
            unassignedFirewallObservations: 0,
            unassignedHaproxyObservations: 0,
            unassignedTraefikObservations: 0,
          },
          internet: { totalEvents: 12450, passedEvents: 12300, allowedEvents: 12300, blockedEvents: 110, otherActionEvents: 40, proxyObservations: 1940, activeAlerts: 1, status: "Warning" },
          firewalls: [
            { id: "fw:opnsense-hq", name: "opnsense-hq", kind: "OPNsense / Gateway", events: 12450, passed: 12300, blocked: 110, allowed: 12300, otherAction: 40, scope: "site", status: "Healthy" },
          ],
          sources: [
            { id: "traefik", label: "Traefik", subtitle: "4 routed services", metricKind: "observations", scope: "site", events: 1420, errors: 2, warnings: 3, avgLatencyMs: 18.4, objects: 4, status: "Degraded", targetView: "traffic-trace", targetSection: "" },
            { id: "npm", label: "NPM", subtitle: "Nginx Proxy Manager", metricKind: "inventory", scope: "site", events: 0, errors: 0, warnings: 0, avgLatencyMs: null, objects: 6, status: "Healthy", targetView: "operations", targetSection: "Service health" },
            { id: "k3s", label: "K3s Ingress Cluster", subtitle: "12 cluster objects", metricKind: "inventory", scope: "site", events: 0, errors: 1, warnings: 0, avgLatencyMs: null, objects: 12, status: "Degraded", targetView: "noc-containers", targetSection: "ingress" },
            { id: "haproxy", label: "HAProxy / LB", subtitle: "3 backend bindings", metricKind: "observations", scope: "site", events: 520, errors: 4, warnings: 9, avgLatencyMs: 14.1, objects: 3, status: "Degraded", targetView: "firewall", targetSection: "HAProxy" },
            { id: "other", label: "Other Sources", subtitle: "5 services · 2 DNS · 1 DB", metricKind: "inventory", scope: "site", events: 0, errors: 0, warnings: 0, avgLatencyMs: null, objects: 8, status: "Healthy", targetView: "service-dependency-map", targetSection: "" },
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
  await expect(svg).toContainText("12.4k fw obs");
  await expect(svg).toContainText("4 5xx");
  await expect(svg).toContainText("6 objects");
  await expect(page.getByText("Per-hop observations")).toBeVisible();
  await expect(svg.locator("animateMotion").first()).toBeAttached();

  // Switch to DR-CNX site where firewall/HAProxy have unassigned deployment-wide telemetry
  await page.getByLabel("Filter ingress flow by site").selectOption("DR-CNX");
  await expect(svg).toContainText("Site FW N/A");
  await expect(page.getByText(/Site scope excludes 500 unassigned deployment-wide obs/)).toBeVisible();
  await page.getByLabel("Filter ingress flow by site").selectOption("");

  // Pause & Play animation toggle
  await page.getByRole("button", { name: "Pause traffic animation" }).click();
  await expect(page.locator(".noc-flow-shell")).toHaveClass(/is-paused/);
  await page.getByRole("button", { name: "Play traffic animation" }).click();
  await expect(page.locator(".noc-flow-shell")).not.toHaveClass(/is-paused/);

  // Click Traefik node -> drills down to Traffic Trace
  await svg.getByRole("button", { name: /Traefik:/ }).click();
  await expect(page.getByRole("heading", { name: /Traffic Trace/i })).toBeVisible();
});
