import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3109";
test.use({ baseURL });

test("routes dedicated NOC SSL Certificates, Website Monitoring, and API Monitoring pages with site persistence", async ({
  page,
}) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") { await route.fulfill({ json: { username: "operator", role: "Operator" } }); return; }
    if (path === "/api/v1/overview") { await route.fulfill({ json: { demo: false } }); return; }
    if (path === "/api/v1/operations/services") {
      await route.fulfill({
        json: [
          {
            service: { id: "svc-hq", name: "Web HQ", site: "HQ", target: 99.9, status: "Healthy", availability: 100, observed: 100, expected: 100, burnHour: 0, burnSixHours: 0, atRisk: false, targetMissed: false },
            dependencies: [],
          },
          {
            service: { id: "svc-dr", name: "API DR", site: "DR", target: 99.9, status: "Healthy", availability: 100, observed: 100, expected: 100, burnHour: 0, burnSixHours: 0, atRisk: false, targetMissed: false },
            dependencies: [],
          },
        ],
      });
      return;
    }
    if (path === "/api/v1/operations/services/svc-hq/uptime") {
      await route.fulfill({
        json: [
          {
            id: "chk-https", name: "HQ HTTPS", url: "https://hq.example/", enabled: true, state: "Up", overall: "Up",
            lastCheckedAt: "2026-12-26T15:59:00Z",
            latest: { outcome: "Passed", statusCode: 200, durationMs: 22, certificateUntil: "2027-01-03T00:00:00Z" },
          },
          {
            id: "chk-http", name: "HQ Plain HTTP", url: "http://internal.hq.example/", enabled: true, state: "Up", overall: "Up",
            lastCheckedAt: "2026-12-26T15:59:00Z",
            latest: { outcome: "Passed", statusCode: 200, durationMs: 12 },
          },
        ],
      });
      return;
    }
    if (path === "/api/v1/operations/services/svc-dr/uptime") {
      await route.fulfill({
        json: [
          {
            id: "chk-dr", name: "DR API", url: "https://api.dr.example/health", enabled: true, state: "Up", overall: "Up",
            lastCheckedAt: "2026-12-26T15:59:00Z",
            latest: { outcome: "Passed", statusCode: 200, durationMs: 41, certificateUntil: "2027-08-01T00:00:00Z" },
          },
        ],
      });
      return;
    }
    await route.fulfill({ json: [] });
  });

  // 1. Direct navigation to /noc/services/ssl-certificates defaults to HTTPS endpoints only
  await page.goto("/noc/services/ssl-certificates");
  await expect(page.getByRole("heading", { name: "SSL Certificates", exact: true })).toBeVisible();
  const nocNav = page.getByRole("navigation", { name: "NOC navigation" });
  await expect(nocNav.getByRole("link", { name: "SSL Certificates", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("button", { name: "HQ HTTPS" })).toBeVisible();
  await expect(page.getByRole("button", { name: "HQ Plain HTTP" })).toHaveCount(0);

  // Uncheck HTTPS endpoints only to reveal plain HTTP check
  await page.getByRole("checkbox", { name: "HTTPS endpoints only" }).uncheck();
  await expect(page.getByRole("button", { name: "HQ Plain HTTP" })).toBeVisible();

  // Filter by site HQ and reload — URL preserves ?site=HQ
  await page.getByLabel("Filter checks by site").selectOption("HQ");
  await expect(page).toHaveURL(/\/noc\/services\/ssl-certificates\?site=HQ/);
  await page.reload();
  await expect(page.getByLabel("Filter checks by site")).toHaveValue("HQ");
  await expect(page.getByRole("button", { name: "DR API" })).toHaveCount(0);

  // 2. Website Monitoring & API Monitoring routes render cleanly with all endpoints visible
  await page.goto("/noc/services/website-monitoring");
  await expect(page.getByRole("heading", { name: "Website Monitoring", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "HQ Plain HTTP" })).toBeVisible();

  await page.goto("/noc/services/api-monitoring");
  await expect(page.getByRole("heading", { name: "API Monitoring", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "HQ HTTPS" })).toBeVisible();
});

test("blocks Viewer role on NOC SSL Certificates without calling /uptime", async ({ page }) => {
  const uptimeCalls: string[] = [];
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") { await route.fulfill({ json: { username: "viewer", role: "Viewer" } }); return; }
    if (path === "/api/v1/overview") { await route.fulfill({ json: { demo: false } }); return; }
    if (/\/uptime$/.test(path)) {
      uptimeCalls.push(path);
      await route.fulfill({ status: 403, json: { error: "Forbidden" } });
      return;
    }
    await route.fulfill({ json: [] });
  });

  await page.goto("/noc/services/ssl-certificates");
  await expect(page.getByText("This NOC section requires elevated access.")).toBeVisible();
  expect(uptimeCalls).toHaveLength(0);
});
