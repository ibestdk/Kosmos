import { expect, test } from "@playwright/test";

const baseUrl = (process.env.KOSMOS_URL || "http://127.0.0.1:8080").replace(/\/$/, "");

test("Shift Handover renders Automated Command Board, compiled watchlist, and sign-off persistence", async ({ page }) => {
  const signoffs = [
    {
      id: "so-1",
      shiftName: "Evening → Night",
      site: "All Sites",
      outgoingEngineer: "noc-lead",
      incomingEngineer: "admin",
      checklistVerified: true,
      openIncidentsCount: 1,
      activeHighAlertsCount: 1,
      degradedProbesCount: 1,
      problemAssetsCount: 1,
      notes: "Monitoring ISP1 latency spike.",
      signedAt: "2026-12-28T00:00:00Z",
    },
  ];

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
    if (p.endsWith("/operations/duty")) {
      return route.fulfill({ json: [] });
    }
    if (p.endsWith("/incidents")) {
      return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } });
    }
    if (p.endsWith("/operations/notices")) {
      return route.fulfill({ json: [] });
    }
    if (p.endsWith("/operations/health")) {
      return route.fulfill({ json: { issues: [], auditForwarding: false, notificationForwarding: false, autoTriage: false } });
    }
    if (p.endsWith("/noc/shift-handover/brief")) {
      return route.fulfill({
        json: {
          generatedAt: "2026-12-28T06:00:00Z",
          site: null,
          sites: ["BKK-DC1"],
          kpis: {
            activeHighAlerts: 1,
            openIncidents: 1,
            unacknowledgedIncidents: 0,
            upcomingMaintenance: 1,
            degradedProbes: 1,
            problemAssets: 1,
          },
          activeHighAlerts: [
            { id: "al-1", title: "ISP1 Packet Loss > 5%", site: "BKK-DC1", source: "zabbix", severity: 4, lastSeen: "2026-12-28T05:55:00Z" },
          ],
          openIncidents: [],
          upcomingMaintenance: [],
          degradedProbes: [
            { id: "pr-1", title: "Edge TLS Gateway", site: "BKK-DC1", status: "Degraded", sslDaysRemaining: 6, lastError: "Certificate expiring soon" },
          ],
          problemAssets: [
            { id: "as-1", name: "bkk-wan-gw01", site: "BKK-DC1", status: "Problem" },
          ],
          recentSignoffs: signoffs,
        },
      });
    }
    if (p.endsWith("/noc/shift-handover/signoff") && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { shiftName: string; incomingEngineer: string; notes?: string };
      const created = {
        id: "so-2",
        shiftName: body.shiftName,
        site: "All Sites",
        outgoingEngineer: "admin",
        incomingEngineer: body.incomingEngineer,
        checklistVerified: true,
        openIncidentsCount: 1,
        activeHighAlertsCount: 1,
        degradedProbesCount: 1,
        problemAssetsCount: 1,
        notes: body.notes ?? "",
        signedAt: "2026-12-28T06:05:00Z",
      };
      signoffs.unshift(created);
      return route.fulfill({ status: 201, json: created });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto(baseUrl + "/noc/operations/shift-handover");
  await expect(page.getByRole("heading", { name: "Automated Shift Handover Command Board & Sign-Off Log" })).toBeVisible();
  await expect(page.getByLabel("Auto-compiled watchlist")).toContainText("ISP1 Packet Loss > 5%");
  await expect(page.getByLabel("Auto-compiled watchlist")).toContainText("SSL 6d");

  await page.locator('input[name="incomingEngineer"]').fill("somchai.noc");
  await page.getByRole("button", { name: "Sign off shift handover" }).click();
  await expect(page.getByLabel("Shift handover sign-off form").getByRole("status")).toContainText("signed off to somchai.noc");
  await expect(page.locator("table").getByText("somchai.noc")).toBeVisible();
});
