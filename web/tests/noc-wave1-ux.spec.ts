import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3115";
test.use({ baseURL });

test("Wave 1 UX: sidebar search, pin favorites, Ctrl+K palette, inline record edit, and dedicated presets", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  const records: Array<Record<string, unknown>> = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      domain: "ipam-subnet",
      site: "HQ-BKK",
      title: "Office Core VLAN 100",
      status: "Active",
      owner: "operator",
      reference: "VLAN 100 · 10.20.100.0/24",
      summary: "Primary office subnet",
      effectiveAt: null,
      expiresAt: null,
      metadata: { vlanId: 100, gateway: "10.20.100.1", utilizationPct: 42 },
      createdBy: "operator",
      createdAt: "2026-12-27T08:00:00Z",
      updatedAt: "2026-12-27T08:00:00Z",
    },
  ];
  let putCalls = 0;

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === "/api/v1/auth/me") {
      return route.fulfill({ json: { username: "operator", role: "Operator" } });
    }
    if (path === "/api/v1/overview") {
      return route.fulfill({
        json: {
          now: "2026-12-27T10:00:00Z",
          freshness: "2026-12-27T09:45:00Z",
          hours: 24,
          active: 3,
          assets: 4,
          availability: 99.95,
          security: 0,
          openIncidents: 2,
          latestReceived: "2026-12-27T09:59:00Z",
          severity: [{ severity: 3, count: 3 }],
          states: [{ status: "Healthy", count: 4 }],
          trend: [],
          top: [],
          recentIncidents: [],
          integrations: [],
          ai: { calls: 1, cost: 0.001 },
          demo: false,
        },
      });
    }
    if (path === "/api/v1/overview/layout") return route.fulfill({ json: null });
    if (path === "/api/v1/noc/nav-counts") {
      return route.fulfill({ json: { activeAlerts: 3, openIncidents: 2, activeMaintenance: 1, pendingApprovals: 4 } });
    }
    if (path === "/api/v1/assets") {
      return route.fulfill({
        json: {
          items: [
            { id: "a1", name: "core-sw-01", site: "HQ-BKK", environment: "Prod", status: "Healthy", lastSeen: "2026-12-27T09:59:00Z", tags: [], metrics: { latencyMs: 4.2, packetLossPct: 0, networkBps: 50_000_000 } },
          ],
          total: 1,
          page: 1,
          pageSize: 50,
        },
      });
    }
    if (path === "/api/v1/operations/services") {
      return route.fulfill({
        json: [
          { service: { id: "s1", name: "Checkout API", site: "HQ-BKK", status: "Healthy", target: 99.9, availability: 99.95, burnHour: 0.4, atRisk: false, targetMissed: false } },
        ],
      });
    }
    if (path === "/api/v1/incidents") {
      return route.fulfill({
        json: {
          items: [{ id: "inc-1", title: "Core link jitter", status: "Open", priority: 3, owner: "operator", openedAt: "2026-12-27T09:00:00Z" }],
          total: 1,
          page: 1,
          pageSize: 25,
        },
      });
    }
    if (path === "/api/v1/noc/ai-insights") {
      return route.fulfill({ json: { aiEnabled: true, autoTriage: false, primaryModel: "openai/gpt-4o-mini", calls24h: 2, cost24h: 0.002, analyses: [], alertPatterns: [] } });
    }
    if (path === "/api/v1/noc/logs") {
      return route.fulfill({ json: { source: "system", total: 1, items: [{ id: "act-1", source: "system", at: "2026-12-27T09:55:00Z", level: "Info", origin: "operator", message: "Updated maintenance window" }] } });
    }
    if (path === "/api/v1/noc/records/ipam-subnet" && method === "GET") {
      return route.fulfill({ json: records });
    }
    if (path.startsWith("/api/v1/noc/records/ipam-subnet/") && method === "PUT") {
      putCalls += 1;
      const body = route.request().postDataJSON() as Record<string, unknown>;
      records[0] = { ...records[0], ...body, updatedAt: "2026-12-27T10:01:00Z" };
      return route.fulfill({ json: records[0] });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc/network/vlan-and-ipam");
  await expect(page.getByRole("heading", { name: "VLAN & IPAM" })).toBeVisible();
  await expect(page.getByText("VLAN ID: 100")).toBeVisible();

  // Inline Edit existing record via PUT
  await page.getByRole("button", { name: "Edit Office Core VLAN 100" }).click();
  await expect(page.getByText("Edit record · Office Core VLAN 100")).toBeVisible();
  await page.getByLabel("Title").fill("Office Core VLAN 100 (Updated)");
  await page.getByRole("button", { name: "Update record" }).click();
  await expect(page.getByText("Office Core VLAN 100 (Updated)")).toBeVisible();
  expect(putCalls).toBe(1);

  // Sidebar live search + pin favorite
  const filterBox = page.getByLabel("Filter NOC menus");
  await filterBox.fill("SLA / SLO");
  await expect(page.getByRole("link", { name: "SLA / SLO", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Pin SLA / SLO" }).click();
  await page.getByRole("button", { name: "Clear menu filter" }).click();
  await expect(page.locator(".noc-pinned-group")).toContainText("SLA / SLO");

  // Ctrl+K Command Palette -> jump to SLA / SLO
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Quick navigation" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Jump to NOC menu, asset, service, or incident").fill("SLA / SLO");
  await dialog.getByRole("option", { name: /SLA \/ SLO/ }).click();
  await expect(page.getByRole("heading", { name: "SLA / SLO" })).toBeVisible();
  await expect(page.getByText("Checkout API")).toBeVisible();

  // Operator access to AI Overview & Operation Records
  await page.goto("/noc/ai-assistant/ai-overview");
  await expect(page.getByRole("heading", { name: "AI Overview" })).toBeVisible();
  await expect(page.getByText("openai/gpt-4o-mini")).toBeVisible();

  await page.goto("/noc/operations/operation-records");
  await expect(page.getByRole("heading", { name: "Operation Records" })).toBeVisible();
  await expect(page.getByText("Updated maintenance window")).toBeVisible();
});
