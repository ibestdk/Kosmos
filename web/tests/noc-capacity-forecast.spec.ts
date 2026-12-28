import { expect, test } from "@playwright/test";

const baseUrl = (process.env.KOSMOS_URL || "http://127.0.0.1:8080").replace(/\/$/, "");

test("Capacity Planning renders Linear Regression Days-to-Full Forecast and trend SVG", async ({ page }) => {
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p.endsWith("/auth/me")) {
      return route.fulfill({ json: { id: "u1", username: "admin", role: "Admin", sites: [] } });
    }
    if (p.endsWith("/setup/wizard")) {
      return route.fulfill({ json: { needsSetup: false } });
    }
    if (p.endsWith("/overview")) {
      return route.fulfill({ json: { demo: false } });
    }
    if (p.endsWith("/noc/capacity")) {
      return route.fulfill({
        json: {
          summary: { totalAssets: 2, critical: 1, watch: 1, noTelemetry: 0 },
          items: [
            { id: "a1", name: "ceph-storage-01", site: "BKK-DC1", pressure: "Critical", sampleCount: 24, avgCpu: 42, maxCpu: 60, avgRam: 72, maxRam: 81, maxDisk: 84 },
          ],
        },
      });
    }
    if (p.endsWith("/noc/capacity/forecast")) {
      return route.fulfill({
        json: {
          days: 14,
          site: null,
          sites: ["BKK-DC1", "CNX-EDGE"],
          generatedAt: "2026-12-28T05:00:00Z",
          summary: {
            totalAssets: 2,
            critical30d: 1,
            warning30d: 1,
            growingDiskCount: 2,
            growingRamCount: 1,
            growingCpuCount: 0,
          },
          items: [
            {
              id: "a1",
              name: "ceph-storage-01",
              site: "BKK-DC1",
              status: "Healthy",
              dominantMetric: "disk",
              risk: "Critical",
              daysTo90Pct: 4,
              daysTo100Pct: 10,
              disk: {
                metric: "disk",
                points: 14,
                currentPct: 84,
                slopePerDay: 1.5,
                projected7dPct: 94.5,
                projected30dPct: 100,
                daysTo90Pct: 4,
                daysTo100Pct: 10,
                risk: "Critical",
                series: [
                  { dayOffset: 0, at: "2026-12-14T00:00:00Z", value: 63 },
                  { dayOffset: 7, at: "2026-12-21T00:00:00Z", value: 73.5 },
                  { dayOffset: 14, at: "2026-12-28T00:00:00Z", value: 84 },
                ],
              },
              ram: {
                metric: "ram",
                points: 14,
                currentPct: 72,
                slopePerDay: 0.4,
                projected7dPct: 74.8,
                projected30dPct: 84,
                daysTo90Pct: 45,
                daysTo100Pct: 70,
                risk: "Stable",
                series: [
                  { dayOffset: 0, at: "2026-12-14T00:00:00Z", value: 66.4 },
                  { dayOffset: 14, at: "2026-12-28T00:00:00Z", value: 72 },
                ],
              },
              cpu: {
                metric: "cpu",
                points: 14,
                currentPct: 42,
                slopePerDay: 0,
                projected7dPct: 42,
                projected30dPct: 42,
                daysTo90Pct: null,
                daysTo100Pct: null,
                risk: "Stable",
                series: [{ dayOffset: 14, at: "2026-12-28T00:00:00Z", value: 42 }],
              },
            },
          ],
        },
      });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto(baseUrl + "/noc/reports-and-analytics/capacity-planning");
  await expect(page.getByRole("heading", { name: "Capacity Forecasting & Days-to-Full Predictor" })).toBeVisible();
  await expect(page.getByLabel("Forecast summary")).toContainText("Disk 2 · RAM 1 · CPU 0");
  await expect(page.getByText("+1.50%/d")).toBeVisible();
  await expect(page.getByText("4d", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "ceph-storage-01 Disk historical and 30-day linear forecast" })).toBeVisible();

  await page.getByLabel("Selected asset forecast projection").getByRole("button", { name: "RAM" }).click();
  await expect(page.getByRole("img", { name: "ceph-storage-01 RAM historical and 30-day linear forecast" })).toBeVisible();
});
