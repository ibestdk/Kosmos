import { expect, test, type Page } from "@playwright/test";

const BASE_URL = (process.env.KOSMOS_URL || "http://127.0.0.1:8080").replace(/\/$/, "");

async function setupMockApi(page: Page) {
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (path.endsWith("/auth/me")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          username: "noc-lead",
          role: "Admin",
          mfaEnabled: true,
          providers: [],
        }),
      });
    }

    if (path.endsWith("/overview")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          now: "2026-12-28T06:00:00Z",
          freshness: "2026-12-28T05:30:00Z",
          hours: 24,
          active: 14,
          assets: 42,
          availability: 98.4,
          security: 6,
          openIncidents: 2,
          latestReceived: "2026-12-28T05:59:30Z",
          severity: [
            { severity: 4, count: 2 },
            { severity: 3, count: 4 },
            { severity: 2, count: 5 },
            { severity: 1, count: 3 },
          ],
          states: [
            { status: "Healthy", count: 39 },
            { status: "Problem", count: 2 },
            { status: "Stale", count: 1 },
          ],
          trend: [{ date: "2026-12-28T00:00:00Z", hour: 5, count: 14 }],
          top: [{ id: "a1", name: "core-rtr-bkk-01", count: 6 }],
          recentIncidents: [],
          integrations: [],
          ai: { calls: 4, cost: 0.012 },
        }),
      });
    }

    if (path.endsWith("/overview/layout")) {
      if (route.request().method() === "PUT") {
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: "null" });
    }

    if (path.endsWith("/overview/connections/opnsense")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          total: 2302715,
          unknown: 1200,
          unique: 25112,
          geoRulesConfigured: true,
          mappedAddressLimit: 1000,
          geoIpConfigured: true,
          maxMindAttribution: false,
          dbIpAttribution: true,
          countries: [
            { country: "US", count: 1022514 },
            { country: "BR", count: 297984 },
            { country: "DE", count: 184220 },
            { country: "TH", count: 92400 },
          ],
          ports: [
            { port: 443, count: 1394344 },
            { port: 5355, count: 52943 },
            { port: 5353, count: 49637 },
            { port: 80, count: 28534 },
            { port: 22, count: 9212 },
          ],
          hosts: [
            { key: "103.224.86.58", count: 1201701, country: "TH" },
            { key: "172.16.210.10", count: 192357, country: null },
            { key: "103.224.86.57", count: 63897, country: "TH" },
          ],
        }),
      });
    }

    if (path.endsWith("/overview/connections")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          total: 12040,
          unknown: 120,
          geoIpConfigured: true,
          maxMindAttribution: false,
          dbIpAttribution: true,
          countries: [
            { country: "US", count: 5400 },
            { country: "DE", count: 3100 },
            { country: "SG", count: 2200 },
            { country: "TH", count: 1220 },
          ],
        }),
      });
    }

    if (path.endsWith("/overview/graphs/summary")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          hours: 24,
          generatedAt: "2026-12-28T06:00:00Z",
          operate: true,
          timeline: [
            { id: "alert:1", at: "2026-12-28T05:55:00Z", kind: "alert", severity: 4, title: "Core BGP session flap", subtitle: "zabbix · BKK-DC1", status: "Active" },
            { id: "incident:2", at: "2026-12-28T05:40:00Z", kind: "incident", severity: 3, title: "Edge firewall DDoS spike", subtitle: "Incident · Open", status: "Open" },
          ],
          usageTimeline: [
            { bucket: "2026-12-28T03:00:00Z", cpu: 34.2, ram: 58.1, disk: 46.0, networkMbps: 420.5 },
            { bucket: "2026-12-28T04:00:00Z", cpu: 41.8, ram: 61.4, disk: 46.2, networkMbps: 512.0 },
            { bucket: "2026-12-28T05:00:00Z", cpu: 38.5, ram: 60.2, disk: 46.4, networkMbps: 488.3 },
          ],
          siteBars: [
            { site: "BKK-DC1", activeAlerts: 8, problemAssets: 2, healthyAssets: 24, totalAssets: 26 },
            { site: "CNX-Edge", activeAlerts: 3, problemAssets: 0, healthyAssets: 12, totalAssets: 12 },
          ],
          latencyTrend: [
            { bucket: "2026-12-28T03:00:00Z", avgLatencyMs: 14.2, p95LatencyMs: 28.4, packetLossPct: 0.1 },
            { bucket: "2026-12-28T04:00:00Z", avgLatencyMs: 18.9, p95LatencyMs: 41.2, packetLossPct: 0.4 },
            { bucket: "2026-12-28T05:00:00Z", avgLatencyMs: 12.6, p95LatencyMs: 24.0, packetLossPct: 0.0 },
          ],
          severityPie: [
            { severity: 4, count: 2 },
            { severity: 3, count: 5 },
            { severity: 2, count: 7 },
            { severity: 1, count: 4 },
          ],
          areaTraffic: [
            { bucket: "2026-12-28T03:00:00Z", passed: 14000, blocked: 3200, suricata: 180, haproxy: 8400 },
            { bucket: "2026-12-28T04:00:00Z", passed: 16200, blocked: 4900, suricata: 240, haproxy: 9100 },
            { bucket: "2026-12-28T05:00:00Z", passed: 15100, blocked: 3600, suricata: 150, haproxy: 8800 },
          ],
          neuralTopology: {
            layers: ["Edge & Gateways", "Services & Sites", "Monitored Assets", "Alert Signals"],
            nodes: [
              { id: "gw:opnsense-01", layer: 0, label: "opnsense-01", sublabel: "2.3M ev", status: "healthy", weight: 2302715 },
              { id: "svc:core-api", layer: 1, label: "Core API", sublabel: "BKK-DC1", status: "healthy", weight: 2 },
              { id: "asset:rtr-01", layer: 2, label: "core-rtr-bkk-01", sublabel: "BKK-DC1", status: "problem", weight: 1 },
              { id: "sig:critical", layer: 3, label: "Critical", sublabel: "2 alerts", status: "problem", weight: 2 },
            ],
            edges: [
              { from: "gw:opnsense-01", to: "svc:core-api", tone: "active", strength: 0.85 },
              { from: "svc:core-api", to: "asset:rtr-01", tone: "critical", strength: 0.9 },
              { from: "asset:rtr-01", to: "sig:critical", tone: "critical", strength: 0.9 },
            ],
          },
          postureRadar: [
            { label: "Asset Health", score: 92.8 },
            { label: "Service SLA", score: 99.2 },
            { label: "Alert Hygiene", score: 78.0 },
            { label: "Link Quality", score: 96.4 },
            { label: "Probe Health", score: 100.0 },
            { label: "Pipelines", score: 95.0 },
          ],
          slaGauge: {
            assetHealthPct: 92.8,
            serviceSlaPct: 99.2,
            healthyAssets: 39,
            totalAssets: 42,
            enabledProbes: 12,
            upProbes: 12,
            activeCriticalHigh: 6,
          },
          treemap: [
            { id: "tm-0", label: "Firewall · Passed", category: "Firewall", value: 1500000 },
            { id: "tm-1", label: "Firewall · Blocked", category: "Firewall", value: 640000 },
            { id: "tm-2", label: "BKK-DC1 · wazuh", category: "wazuh", value: 120000 },
          ],
        }),
      });
    }

    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [], total: 0 }) });
  });
}

