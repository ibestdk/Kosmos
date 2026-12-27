import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3103";
test.use({ baseURL });

test("renders interactive WorldMap with zoom, pan, reset, keyboard controls, and polished dashboard widgets", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") {
      await route.fulfill({ json: { username: "admin", role: "Admin" } });
      return;
    }
    if (path === "/api/v1/setup/wizard") {
      await route.fulfill({ json: { needsSetup: false } });
      return;
    }
    if (path === "/api/v1/overview/layout") {
      await route.fulfill({ json: null });
      return;
    }
    if (path === "/api/v1/overview") {
      await route.fulfill({
        json: {
          now: "2026-12-26T16:00:00Z",
          freshness: "2026-12-26T15:45:00Z",
          hours: 24,
          active: 7,
          assets: 18,
          availability: 99.4,
          security: 142,
          openIncidents: 2,
          latestReceived: "2026-12-26T15:59:00Z",
          demo: false,
          severity: [
            { severity: 4, count: 1 },
            { severity: 3, count: 3 },
            { severity: 2, count: 3 },
          ],
          states: [
            { status: "Healthy", count: 16 },
            { status: "Problem", count: 2 },
          ],
          trend: [
            { date: "2026-12-26T00:00:00Z", hour: 14, count: 5 },
            { date: "2026-12-26T00:00:00Z", hour: 15, count: 9 },
          ],
          top: [{ id: "a1", name: "edge-fw-01", count: 4 }],
          recentIncidents: [{ id: "i1", title: "Suspicious inbound burst", status: "Open", priority: 3, openedAt: "2026-12-26T15:10:00Z", demo: false }],
          integrations: [{ id: "int1", name: "Wazuh HQ", source: "wazuh", instance: "hq", site: "HQ", environment: "prod", lastReceived: "2026-12-26T15:58:00Z", lastProcessed: "2026-12-26T15:58:05Z", demo: false }],
          ai: { calls: 3, cost: 0.0042 },
        },
      });
      return;
    }
    if (path === "/api/v1/overview/connections") {
      await route.fulfill({
        json: {
          countries: [
            { country: "TH", count: 84 },
            { country: "US", count: 38 },
            { country: "DE", count: 20 },
          ],
          total: 142,
          unknown: 0,
          geoIpConfigured: true,
          maxMindAttribution: false,
          dbIpAttribution: false,
        },
      });
      return;
    }
    await route.fulfill({ json: [] });
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Operations overview" })).toBeVisible();

  const mapArticle = page.getByRole("article", { name: "Connection origins" });
  const canvas = mapArticle.getByRole("img", { name: "World map of connection origins by country" });
  await expect(canvas).toBeVisible();

  const zoomIn = mapArticle.getByRole("button", { name: "Zoom in map" });
  const zoomOut = mapArticle.getByRole("button", { name: "Zoom out map" });
  const reset = mapArticle.getByRole("button", { name: "Reset map view" });

  await expect(mapArticle.getByText("100%")).toBeVisible();
  await expect(zoomOut).toBeDisabled();
  await expect(reset).toBeDisabled();

  // Zoom in via button, drag to pan, then reset.
  await zoomIn.click();
  await expect(mapArticle.getByText("140%")).toBeVisible();
  await expect(reset).toBeEnabled();
  await expect(canvas).toHaveAttribute("data-zoomed", "true");

  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 - 40, { steps: 6 });
  await page.mouse.up();
  await expect(canvas).toHaveAttribute("data-zoomed", "true");

  // Keyboard zoom and reset
  await canvas.focus();
  await page.keyboard.press("+");
  await expect(mapArticle.getByText("189%")).toBeVisible();
  await page.keyboard.press("0");
  await expect(mapArticle.getByText("100%")).toBeVisible();
  await expect(reset).toBeDisabled();

  // Country selection in ranking list still works cleanly.
  const thailand = mapArticle.getByRole("button", { name: /Thailand/ });
  await thailand.click();
  await expect(thailand).toHaveAttribute("aria-pressed", "true");

  // Customize dashboard edit mode renders cleanly.
  await page.getByRole("button", { name: "Customize dashboard" }).click();
  await expect(page.getByRole("button", { name: "Move or resize Connection origins", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
});
