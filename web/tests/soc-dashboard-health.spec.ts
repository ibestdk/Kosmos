import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

test("SOC queue cards use scoped totals and distinguish unavailable from zero", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname.endsWith("/auth/me")) return route.fulfill({ json: { username: "admin", role: "Admin" } });
    if (pathname.endsWith("/wazuh-rules")) return route.fulfill({ json: [] });
    if (pathname.endsWith("/alerts")) {
      expect(searchParams.get("source")).toBe("wazuh");
      expect(searchParams.get("hours")).toBe("72");
      expect(searchParams.get("team")).toBe("New");
      return route.fulfill({ json: { items: [], page: 1, pageSize: 25, total: searchParams.has("severity") ? 0 : 250 } });
    }
    if (pathname.endsWith("/incidents")) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: {} });
  });
  await page.goto("/?view=soc-dashboard&hours=72");
  await expect(page.getByRole("button", { name: "New Wazuh alert groups 250" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open high and critical incidents Unavailable" })).toBeVisible();
  await page.getByRole("button", { name: "New critical Wazuh alert groups 0" }).click();
  await expect(page).toHaveURL(/severity=4/);
  await expect(page).toHaveURL(/team=New/);
});

test("integration health distinguishes receipt, processing and failed delivery evidence", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const pathname = new URL(route.request().url()).pathname;
    switch (pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: "admin", role: "Admin" } });
      case "/api/v1/integrations":
        return route.fulfill({ json: [
          { id: "first", name: "Exporter A", source: "wazuh", instance: "a", site: "HQ", lastReceived: "2026-12-28T09:00:00Z", failures: 2, keyActive: false },
          { id: "second", name: "Exporter B", source: "wazuh", instance: "b", site: "HQ", failures: 0, keyActive: true },
        ] });
      case "/api/v1/integrations/syslog-status":
        return route.fulfill({ json: { enabled: false } });
      case "/api/v1/integrations/openvpn-status":
        return route.fulfill({ json: { state: "Disabled", checkedAt: "2026-12-28T09:00:00Z" } });
      default:
        return route.fulfill({ json: {} });
    }
  });
  await page.goto("/?view=integrations&tab=status");
  const first = page.getByRole("row", { name: /Exporter A/ });
  await expect(first.getByRole("cell", { name: "No processing recorded" })).toBeVisible();
  await expect(first.getByRole("cell", { name: "2", exact: true })).toBeVisible();
  await expect(first.getByRole("cell", { name: "Key revoked" })).toBeVisible();
  const second = page.getByRole("row", { name: /Exporter B/ });
  await expect(second.getByRole("cell", { name: "No receipt recorded" })).toBeVisible();
  await expect(second.getByRole("cell", { name: "0", exact: true })).toBeVisible();
  await expect(second.getByRole("cell", { name: "Key active" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Rotate", exact: true })).toHaveCount(0);
});
