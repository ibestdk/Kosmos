import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

test("SOC triage shortcuts and detail Back preserve only allowed queue filters", async ({ page }) => {
  const alert = {
    id: "alert-1", site: "HQ", source: "wazuh", title: "Fixture security alert", severity: 4,
    sourceStatus: "Active", teamStatus: "New", mitre: [], occurrences: 1,
  };
  const incident = { id: "inc-1", title: "Fixture incident", status: "Open", priority: 3 };
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: "analyst", role: "Viewer" } });
      case "/api/v1/alerts":
        return route.fulfill({ json: { items: [alert], page: 2, pageSize: 25, total: 40 } });
      case "/api/v1/alerts/alert-1":
        return route.fulfill({ json: { alert, activity: [], incidents: [], deliveries: [] } });
      case "/api/v1/incidents":
        return route.fulfill({ json: { items: [incident], page: 2, pageSize: 25, total: 40 } });
      case "/api/v1/incidents/inc-1":
        return route.fulfill({ json: { incident, alerts: [], assets: [], activity: [], services: [], checklistSteps: [] } });
      case "/api/v1/noc/war-room":
        return route.fulfill({ json: { queue: [], checklist: [], incident: null } });
      case "/api/v1/noc/records/knowledge":
      case "/api/v1/overview/source-widgets/wazuh-rules":
        return route.fulfill({ json: [] });
      default:
        return route.fulfill({ json: {} });
    }
  });
  await page.goto("/?view=soc-dashboard&hours=72");
  await page.getByRole("button", { name: "New Wazuh alerts", exact: true }).click();
  await expect(page).toHaveURL(/team=New/);
  expect(new URL(page.url()).searchParams.get("hours")).toBe("72");
  await page.goto("/?view=soc&site=HQ&rule=5710&hours=72&page=2&unexpected=discard");
  await page.getByRole("button", { name: alert.title, exact: true }).click();
  await page.reload();
  await page.getByRole("button", { name: "Back to alerts" }).click();
  await expect(page).toHaveURL(/view=soc/);
  const alerts = new URL(page.url()).searchParams;
  for (const [key, value] of Object.entries({ site: "HQ", rule: "5710", hours: "72", page: "2" })) {
    expect(alerts.get(key)).toBe(value);
  }
  expect(alerts.has("unexpected")).toBe(false);

  await page.goto("/?view=soc-event-search&feed=wazuh&site=HQ&rule=5710&hours=72&page=2");
  await page.getByRole("button", { name: alert.title, exact: true }).click();
  await page.getByRole("button", { name: "Back to alerts" }).click();
  await expect(page).toHaveURL(/view=soc-event-search/);
  const eventSearch = new URL(page.url()).searchParams;
  for (const [key, value] of Object.entries({ site: "HQ", rule: "5710", hours: "72", page: "2" })) {
    expect(eventSearch.get(key)).toBe(value);
  }

  await page.getByRole("button", { name: "SOC", exact: true }).click();
  await page.getByRole("button", { name: "My incidents", exact: true }).click();
  await expect(page).toHaveURL(/mine=true/);
  await page.goto("/?view=soc-incident-reports&q=fixture&status=Open&page=2");
  await page.getByRole("button", { name: incident.title, exact: true }).click();
  await page.getByRole("button", { name: "Back to incidents" }).click();
  await expect(page).toHaveURL(/view=soc-incident-reports/);
  const incidents = new URL(page.url()).searchParams;
  expect(incidents.get("page")).toBe("2");
  expect(incidents.get("q")).toBe("fixture");

  await page.goto("/?view=incident&id=inc-1&queue=settings&queueFilters=tab%3Dauth");
  await page.getByRole("button", { name: "Back to incidents" }).click();
  await expect(page).toHaveURL(/view=incidents$/);
});
