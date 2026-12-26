import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3102";
test.use({ baseURL });

async function setupTrafficMocks(
  page: Page,
  options: {
    role: "Admin" | "Operator";
    onBind?: (payload: { integrationId: string; assetId: string; backendAddress: string }) => void;
    onDelete?: (id: string) => void;
    onAdminEndpointCalled?: (path: string) => void;
  },
) {
  let bindings = [
    { id: "bind-1", integrationId: "int-hq", assetId: "asset-hq-1", backendAddress: "10.0.0.10:8080" },
  ];

  const assetsBySite: Record<string, { id: string; name: string; site: string; environment: string; status: string; lastSeen: string; demo: boolean; tags: string[] }[]> = {
    HQ: [
      { id: "asset-hq-1", name: "shop-app-01", site: "HQ", environment: "prod", status: "Healthy", lastSeen: "2026-12-26T15:59:00Z", demo: false, tags: [] },
      { id: "asset-hq-2", name: "checkout-app-02", site: "HQ", environment: "prod", status: "Healthy", lastSeen: "2026-12-26T15:59:00Z", demo: false, tags: [] },
    ],
    DR: [
      { id: "asset-dr-1", name: "dr-api-01", site: "DR", environment: "dr", status: "Healthy", lastSeen: "2026-12-26T15:59:00Z", demo: false, tags: [] },
    ],
  };

  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;

    if (path === "/api/v1/auth/me") {
      await route.fulfill({ json: { username: options.role.toLowerCase(), role: options.role } });
      return;
    }
    if (path === "/api/v1/auth/csrf") {
      await route.fulfill({ json: { token: "test-csrf" } });
      return;
    }
    if (path === "/api/v1/setup/wizard") {
      await route.fulfill({ json: { needsSetup: false } });
      return;
    }
    if (path === "/api/v1/overview") {
      await route.fulfill({ json: { demo: false } });
      return;
    }
    if (path === "/api/v1/integrations") {
      options.onAdminEndpointCalled?.(path);
      await route.fulfill({
        json: [
          { id: "int-hq", name: "Traefik HQ", source: "traefik", instance: "hq-1", site: "HQ", environment: "prod", demo: false },
          { id: "int-dr", name: "Traefik DR", source: "traefik", instance: "dr-1", site: "DR", environment: "dr", demo: false },
          { id: "int-zbx", name: "Zabbix HQ", source: "zabbix", instance: "zbx-1", site: "HQ", environment: "prod", demo: false },
        ],
      });
      return;
    }
    if (path === "/api/v1/traffic-bindings") {
      options.onAdminEndpointCalled?.(path);
      if (req.method() === "POST") {
        const body = req.postDataJSON() as { integrationId: string; assetId: string; backendAddress: string };
        options.onBind?.(body);
        const created = { id: "bind-new", ...body };
        bindings = [...bindings, created];
        await route.fulfill({ json: created });
        return;
      }
      await route.fulfill({ json: bindings });
      return;
    }
    const delMatch = path.match(/^\/api\/v1\/traffic-bindings\/([^/]+)$/);
    if (delMatch && req.method() === "DELETE") {
      options.onDelete?.(delMatch[1]);
      bindings = bindings.filter(b => b.id !== delMatch[1]);
      await route.fulfill({ status: 204 });
      return;
    }
    if (path === "/api/v1/assets") {
      const site = url.searchParams.get("site") || "";
      const q = (url.searchParams.get("q") || "").toLowerCase();
      const pageNum = Number(url.searchParams.get("page") || "1");
      const all = (site ? assetsBySite[site] ?? [] : Object.values(assetsBySite).flat()).filter(a =>
        !q || a.name.toLowerCase().includes(q),
      );
      const pageSize = 1;
      const items = all.slice((pageNum - 1) * pageSize, pageNum * pageSize);
      await route.fulfill({ json: { items, total: all.length, page: pageNum, pageSize } });
      return;
    }
    if (path === "/api/v1/assets/asset-hq-1") {
      await route.fulfill({
        json: {
          asset: assetsBySite.HQ[0],
          status: "Healthy",
          identities: [],
          alerts: [],
          incidents: [],
          metrics: [],
        },
      });
      return;
    }
    if (path === "/api/v1/investigation/ip") {
      await route.fulfill({
        json: {
          ip: url.searchParams.get("ip") || "198.51.100.10",
          maxMindAttribution: false,
          dbIpAttribution: false,
          limit: 50,
          items: [],
          counts: [],
        },
      });
      return;
    }
    if (path === "/api/v1/traffic-trace") {
      await route.fulfill({
        json: {
          traces: [
            {
              integrationId: "int-hq",
              id: "tr-1",
              requestId: "req-ok-1",
              occurredAt: "2026-12-26T15:00:00Z",
              clientIp: "198.51.100.10",
              host: "shop.example",
              router: "shop-router",
              service: "shop-svc",
              backendAddress: "10.0.0.10:8080",
              status: 200,
              durationMs: 18.4,
            },
            {
              integrationId: "int-hq",
              id: "tr-2",
              requestId: "req-err-2",
              occurredAt: "2026-12-26T15:05:00Z",
              clientIp: "198.51.100.99",
              host: "api.example",
              router: "api-router",
              service: "api-svc",
              backendAddress: "10.0.0.50:9000",
              status: 502,
              durationMs: 245.1,
            },
          ],
          proxies: [
            {
              requestId: "req-ok-1",
              occurredAt: "2026-12-26T15:00:02Z",
              receivedAt: "2026-12-26T15:00:03Z",
              firewall: "fw-hq",
              sourceIp: "198.51.100.10",
              frontend: "https",
              backend: "shop-be",
              backendServer: "app1",
              httpStatus: 200,
            },
          ],
          bindings,
          assets: [{ id: "asset-hq-1", name: "shop-app-01", site: "HQ" }],
          applications: [
            { assetId: "asset-hq-1", requestId: "req-ok-1", occurredAt: "2026-12-26T15:00:01Z", status: 200 },
          ],
        },
      });
      return;
    }
    await route.fulfill({ json: {} });
  });
}

