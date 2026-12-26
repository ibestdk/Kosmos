import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3107";
test.use({ baseURL });

test("renders Post-Incident Review analytics, missing-resolution badge, and Incident Reports summary", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") { await route.fulfill({ json: { username: "operator", role: "Operator" } }); return; }
    if (path === "/api/v1/overview") { await route.fulfill({ json: { demo: false } }); return; }
    if (path === "/api/v1/incidents") {
      await route.fulfill({
        json: {
          items: [
            {
              id: "i1", title: "Core switch outage", status: "Closed", priority: 4, owner: "ops",
              openedAt: "2026-12-26T10:00:00Z", acknowledgedAt: "2026-12-26T10:20:00Z", closedAt: "2026-12-26T12:00:00Z",
              resolution: "Replaced SFP optic.", analysisDecision: "Approved", demo: false,
            },
            {
              id: "i2", title: "Undocumented closure", status: "Closed", priority: 2, owner: "ops",
              openedAt: "2026-12-26T13:00:00Z", closedAt: "2026-12-26T15:00:00Z",
              resolution: "", demo: false,
            },
          ],
          total: 2, page: 1, pageSize: 25,
        },
      });
      return;
    }
    await route.fulfill({ json: [] });
  });

  await page.goto("/noc/incident-management/post-incident-review");
  await expect(page.getByRole("heading", { name: "Post-Incident Review", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Post-incident review summary" })).toBeVisible();
  await expect(page.getByText("20 min")).toBeVisible();
  await expect(page.getByText("2.0 hours")).toBeVisible();
  await expect(page.getByText("50%")).toBeVisible();
  await expect(page.getByText("Needs resolution", { exact: true })).toBeVisible();

  await page.goto("/noc/reports-and-analytics/incident-reports");
  await expect(page.getByRole("heading", { name: "Incident report summary" })).toBeVisible();
});
