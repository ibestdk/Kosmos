import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3104";
test.use({ baseURL });

test("renders multi-service Uptime & SSL overview, filters expiring certificates, and enforces Viewer role restrictions", async ({ page }) => {
  const uptimeCalls: string[] = [];
  let role: "Operator" | "Viewer" = "Operator";

  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") {
      await route.fulfill({ json: { username: role.toLowerCase(), role } });
      return;
    }
    if (path === "/api/v1/overview") {
      await route.fulfill({ json: { demo: false } });
      return;
    }
    if (path === "/api/v1/operations/services") {
      await route.fulfill({
        json: [
          {
            service: { id: "svc-hq", name: "Storefront", site: "HQ", target: 99.9, status: "Healthy", availability: 99.95, observed: 100, expected: 100, burnHour: 0, burnSixHours: 0, atRisk: false, targetMissed: false },
            dependencies: [],
          },
          {
            service: { id: "svc-dr", name: "DR Gateway", site: "DR", target: 99.5, status: "Problem", availability: 98.0, observed: 100, expected: 100, burnHour: 2, burnSixHours: 1, atRisk: false, targetMissed: true },
            dependencies: [],
          },
        ],
      });
      return;
    }
    if (path === "/api/v1/operations/services/svc-hq/uptime") {
      uptimeCalls.push("svc-hq");
      await route.fulfill({
        json: [
          {
            id: "chk-tls",
            name: "Storefront HTTPS",
            url: "https://shop.example/",
            enabled: true,
            state: "Up",
            overall: "Up",
            lastCheckedAt: "2026-12-26T15:59:00Z",
            latest: { outcome: "Passed", statusCode: 200, durationMs: 35, certificateUntil: "2027-01-02T00:00:00Z" },
          },
        ],
      });
      return;
    }
    if (path === "/api/v1/operations/services/svc-dr/uptime") {
      uptimeCalls.push("svc-dr");
      await route.fulfill({
        json: [
          {
            id: "chk-down",
            name: "DR Health",
            url: "https://dr.example/health",
            enabled: true,
            state: "Down",
            overall: "Down",
            lastCheckedAt: "2026-12-26T15:58:00Z",
            latest: { outcome: "Failed", statusCode: 503, durationMs: 410, certificateUntil: "2027-09-01T00:00:00Z" },
          },
        ],
      });
      return;
    }
    await route.fulfill({ json: [] });
  });

  await page.goto("/?view=operations&tab=Service+health");
  await page.getByRole("button", { name: "Uptime & SSL", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Uptime & SSL certificates" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Storefront HTTPS" })).toBeVisible();
  await expect(page.getByRole("button", { name: "DR Health" })).toBeVisible();

  // Filter to TLS expiring <= 30d
  await page.getByRole("button", { name: "TLS expiring (≤ 30d)" }).click();
  await expect(page.getByRole("button", { name: "Storefront HTTPS" })).toBeVisible();
  await expect(page.getByRole("button", { name: "DR Health" })).toHaveCount(0);

  // Filter to Down / degraded
  await page.getByRole("button", { name: "Down / degraded" }).click();
  await expect(page.getByRole("button", { name: "DR Health" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Storefront HTTPS" })).toHaveCount(0);

  // Direct NOC route /noc/services/ssl-certificates, reload persistence, and round-trip to Service Overview
  role = "Operator";
  await page.goto("/noc/services/ssl-certificates");
  const nocNav = page.getByRole("navigation", { name: "NOC navigation" });
  await expect(nocNav.getByRole("link", { name: "SSL Certificates", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Uptime & SSL certificates" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Storefront HTTPS" })).toBeVisible();
  await page.reload();
  await expect(nocNav.getByRole("link", { name: "SSL Certificates", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Uptime & SSL certificates" })).toBeVisible();
  await page.getByRole("button", { name: "Service list", exact: true }).click();
  await expect(page).toHaveURL(/\/noc\/services\/service-overview$/);
  await expect(page.getByRole("heading", { name: "Monitored services" })).toBeVisible();
  await page.getByRole("button", { name: "Uptime & SSL", exact: true }).click();
  await expect(page).toHaveURL(/\/noc\/services\/ssl-certificates$/);
  await expect(page.getByRole("heading", { name: "Uptime & SSL certificates" })).toBeVisible();

  // Direct Website Monitoring and API Monitoring routes with URL-persisted ?site= filter
  await page.goto("/noc/services/website-monitoring");
  await expect(nocNav.getByRole("link", { name: "Website Monitoring", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "Website Monitoring", exact: true })).toBeVisible();
  await page.getByLabel("Filter checks by site").selectOption("HQ");
  await expect(page).toHaveURL(/\/noc\/services\/website-monitoring\?site=HQ$/);
  await expect(page.getByRole("button", { name: "Storefront HTTPS" })).toBeVisible();
  await expect(page.getByRole("button", { name: "DR Health" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Filter checks by site")).toHaveValue("HQ");

  await page.goto("/noc/services/api-monitoring");
  await expect(nocNav.getByRole("link", { name: "API Monitoring", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "API Monitoring", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Uptime & SSL certificates" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Storefront HTTPS" })).toBeVisible();

  // Viewer role must not call /uptime endpoints on any uptime route
  uptimeCalls.length = 0;
  role = "Viewer";
  await page.goto("/?view=operations&tab=Service+health&display=uptime");
  await expect(page.getByText(/Operator access required/)).toBeVisible();
  for (const path of ["/noc/services/ssl-certificates", "/noc/services/website-monitoring", "/noc/services/api-monitoring"]) {
    await page.goto(path);
    await expect(page.getByText("This NOC section requires elevated access.")).toBeVisible();
  }
  expect(uptimeCalls).toHaveLength(0);
});
