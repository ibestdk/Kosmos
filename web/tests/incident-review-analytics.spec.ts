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

test("SOC Incident Reports applies one UTC period to both list and all-page metrics", async ({ page }) => {
  const paths: URL[] = [];
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    paths.push(url);
    if (url.pathname.endsWith("/auth/me")) return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (url.pathname.endsWith("/incidents/metrics")) return route.fulfill({ json: {
      summary: { total: 43, acknowledgedSampleCount: 12, resolvedSampleCount: 0,
        meanAcknowledgeSeconds: 3600, meanResolveSeconds: null },
    } });
    if (url.pathname.endsWith("/incidents")) return route.fulfill({ json: { page: 1, pageSize: 25, total: 43, items: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto("/?view=soc-incident-reports&q=router&status=Open&page=2");
  await page.getByLabel("Opened from (UTC)").fill("2026-01-01T00:00");
  await page.getByLabel("Opened before (UTC)").fill("2026-02-01T00:00");
  await page.getByRole("button", { name: "Apply report period" }).click();
  await expect(page.getByText("12 eligible samples", { exact: true })).toBeVisible();
  await expect(page.getByText("0 eligible samples", { exact: true })).toBeVisible();
  const metrics = paths.find(url => url.pathname.endsWith("/incidents/metrics"));
  expect(metrics?.searchParams.get("page")).toBeNull();
  expect(metrics?.searchParams.get("q")).toBe("router");
  expect(paths.some(url => url.pathname.endsWith("/incidents") && url.searchParams.get("from") === metrics?.searchParams.get("from"))).toBe(true);
});

test("closed incidents can start a review without replacing existing resolution notes", async ({ page }) => {
  let resolution = "";
  let writes = 0;
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    switch (new URL(route.request().url()).pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: "operator", role: "Operator" } });
      case "/api/v1/incidents/i1":
        if (route.request().method() === "POST") {
          writes++;
          resolution = route.request().postDataJSON().resolution;
          return route.fulfill({ json: {} });
        }
        return route.fulfill({ json: {
          incident: { id: "i1", title: "Review sample", status: "Closed", priority: 3, resolution },
          alerts: [], assets: [], services: [], activity: [],
        } });
      case "/api/v1/noc/records/knowledge":
        return route.fulfill({ json: [] });
      default:
        return route.fulfill({ json: {} });
    }
  });
  await page.goto("/?view=incident&id=i1");
  const insert = page.getByRole("button", { name: "Insert post-incident review template" });
  const notes = page.getByRole("textbox", { name: "Resolution", exact: true });
  await insert.click();
  await expect(notes).toHaveValue(/What happened:\n\nImpact:/);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Add your review notes or clear the template before saving.")).toBeVisible();
  expect(writes).toBe(0);
  await notes.fill("What happened:\nThe monitor reported an interruption.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(notes).toHaveValue(/reported an interruption/);
  await expect(insert).toBeDisabled();
  expect(writes).toBe(1);
});
