import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3138";
test.use({ baseURL });

test("renders Latency & Packet Loss view on NOC route, distinguishes zero vs absent, switches sites/ranges, and isolates Viewer role", async ({ page }) => {
  let role: "Operator" | "Viewer" = "Operator";
  const telemetryRequests: { assetId: string; site: string; bucketMinutes: string }[] = [];
  let sitesCalled = 0;

  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === "/api/v1/auth/me") {
      await route.fulfill({ json: { username: role.toLowerCase(), role } });
      return;
    }
    if (path === "/api/v1/overview") {
      await route.fulfill({ json: { demo: false } });
      return;
    }
    if (path === "/api/v1/sites") {
      sitesCalled++;
      await route.fulfill({ status: 403, json: { error: "Forbidden" } });
      return;
    }
    if (path === "/api/v1/assets") {
      const site = url.searchParams.get("site") || "";
      const all = [
        {
          id: "asset-bkk",
          name: "edge-router-bkk",
          site: "fixture-bangkok",
          environment: "prod",
          tags: ["icmp"],
          status: "Healthy",
          lastSeen: "2026-12-26T10:02:00Z",
          demo: false,
          metrics: { occurredAt: "2026-12-26T10:00:00Z", latencyMs: 12.5, packetLossPct: 0 },
        },
        {
          id: "asset-cnx",
          name: "edge-router-cnx",
          site: "fixture-chiang-mai",
          environment: "prod",
          tags: ["icmp"],
          status: "Problem",
          lastSeen: "2026-12-26T10:02:00Z",
          demo: false,
          metrics: { occurredAt: "2026-12-26T10:00:00Z", latencyMs: null, packetLossPct: 25 },
        },
      ];
      const items = site ? all.filter(a => a.site === site) : all;
      await route.fulfill({ json: { items, total: items.length, page: 1, pageSize: 25 } });
      return;
    }
    const telemetryMatch = path.match(/^\/api\/v1\/assets\/([^/]+)\/telemetry$/);
    if (telemetryMatch) {
      const assetId = telemetryMatch[1];
      const site = url.searchParams.get("site") || "";
      const bucketMinutes = url.searchParams.get("bucketMinutes") || "5";
      telemetryRequests.push({ assetId, site, bucketMinutes });

      if (assetId === "asset-cnx") {
        await route.fulfill({
          json: {
            asset: { id: "asset-cnx", name: "edge-router-cnx", site: "fixture-chiang-mai", environment: "prod", status: "Problem" },
            from: "2026-12-26T09:00:00Z",
            until: "2026-12-26T10:00:00Z",
            bucketMinutes: Number(bucketMinutes),
            bucketCount: 2,
            maxBuckets: 500,
            maxWindowDays: 7,
            latencyAggregation: "mean-of-window-averages",
            packetLossAggregation: "raw-single-sample-only",
            truncated: false,
            series: [
              {
                probe: "proxy-cnx",
                target: "198.51.100.10",
                sourceKeys: ["icmppingloss[198.51.100.10,4,1000,56,500]"],
                latestLatencyMs: null,
                latestLatencyAt: null,
                latestPacketLossPct: 25,
                latestPacketLossAt: "2026-12-26T09:59:00Z",
                totalLatencySamples: 0,
                totalPacketLossSamples: 1,
                buckets: [
                  { start: "2026-12-26T09:59:00Z", end: "2026-12-26T10:00:00Z", latencyMs: null, latencySamples: 0, packetLossPct: 25, packetLossSamples: 1, packetLossUnavailable: false },
                ],
              },
            ],
          },
        });
        return;
      }

      const wide = Number(bucketMinutes) >= 30;
      await route.fulfill({
        json: {
          asset: { id: "asset-bkk", name: "edge-router-bkk", site: "fixture-bangkok", environment: "prod", status: "Healthy" },
          from: "2026-12-26T09:00:00Z",
          until: "2026-12-26T10:00:00Z",
          bucketMinutes: Number(bucketMinutes),
          bucketCount: 3,
          maxBuckets: 500,
          maxWindowDays: 7,
          latencyAggregation: "mean-of-window-averages",
          packetLossAggregation: "raw-single-sample-only",
          truncated: false,
          series: [
            {
              probe: "proxy-bkk",
              target: "192.0.2.10",
              sourceKeys: ["icmppingloss[192.0.2.10,4,1000,56,500]", "icmppingsec[192.0.2.10,4,1000,56,500,avg]"],
              latestLatencyMs: 12.5,
              latestLatencyAt: "2026-12-26T09:58:00Z",
              latestPacketLossPct: 0,
              latestPacketLossAt: "2026-12-26T09:58:00Z",
              totalLatencySamples: 1,
              totalPacketLossSamples: wide ? 3 : 2,
              buckets: wide
                ? [
                    { start: "2026-12-26T09:30:00Z", end: "2026-12-26T10:00:00Z", latencyMs: 12.5, latencySamples: 1, packetLossPct: null, packetLossSamples: 3, packetLossUnavailable: true },
                  ]
                : [
                    { start: "2026-12-26T09:58:00Z", end: "2026-12-26T09:59:00Z", latencyMs: 12.5, latencySamples: 1, packetLossPct: 0, packetLossSamples: 1, packetLossUnavailable: false },
                    { start: "2026-12-26T09:59:00Z", end: "2026-12-26T10:00:00Z", latencyMs: null, latencySamples: 0, packetLossPct: 100, packetLossSamples: 1, packetLossUnavailable: false },
                  ],
            },
          ],
        },
      });
      return;
    }
    await route.fulfill({ json: [] });
  });

  await page.goto("/noc/network/latency-and-packet-loss");
  await expect(page.getByRole("heading", { name: "Latency & Packet Loss", exact: true })).toBeVisible();
  const nocNav = page.getByRole("navigation", { name: "NOC navigation" });
  await expect(nocNav.getByRole("link", { name: "Latency & Packet Loss", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("img", { name: /ICMP latency history in milliseconds/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /ICMP packet loss history in percent/ })).toBeVisible();
  await expect(page.getByText("12.5 ms").first()).toBeVisible();
  await expect(page.getByText("0.0%").first()).toBeVisible();

  // Table view distinguishes measured 0.0% loss, 100.0% loss, and No sample latency
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await expect(page.getByRole("table").getByText("No sample", { exact: true })).toBeVisible();
  await expect(page.getByRole("table").getByText("0.0%", { exact: true })).toBeVisible();
  await expect(page.getByRole("table").getByText("100.0%", { exact: true })).toBeVisible();

  // Switch time range to Last 7 days -> renders multi-window unavailable banner
  await page.getByLabel("Telemetry time range").selectOption("168");
  await expect(page).toHaveURL(/hours=168/);
  await expect(page.getByText(/marked unavailable rather than averaged/)).toBeVisible();
  await expect(page.getByRole("table").getByText("Unavailable (multiple windows)")).toBeVisible();

  // Switch site to fixture-chiang-mai and verify site parameter persists across reload
  await page.getByLabel("Filter by site").selectOption("fixture-chiang-mai");
  await expect(page).toHaveURL(/site=fixture-chiang-mai/);
  await expect(page.getByText("25.0%").first()).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Filter by site")).toHaveValue("fixture-chiang-mai");
  expect(telemetryRequests.some(r => r.assetId === "asset-cnx" && r.site === "fixture-chiang-mai")).toBe(true);

  // Viewer role can read telemetry without calling Admin-only /sites
  role = "Viewer";
  sitesCalled = 0;
  await page.goto("/noc/network/latency-and-packet-loss");
  await expect(page.getByRole("heading", { name: "Latency & Packet Loss", exact: true })).toBeVisible();
  expect(sitesCalled).toBe(0);
});
