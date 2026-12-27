import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3136";
test.use({ baseURL });

test("shows Syslog and OpenVPN transport diagnostics for Admin and hides/blocks them for Operator", async ({ page }) => {
  let role: "Admin" | "Operator" = "Admin";
  let syslogMode: "active" | "disabled" = "active";
  let openvpnState = "Connected";
  const adminDiagCalls: string[] = [];

  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") {
      await route.fulfill({ json: { username: role.toLowerCase(), role } });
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
    if (path === "/api/v1/operations/health") {
      await route.fulfill({
        json: {
          issues: [],
          lastRestore: "2026-12-26T04:00:00Z",
          auditForwarding: true,
          notificationForwarding: false,
          autoTriage: false,
        },
      });
      return;
    }
    if (path === "/api/v1/integrations/syslog-status") {
      adminDiagCalls.push(path);
      if (role !== "Admin") {
        await route.fulfill({ status: 403, json: { error: "Forbidden" } });
        return;
      }
      await route.fulfill({
        json: syslogMode === "active"
          ? { enabled: true, lastReceived: "2026-12-26T15:58:00Z" }
          : { enabled: false, lastReceived: null },
      });
      return;
    }
    if (path === "/api/v1/integrations/openvpn-status") {
      adminDiagCalls.push(path);
      if (role !== "Admin") {
        await route.fulfill({ status: 403, json: { error: "Forbidden" } });
        return;
      }
      await route.fulfill({
        json: {
          state: openvpnState,
          sessions: openvpnState === "Connected" ? 7 : 0,
          usableSessions: openvpnState === "Connected" ? 6 : 0,
          checkedAt: "2026-12-26T15:59:00Z",
        },
      });
      return;
    }
    await route.fulfill({ json: [] });
  });

  // Admin sees live transport diagnostics
  await page.goto("/?view=operations&tab=Pipeline+health");
  await expect(page.getByRole("heading", { name: "Transport diagnostics" })).toBeVisible();
  await expect(page.getByText("Active", { exact: true })).toBeVisible();
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect(page.getByText("7", { exact: true })).toBeVisible();
  await expect(page.getByText("6", { exact: true })).toBeVisible();

  // Disabled syslog + Unreachable OpenVPN render cleanly on refresh
  syslogMode = "disabled";
  openvpnState = "Unreachable";
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByText("Disabled", { exact: true })).toBeVisible();
  await expect(page.getByText("No events received yet", { exact: true })).toBeVisible();
  await expect(page.getByText("Unreachable", { exact: true })).toBeVisible();

  // Operator must never see Transport diagnostics or call Admin endpoints
  adminDiagCalls.length = 0;
  role = "Operator";
  await page.goto("/?view=operations&tab=Pipeline+health");
  await expect(page.getByRole("heading", { name: "Monitoring pipeline" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Transport diagnostics" })).toHaveCount(0);
  expect(adminDiagCalls).toHaveLength(0);
});
