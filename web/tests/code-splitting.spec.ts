import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3105";
test.use({ baseURL });

test("loads dynamically split Overview, Threat Intelligence, and Settings sub-views cleanly", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") { await route.fulfill({ json: { username: "admin", role: "Admin" } }); return; }
    if (path === "/api/v1/setup/wizard") { await route.fulfill({ json: { needsSetup: false } }); return; }
    if (path === "/api/v1/overview/layout") { await route.fulfill({ json: null }); return; }
    if (path === "/api/v1/overview") {
      await route.fulfill({
        json: {
          now: "2026-12-26T16:00:00Z", freshness: "2026-12-26T15:45:00Z", hours: 24,
          active: 0, assets: 0, security: 0, openIncidents: 0, demo: false,
          severity: [], states: [], trend: [], top: [], recentIncidents: [], integrations: [], ai: { calls: 0, cost: 0 },
        },
      });
      return;
    }
    if (path === "/api/v1/overview/connections") {
      await route.fulfill({ json: { countries: [], total: 0, unknown: 0, geoIpConfigured: false, maxMindAttribution: false, dbIpAttribution: false } });
      return;
    }
    if (path === "/api/v1/threat-intelligence") {
      await route.fulfill({ json: { indicators: [], limit: 1000, geoIpConfigured: false, maxMindAttribution: false, dbIpAttribution: false } });
      return;
    }
    if (path === "/api/v1/openrouter/policy") {
      await route.fulfill({ json: { enabled: false, mode: "env", hasStoredKey: false, allowPaid: false, zeroDataRetention: true, denyDataCollection: true, dailyBudgetUsd: 0, monthlyBudgetUsd: 0, maxCostPerAttemptUsd: 0, autoTriage: false } });
      return;
    }
    await route.fulfill({ json: [] });
  });

  await page.goto("/");
  await expect(page.getByRole("button", { name: "Customize dashboard" })).toBeVisible();
  await expect(page.getByRole("img", { name: "World map of connection origins by country" })).toBeVisible();

  await page.getByRole("button", { name: "Threat Intelligence", exact: true }).click();
  await expect(page.getByRole("img", { name: "World map of matched IPs by country" })).toBeVisible();

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Notifications", exact: true }).click();
  await expect(page.getByRole("heading", { name: /Notification/i }).first()).toBeVisible();
});