test("v0.24.0: zero-flicker WorldMap drag while animated, redesigned OPNsense insight cards, visual Widget Picker Modal, and Graph & Neural Network widgets", async ({ page }) => {
  await setupMockApi(page);
  await page.goto(`${BASE_URL}/noc`);

  const mapArticle = page.getByRole("article", { name: "Connection origins" });
  await expect(mapArticle).toBeVisible();

  // 1. Switch to OPNsense and verify redesigned summary cards (Unique source IPs, Top destination ports, Top destination hosts)
  await mapArticle.getByRole("button", { name: "OPNsense", exact: true }).click();
  const insights = mapArticle.getByLabel("OPNsense connection summary");
  await expect(insights).toBeVisible();
  await expect(insights.getByText("25,112")).toBeVisible();
  await expect(insights.getByText("HTTPS")).toBeVisible();
  await expect(insights.getByText("LLMNR")).toBeVisible();
  await expect(insights.getByText("mDNS")).toBeVisible();
  await expect(insights.getByText("103.224.86.58")).toBeVisible();
  await expect(insights.getByRole("button", { name: "Investigate 103.224.86.58" })).toBeVisible();

  // 2. Zoom in and drag the WorldMap WHILE arc animation is actively playing -> verify canvas stays non-blank (zero flicker)
  await mapArticle.getByRole("button", { name: "Zoom in map" }).click();
  await expect(mapArticle.getByText("140%")).toBeVisible();
  const canvas = mapArticle.locator("canvas.origin-canvas");
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.down();
  for (let step = 1; step <= 6; step++) {
    await page.mouse.move(box.x + box.width * 0.5 - step * 12, box.y + box.height * 0.5 - step * 5);
    const hasPixels = await canvas.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext("2d");
      if (!ctx || el.width === 0 || el.height === 0) return false;
      const sample = ctx.getImageData(Math.floor(el.width / 2) - 20, Math.floor(el.height / 2) - 20, 40, 40).data;
      for (let i = 3; i < sample.length; i += 4) {
        if (sample[i] > 0) return true;
      }
      return false;
    });
    expect(hasPixels).toBe(true);
  }
  await page.mouse.up();

  // 3. Open Visual Widget Picker Modal, verify SVG preview cards & category filtering, and add Graph + Neural Network widgets
  await page.getByRole("button", { name: "Customize dashboard" }).click();
  await page.getByRole("button", { name: /^Add widget/ }).click();
  const dialog = page.getByRole("dialog", { name: "Add dashboard widget" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".wpm-thumb-svg").first()).toBeVisible();

  await dialog.getByRole("tab", { name: /^Graphs & Diagrams/ }).click();
  await expect(dialog.getByText("Neural network topology diagram")).toBeVisible();
  await expect(dialog.getByText("Event timeline")).toBeVisible();
  await expect(dialog.getByText("Resource usage timeline")).toBeVisible();
  await expect(dialog.getByText("Alert severity share (Pie chart)")).toBeVisible();

  // Add multiple graph widgets directly from the visual modal
  await dialog.getByRole("button", { name: "Add Neural network topology diagram", exact: true }).click();
  await dialog.getByRole("button", { name: "Add Alert severity share (Pie chart)", exact: true }).click();
  await dialog.getByRole("button", { name: "Add Resource usage timeline", exact: true }).click();
  await dialog.getByRole("button", { name: "Add NOC/SOC posture (Radar chart)", exact: true }).click();
  await dialog.getByRole("button", { name: "Add Fleet availability & SLA (Gauge)", exact: true }).click();

  // Search filter inside modal
  await dialog.getByRole("searchbox", { name: "Search widgets" }).fill("treemap");
  await expect(dialog.getByRole("button", { name: "Add Event concentration (Treemap)", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Add Event concentration (Treemap)", exact: true }).click();
  await dialog.getByRole("button", { name: "Done", exact: true }).click();

  // 4. Verify the newly placed Graph & Diagram widgets render live SVG graphics cleanly
  await expect(page.getByRole("img", { name: "Neural network service topology diagram" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Alert severity pie chart" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Resource usage timeline graph" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Operational posture radar chart" })).toBeVisible();
  await expect(page.getByLabel("Fleet availability and SLA gauges")).toBeVisible();
  await expect(page.getByRole("img", { name: "Event concentration treemap" })).toBeVisible();
});