test("lets Admin bind backends via site-scoped paginated asset picker and inspect hop-by-hop traces", async ({ page }) => {
  const submitted: { integrationId: string; assetId: string; backendAddress: string }[] = [];
  const deleted: string[] = [];

  await setupTrafficMocks(page, {
    role: "Admin",
    onBind: payload => submitted.push(payload),
    onDelete: id => deleted.push(id),
  });

  await page.goto("/?view=traffic-trace");
  await expect(page.getByRole("heading", { name: "Traffic Trace", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Backend to Asset bindings" })).toBeVisible();

  // Paginate HQ assets to page 2 and select checkout-app-02 without typing a UUID.
  await page.getByRole("button", { name: "Next assets" }).click();
  await page.getByLabel("Target asset").selectOption("asset-hq-2");
  await page.getByLabel("Backend address").fill("10.0.0.20:8080");
  await page.getByRole("button", { name: "Bind backend" }).click();
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0]).toEqual({
    integrationId: "int-hq",
    assetId: "asset-hq-2",
    backendAddress: "10.0.0.20:8080",
  });

  // Switching to Traefik DR updates asset options to DR site.
  await page.getByLabel("Traefik integration").selectOption("int-dr");
  await expect(page.getByLabel("Target asset").locator('option[value="asset-dr-1"]')).toHaveCount(1);

  // Remove existing binding.
  await page.getByRole("button", { name: "Remove" }).first().click();
  await expect.poll(() => deleted.length).toBe(1);
  expect(deleted[0]).toBe("bind-1");

  // Filter trace list to HTTP 4xx / 5xx and back.
  await page.getByRole("button", { name: "HTTP 4xx / 5xx" }).click();
  await expect(page.getByText("api.example")).toBeVisible();
  await expect(page.getByText("shop.example")).toHaveCount(0);
  await page.getByRole("button", { name: "All requests" }).click();

  // Expand hop-by-hop trace for req-ok-1.
  await page.getByRole("button", { name: "View", exact: true }).first().click();
  await expect(page.getByText(/1\. Request.*req-ok-1/)).toBeVisible();
  await expect(page.getByText(/fw-hq → 198\.51\.100\.10 → https → shop-be → app1/)).toBeVisible();

  // Clicking Client IP navigates directly to IP Investigation.
  await page.getByRole("button", { name: "198.51.100.10", exact: true }).click();
  await expect(page.getByRole("heading", { name: "IP Investigation", exact: true })).toBeVisible();
});

test("keeps Admin-only bindings hidden and unrequested for Operator role", async ({ page }) => {
  const adminCalls: string[] = [];
  await setupTrafficMocks(page, {
    role: "Operator",
    onAdminEndpointCalled: path => adminCalls.push(path),
  });

  await page.goto("/?view=traffic-trace");
  await expect(page.getByRole("heading", { name: "Traffic Trace", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Backend to Asset bindings" })).toHaveCount(0);
  expect(adminCalls).toHaveLength(0);

  // Clicking bound asset navigates to Asset Detail.
  await page.getByRole("button", { name: "shop-app-01", exact: true }).click();
  await expect(page.getByRole("heading", { name: "shop-app-01", exact: true })).toBeVisible();
});
