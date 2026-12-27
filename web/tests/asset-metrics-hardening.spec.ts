import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3101";
test.use({ baseURL });

async function mockBaseApi(
  page: Page,
  overrides: {
    assetMetrics?: { occurredAt: string; cpu?: number | null; ram?: number | null; disk?: number | null; networkBps?: number | null }[];
    analysisResult?: string;
  } = {},
) {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") {
      await route.fulfill({ json: { username: "operator", role: "Operator" } });
      return;
    }
    if (path === "/api/v1/overview") {
      await route.fulfill({
        json: {
          now: "2026-12-26T16:00:00Z",
          freshness: "2026-12-26T15:45:00Z",
          hours: 24,
          active: 0,
          assets: 1,
          availability: 100,
          security: 0,
          openIncidents: 1,
          demo: false,
          severity: [],
          states: [],
          trend: [],
          top: [],
          recentIncidents: [],
          integrations: [],
          ai: { calls: 0, cost: 0 },
        },
      });
      return;
    }
    if (path === "/api/v1/overview/layout") {
      await route.fulfill({ json: null });
      return;
    }
    if (path === "/api/v1/overview/connections") {
      await route.fulfill({
        json: { countries: [], total: 0, unknown: 0, geoIpConfigured: false, maxMindAttribution: false, dbIpAttribution: false },
      });
      return;
    }
    if (path === "/api/v1/assets/asset-1") {
      await route.fulfill({
        json: {
          asset: {
            id: "asset-1",
            name: "core-sw-01",
            site: "HQ",
            environment: "prod",
            group: "Network",
            tags: ["core"],
            status: "Healthy",
            statusAt: "2026-12-26T15:59:00Z",
            lastSeen: "2026-12-26T15:59:00Z",
            demo: false,
          },
          status: "Healthy",
          identities: [],
          alerts: [],
          incidents: [],
          metrics: overrides.assetMetrics ?? [],
        },
      });
      return;
    }
    if (path === "/api/v1/incidents/inc-1") {
      await route.fulfill({
        json: {
          incident: {
            id: "inc-1",
            title: "Malformed AI analysis test",
            status: "Open",
            priority: 3,
            openedAt: "2026-12-26T15:00:00Z",
            demo: false,
          },
          alerts: [],
          assets: [],
          activity: [],
          services: [],
          checklistSteps: [],
          analysis: {
            id: "an-1",
            state: "Completed",
            model: "test-model",
            result: overrides.analysisResult ?? "{broken-json",
          },
        },
      });
      return;
    }
    if (path === "/api/v1/incidents/inc-1/evidence") {
      await route.fulfill({ json: [] });
      return;
    }
    if (path === "/api/v1/ai") {
      await route.fulfill({ json: { state: "Disabled", available: false } });
      return;
    }
    if (path === "/api/v1/assets" || path === "/api/v1/alerts" || path === "/api/v1/incidents") {
      await route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } });
      return;
    }
    await route.fulfill({ json: [] });
  });
}

test("renders AssetDetail historical metric charts and table toggle cleanly", async ({ page }) => {
  await mockBaseApi(page, {
    assetMetrics: [
      { occurredAt: "2026-12-26T15:30:00Z", cpu: 44.2, ram: 68.5, disk: 51.0, networkBps: 125_000_000 },
      { occurredAt: "2026-12-26T15:15:00Z", cpu: 38.0, ram: 65.1, disk: 51.0, networkBps: 98_000_000 },
      { occurredAt: "2026-12-26T15:00:00Z", cpu: 31.5, ram: 64.0, disk: 50.8, networkBps: 84_000_000 },
    ],
  });

  await page.goto("/?view=asset&id=asset-1");
  await expect(page.getByRole("heading", { name: "core-sw-01", exact: true })).toBeVisible();
  await expect(page.getByText("3 samples")).toBeVisible();
  await expect(page.getByRole("img", { name: /Asset CPU, RAM and disk utilization history/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /Asset network throughput history/ })).toBeVisible();

  await page.getByRole("button", { name: "Table", exact: true }).click();
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(4);
  await page.getByRole("button", { name: "Charts", exact: true }).click();
  await expect(page.getByRole("img", { name: /Asset CPU, RAM and disk utilization history/ })).toBeVisible();
});

test("handles malformed AI analysis JSON safely without crashing IncidentDetail", async ({ page }) => {
  await mockBaseApi(page, { analysisResult: "{not valid json" });

  await page.goto("/?view=incident&id=inc-1");
  await expect(page.getByRole("heading", { name: "Malformed AI analysis test", exact: true })).toBeVisible();
  await expect(page.getByText("AI analysis output could not be formatted.")).toBeVisible();
});

test("shows Time range selector only on time-scoped views and preserves NOC sidebar open groups", async ({ page }) => {
  await mockBaseApi(page);

  const toolbarRange = page.locator(".toolbar").getByLabel("Time range", { exact: true });
  await page.goto("/");
  await expect(toolbarRange).toBeVisible();

  await page.getByRole("button", { name: "Incidents", exact: true }).click();
  await expect(toolbarRange).toHaveCount(0);

  await page.getByRole("button", { name: "Alerts", exact: true }).click();
  await expect(toolbarRange).toBeVisible();

  await page.goto("/noc/network/network-devices");
  const nocNav = page.getByRole("navigation", { name: "NOC navigation" });
  const networkDetails = nocNav.locator("details", { has: page.locator("summary", { hasText: /^Network$/ }) });
  const servicesDetails = nocNav.locator("details", { has: page.locator("summary", { hasText: /^Services$/ }) });

  await expect(networkDetails).toHaveAttribute("open", "");
  await servicesDetails.locator("summary").click();
  await expect(servicesDetails).toHaveAttribute("open", "");
  await expect(networkDetails).toHaveAttribute("open", "");

  await servicesDetails.getByRole("link", { name: "Service Overview", exact: true }).click();
  await expect(servicesDetails).toHaveAttribute("open", "");
  await expect(networkDetails).toHaveAttribute("open", "");
});
