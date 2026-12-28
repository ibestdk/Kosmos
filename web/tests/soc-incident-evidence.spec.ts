import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

test("an operator can search and link eligible alerts, while a Viewer sees review evidence only", async ({ page }) => {
  let role = "Operator";
  const alert = (id: string, title: string, demo = false) => ({
    id, title, demo, site: "HQ", source: "wazuh", severity: 3, lastSeen: "2026-12-28T09:00:00Z",
  });
  const initial = alert("old-1", "Already linked");
  const candidate = alert("new-1", "First selected alert");
  const selectedNext = alert("new-2", "Second selected alert");
  const linked = [initial];
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: "analyst", role } });
      case "/api/v1/alerts": {
        const second = url.searchParams.get("page") === "2";
        const items = second ? [selectedNext] : [initial, candidate, alert("demo-1", "Demo-only alert", true)];
        return route.fulfill({ json: { items, page: second ? 2 : 1, pageSize: 3, total: 4 } });
      }
      case "/api/v1/incidents/inc-1":
        if (route.request().method() === "POST") {
          expect(route.request().postDataJSON()).toEqual({ alertIds: ["new-1", "new-2"] });
          linked.push(candidate, selectedNext);
          return route.fulfill({ json: {} });
        }
        return route.fulfill({ json: {
          incident: { id: "inc-1", title: "Incident evidence example", status: "Open", priority: 3 },
          alerts: linked, assets: [], activity: [], services: [], checklistSteps: [],
          analysis: { id: "ai-1", state: "Completed", result: JSON.stringify({ summary: "Example", alertIds: ["old-1"] }) },
        } });
      case "/api/v1/noc/records/knowledge":
        return route.fulfill({ json: [] });
      default:
        return route.fulfill({ json: {} });
    }
  });
  await page.goto("/?view=incident&id=inc-1");
  await expect(page.getByText("Human review: pending")).toBeVisible();
  await expect(page.getByRole("button", { name: "wazuh · Already linked" })).toBeVisible();
  await page.getByRole("button", { name: "Find alerts to link" }).click();
  const picker = page.getByRole("region", { name: "Find alerts to link" });
  await picker.getByRole("searchbox", { name: "Search alerts" }).fill("selected");
  const filtered = page.waitForRequest(request => new URL(request.url()).searchParams.get("q") === "selected");
  await picker.getByRole("button", { name: "Search", exact: true }).click();
  await filtered;
  await expect(page.getByRole("checkbox", { name: /Already linked|Demo-only alert/ })).toHaveCount(0);
  await page.getByRole("checkbox", { name: /First selected alert/ }).check();
  await page.getByRole("button", { name: "Next page" }).click();
  await page.getByRole("checkbox", { name: /Second selected alert/ }).check();
  await expect(page.getByText("2 of 100 alerts selected")).toBeVisible();
  await page.getByRole("button", { name: "Link selected alerts" }).click();
  await expect(page.getByRole("button", { name: /Second selected alert/ })).toBeVisible();

  role = "Viewer";
  await page.reload();
  await expect(page.getByText("Human review: pending")).toBeVisible();
  await expect(page.getByRole("button", { name: "Find alerts to link" })).toHaveCount(0);
});
