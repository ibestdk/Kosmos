import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

test("correlation explains the time difference and links both alerts to the selected incident", async ({ page }) => {
  const incident = { id: "inc-1", title: "Existing incident", demo: false, status: "Open", priority: 3 };
  let role = "Operator";
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: "analyst", role } });
      case "/api/v1/operations/correlations":
        return route.fulfill({ json: [{
          id: "zb-1", wazuhId: "wz-1", zabbixTitle: "Service stopped", wazuhTitle: "Access event",
          zabbixAt: "2026-12-28T08:56:30Z", wazuhAt: "2026-12-28T09:00:00Z",
          name: "Fixture host", site: "HQ", demo: false,
        }] });
      case "/api/v1/incidents":
        expect(url.searchParams.get("demo")).toBe("false");
        return route.fulfill({ json: { items: [incident], total: 1, page: 1, pageSize: 25 } });
      case "/api/v1/incidents/inc-1":
        if (route.request().method() === "POST") {
          expect(route.request().postDataJSON()).toEqual({ alertIds: ["zb-1", "wz-1"] });
          return route.fulfill({ json: {} });
        }
        return route.fulfill({ json: { incident, alerts: [], assets: [], activity: [], services: [], checklistSteps: [] } });
      case "/api/v1/noc/records/knowledge":
      case "/api/v1/operations/notices":
        return route.fulfill({ json: [] });
      default:
        return route.fulfill({ json: {} });
    }
  });
  await page.goto("/?view=operations&tab=Triage");
  await expect(page.getByText(/3 min 30 s between last observations/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm and open incident" })).toBeVisible();
  await page.getByRole("button", { name: "Attach to an existing incident" }).click();
  await page.getByRole("region", { name: "Attach suggested alerts" }).getByRole("combobox", { name: "Incident" }).selectOption("inc-1");
  await page.getByRole("button", { name: "Link both alerts" }).click();
  await expect(page.getByRole("heading", { name: "Existing incident", exact: true })).toBeVisible();

  role = "Viewer";
  await page.goto("/?view=operations&tab=Triage");
  await expect(page.getByText(/3 min 30 s between last observations/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Attach to an existing incident" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Confirm and open incident" })).toHaveCount(0);
});
