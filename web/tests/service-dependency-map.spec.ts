import { expect, test, type Page } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3100";
test.use({ baseURL });

type MockService = {
  service: {
    id: string;
    name: string;
    site: string;
    owner?: string;
    target: number;
    status: string;
    availability: number | null;
    observed: number;
    expected: number;
    burnHour: number | null;
    burnSixHours: number | null;
    atRisk: boolean;
    targetMissed: boolean;
  };
  dependencies: { id: string; name: string; status: string; statusAt: string }[];
  serviceDependencies?: string[];
};

async function setupApiMocks(
  page: Page,
  options: {
    role: "Admin" | "Operator" | "Viewer";
    services: MockService[];
    sites?: { name: string; environment: string }[];
    serviceBindings?: Record<string, { firewall: string; backend: string }[]>;
    failBindingsFor?: string[];
    onBindingsCalled?: (serviceId: string) => void;
    impactBackends?: Record<string, { firewall: string; backend: string }[]>;
    onImpactCalled?: (serviceId: string) => void;
    onSitesCalled?: () => void;
  },
) {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") {
      await route.fulfill({ json: { username: options.role.toLowerCase(), role: options.role } });
      return;
    }
    if (path === "/api/v1/setup/wizard") {
      await route.fulfill({ json: { needsSetup: false } });
      return;
    }
    if (path === "/api/v1/overview") {
      await route.fulfill({
        json: {
          now: "2026-12-26T16:00:00Z",
          freshness: "2026-12-26T15:45:00Z",
          hours: 24,
          active: 0,
          assets: 3,
          availability: 100,
          security: 0,
          openIncidents: 0,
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
    if (path === "/api/v1/operations/services") {
      await route.fulfill({ json: options.services });
      return;
    }
    if (path === "/api/v1/sites") {
      options.onSitesCalled?.();
      if (options.role !== "Admin") {
        await route.fulfill({ status: 403, json: { error: "Forbidden" } });
        return;
      }
      await route.fulfill({ json: options.sites ?? [] });
      return;
    }
    const bindingsMatch = path.match(/^\/api\/v1\/operations\/services\/([^/]+)\/bindings$/);
    if (bindingsMatch) {
      const id = bindingsMatch[1];
      options.onBindingsCalled?.(id);
      if (options.role === "Viewer") {
        await route.fulfill({ status: 403, json: { error: "Forbidden" } });
        return;
      }
      if (options.failBindingsFor?.includes(id)) {
        await route.fulfill({ status: 500, json: { error: "Bindings unavailable" } });
        return;
      }
      await route.fulfill({
        json: {
          serviceId: id,
          bindings: options.serviceBindings?.[id] ?? [],
        },
      });
      return;
    }
    const impactMatch = path.match(/^\/api\/v1\/operations\/services\/([^/]+)\/impact$/);
    if (impactMatch) {
      const id = impactMatch[1];
      options.onImpactCalled?.(id);
      if (options.role === "Viewer") {
        await route.fulfill({ status: 403, json: { error: "Forbidden" } });
        return;
      }
      await route.fulfill({
        json: {
          id,
          name: options.services.find(s => s.service.id === id)?.service.name ?? "Service",
          site: "HQ",
          owner: "ops",
          start: "2026-12-25T16:00:00Z",
          end: "2026-12-26T16:00:00Z",
          step: 30,
          backends: options.impactBackends?.[id] ?? [],
          assets: [],
          series: [],
          health: [],
          events: [],
        },
      });
      return;
    }
    await route.fulfill({ json: {} });
  });
}

const sampleServices: MockService[] = [
  {
    service: {
      id: "11111111-1111-1111-1111-111111111111",
      name: "Checkout API",
      site: "HQ",
      owner: "ops",
      target: 99.9,
      status: "Problem",
      availability: 99.4,
      observed: 43200,
      expected: 43200,
      burnHour: 8.2,
      burnSixHours: 6.4,
      atRisk: true,
      targetMissed: true,
    },
    dependencies: [
      { id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", name: "app-hq-01", status: "Healthy", statusAt: "2026-12-26T15:59:00Z" },
      { id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", name: "db-shared-01", status: "Problem", statusAt: "2026-12-26T15:59:00Z" },
    ],
  },
  {
    service: {
      id: "22222222-2222-2222-2222-222222222222",
      name: "Auth Portal",
      site: "HQ",
      owner: "ops",
      target: 99.9,
      status: "Healthy",
      availability: 99.98,
      observed: 43200,
      expected: 43200,
      burnHour: 0,
      burnSixHours: 0,
      atRisk: false,
      targetMissed: false,
    },
    dependencies: [
      { id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", name: "db-shared-01", status: "Problem", statusAt: "2026-12-26T15:59:00Z" },
    ],
  },
  {
    service: {
      id: "33333333-3333-3333-3333-333333333333",
      name: "DR Mail Relay",
      site: "DR",
      owner: "ops",
      target: 99.5,
      status: "Healthy",
      availability: 100,
      observed: 43200,
      expected: 43200,
      burnHour: 0,
      burnSixHours: 0,
      atRisk: false,
      targetMissed: false,
    },
    dependencies: [
      { id: "cccccccc-cccc-cccc-cccc-cccccccccccc", name: "mail-dr-01", status: "Healthy", statusAt: "2026-12-26T15:59:00Z" },
    ],
  },
];

test("renders Service Dependency Map on direct NOC route, persists site filter on reload, and does not request /impact on load or refresh", async ({
  page,
}) => {
  const impactCalls: string[] = [];
  await setupApiMocks(page, {
    role: "Operator",
    services: sampleServices,
    onImpactCalled: id => impactCalls.push(id),
  });

  await page.goto("/noc/services/service-dependency-map");
  await expect(page.getByRole("heading", { name: "Service Dependency Map", exact: true })).toBeVisible();
  const nocNav = page.getByRole("navigation", { name: "NOC navigation" });
  await expect(nocNav.getByRole("link", { name: "Service Dependency Map", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  // Disconnected banner for 2 groups across HQ + DR.
  await expect(page.getByText(/Showing 2 disconnected dependency groups/)).toBeVisible();

  // Filter by HQ site, reload, and manually refresh — verify zero /impact calls occur.
  await page.getByLabel("Filter by site").selectOption("HQ");
  await expect(page).toHaveURL(/\/noc\/services\/service-dependency-map\?site=HQ/);
  await page.reload();
  await expect(page.getByLabel("Filter by site")).toHaveValue("HQ");
  await expect(page.getByRole("heading", { name: "Dependency topology · HQ" })).toBeVisible();
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Dependency topology · HQ" })).toBeVisible();
  expect(impactCalls).toHaveLength(0);

  // Click shared asset node and verify upstream blast radius in inspector.
  await page.getByRole("button", { name: /asset db-shared-01/ }).click();
  await expect(page.getByText("Upstream (2 direct · 2 total)")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open asset detail" })).toBeVisible();

  // Switch to Edges table view and back.
  await page.getByRole("button", { name: "Edges", exact: true }).click();
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: "Graph", exact: true }).click();

  // Select Checkout API node and verify Operator sees Open service impact.
  await page.getByRole("button", { name: /service Checkout API/ }).click();
  await expect(page.getByRole("button", { name: "Open service impact" })).toBeVisible();
  expect(impactCalls).toHaveLength(0);
});

test("enforces Viewer role access without calling Operator-only impact or bindings endpoints", async ({ page }) => {
  const impactCalls: string[] = [];
  const bindingsCalls: string[] = [];
  let sitesCalled = 0;
  await setupApiMocks(page, {
    role: "Viewer",
    services: sampleServices,
    serviceBindings: {
      "11111111-1111-1111-1111-111111111111": [{ firewall: "edge-hq", backend: "checkout-be" }],
    },
    onBindingsCalled: id => bindingsCalls.push(id),
    onImpactCalled: id => impactCalls.push(id),
    onSitesCalled: () => {
      sitesCalled++;
    },
  });

  await page.goto("/noc/services/service-dependency-map");
  await expect(page.getByRole("heading", { name: "Service Dependency Map", exact: true })).toBeVisible();
  await page.getByRole("button", { name: /service Checkout API/ }).click();
  await expect(page.getByRole("button", { name: "View in Service health" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open service impact" })).toHaveCount(0);
  await expect(page.getByText("1 HAProxy backends mapped")).toHaveCount(0);
  expect(bindingsCalls).toHaveLength(0);
  expect(impactCalls).toHaveLength(0);
  expect(sitesCalled).toBe(0);
});

test("enriches graph with HAProxy bindings via /bindings for Operator without calling /impact and degrades cleanly on failure", async ({ page }) => {
  const impactCalls: string[] = [];
  const bindingsCalls: string[] = [];
  await setupApiMocks(page, {
    role: "Operator",
    services: sampleServices,
    serviceBindings: {
      "11111111-1111-1111-1111-111111111111": [{ firewall: "edge-hq", backend: "checkout-be" }],
      "22222222-2222-2222-2222-222222222222": [],
    },
    failBindingsFor: ["33333333-3333-3333-3333-333333333333"],
    onBindingsCalled: id => bindingsCalls.push(id),
    onImpactCalled: id => impactCalls.push(id),
  });

  await page.goto("/noc/services/service-dependency-map");
  await expect(page.getByText("1 HAProxy backends mapped")).toBeVisible();
  await expect(page.getByText(/HAProxy bindings could not be loaded for 1 service/)).toBeVisible();
  await expect(page.getByRole("button", { name: /backend checkout-be/ })).toBeVisible();
  await page.getByRole("button", { name: /backend checkout-be/ }).click();
  await expect(page.getByText("edge-hq", { exact: true }).first()).toBeVisible();

  await page.getByLabel("Find service, asset or backend").fill("checkout-be");
  await expect(page.getByRole("button", { name: /service Checkout API/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /service DR Mail Relay/ })).toHaveCount(0);

  await page.getByRole("button", { name: "Edges", exact: true }).click();
  await expect(page.getByRole("table").getByText("checkout-be")).toBeVisible();

  expect(bindingsCalls.length).toBeGreaterThan(0);
  expect(impactCalls).toHaveLength(0);
});

test("handles empty sites, disconnected services, and unavailable health evidence without synthetic data", async ({ page }) => {
  const disconnectedAndUnknown: MockService[] = [
    ...sampleServices,
    {
      service: {
        id: "44444444-4444-4444-4444-444444444444",
        name: "Uninstrumented Service",
        site: "HQ",
        target: 99.9,
        status: "Unknown",
        availability: null,
        observed: 0,
        expected: 60,
        burnHour: null,
        burnSixHours: null,
        atRisk: false,
        targetMissed: false,
      },
      dependencies: [],
    },
  ];
  await setupApiMocks(page, {
    role: "Admin",
    services: disconnectedAndUnknown,
    sites: [
      { name: "HQ", environment: "prod" },
      { name: "DR", environment: "prod" },
      { name: "Empty-Branch", environment: "staging" },
    ],
  });

  await page.goto("/noc/services/service-dependency-map?site=Empty-Branch");
  await expect(page.getByLabel("Filter by site")).toHaveValue("Empty-Branch");
  await expect(page.getByText("No monitored services are configured for Empty-Branch.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Filter by site")).toHaveValue("Empty-Branch");
  await expect(page.getByText("No monitored services are configured for Empty-Branch.")).toBeVisible();

  await page.getByLabel("Filter by site").selectOption("HQ");
  await expect(page.getByText(/Showing 2 disconnected dependency groups \(1 isolated\) in HQ/)).toBeVisible();
  await page.getByRole("button", { name: /service Uninstrumented Service/ }).click();
  await expect(page.getByText("No downstream dependencies recorded.")).toBeVisible();
  await expect(page.getByText("Unknown", { exact: true }).first()).toBeVisible();
});

test("renders empty state and cyclic dependency warning cleanly", async ({ page }) => {
  await setupApiMocks(page, { role: "Admin", services: [] });
  await page.goto("/noc/services/service-dependency-map");
  await expect(page.getByText("No monitored services are configured yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Configure services in Service health" })).toBeVisible();

  const cyclicServices: MockService[] = [
    {
      service: { ...sampleServices[0].service, id: "cyc-a", name: "Cycle A", status: "Healthy", atRisk: false, targetMissed: false },
      dependencies: [],
      serviceDependencies: ["cyc-b"],
    },
    {
      service: { ...sampleServices[1].service, id: "cyc-b", name: "Cycle B", status: "Healthy", atRisk: false, targetMissed: false },
      dependencies: [],
      serviceDependencies: ["cyc-a"],
    },
  ];
  await page.unroute("**/api/v1/**");
  await setupApiMocks(page, { role: "Operator", services: cyclicServices });
  await page.reload();
  await expect(page.getByText(/Cyclic dependency detected/)).toBeVisible();
  await expect(page.locator('.dep-edge[data-cycle="true"]')).toHaveCount(1);
});

test("supports launching Dependency map from Operations desk Service health", async ({ page }) => {
  await setupApiMocks(page, { role: "Admin", services: sampleServices });
  await page.goto("/?view=operations&tab=Service+health");
  await expect(page.getByRole("heading", { name: "Monitored services" })).toBeVisible();
  await page.getByRole("button", { name: "Dependency map", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Service dependency map" })).toBeVisible();
  await expect(page.getByRole("img", { name: /Service dependency map with 3 services/ })).toBeVisible();
});
