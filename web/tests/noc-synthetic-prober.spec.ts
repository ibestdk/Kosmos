import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3134";
test.use({ baseURL });

test("Active Synthetic Monitoring panel renders 32-bar uptime strips, TLS expiry, and Check Now", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  let latency = 42;

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/auth/csrf") return route.fulfill({ json: { token: "csrf-ok" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 0, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/operations/services") return route.fulfill({ json: [] });
    if (path === "/api/v1/noc/synthetic" && method === "GET") {
      return route.fulfill({
        json: [
          {
            id: "sp-1",
            title: "Public Checkout API",
            site: "HQ-BKK",
            target: "https://api.example.org/health",
            status: "Up",
            kind: "https",
            expectedStatus: 200,
            intervalSeconds: 300,
            timeoutMs: 5000,
            lastLatencyMs: latency,
            lastStatusCode: 200,
            sslDaysRemaining: 62,
            uptimePct: 99.8,
            history: [
              { at: "2026-12-28T03:00:00Z", ok: true, latencyMs: 38, statusCode: 200 },
              { at: "2026-12-28T03:05:00Z", ok: true, latencyMs: latency, statusCode: 200 },
            ],
          },
        ],
      });
    }
    if (path === "/api/v1/noc/synthetic/sp-1/check" && method === "POST") {
      latency = 27;
      return route.fulfill({ json: { id: "sp-1", status: "Up", lastLatencyMs: 27 } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc/services/website-monitoring");
  await expect(page.getByRole("heading", { name: "Active Synthetic Monitoring & SSL/API Prober" })).toBeVisible();
  await expect(page.getByText("Public Checkout API")).toBeVisible();
  await expect(page.getByText("SSL 62d")).toBeVisible();
  await expect(page.getByRole("img", { name: "Uptime history for Public Checkout API" })).toBeVisible();

  await page.getByRole("button", { name: "Check Now" }).click();
  await expect(page.getByText("27 ms", { exact: true }).first()).toBeVisible();
});
