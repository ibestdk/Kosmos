import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3137";
test.use({ baseURL });

test("NOC Incident War Room renders Blast-Radius flow, ±15m correlated telemetry, and interactive checklist", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  let stepDone = false;

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/auth/csrf") return route.fulfill({ json: { token: "csrf-ok" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 3, openIncidents: 1, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/incidents") return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } });
    if (path === "/api/v1/noc/war-room" && method === "GET") {
      return route.fulfill({
        json: {
          incident: { id: "inc-1", title: "Core WAN Gateway Packet Drop", priority: 4, status: "Open", owner: "best-noc", openedAt: "2026-12-28T03:00:00Z" },
          queue: [{ id: "inc-1", title: "Core WAN Gateway Packet Drop", priority: 4, status: "Open", openedAt: "2026-12-28T03:00:00Z" }],
          alerts: [{ id: "al-1", title: "High packet loss on WAN1", source: "zabbix", site: "HQ-BKK", severity: 4, sourceStatus: "Active", assetId: "as-1", lastSeen: "2026-12-28T03:00:00Z" }],
          assets: [{ id: "as-1", name: "opnsense-bkk-01", site: "HQ-BKK", status: "Problem", group: "Firewall" }],
          services: [{ id: "sv-1", name: "Checkout API", site: "HQ-BKK", target: 99.9 }],
          correlated: { windowFrom: "2026-12-28T02:45:00Z", windowTo: "2026-12-28T03:15:00Z", concurrentAlerts: 5, firewallBlocks: 420, haproxy5xx: 18, traefik5xx: 4 },
          checklist: [
            { step: "Confirm scope & affected sites/services", done: stepDone },
            { step: "Apply mitigation or failover routing", done: false },
          ],
          timeline: [{ id: 1, at: "2026-12-28T03:01:00Z", actor: "best-noc", action: "Opened", detail: "Escalated to War Room" }],
        },
      });
    }
    if (path === "/api/v1/noc/war-room/inc-1/checklist" && method === "POST") {
      stepDone = true;
      return route.fulfill({ json: { id: "inc-1", checklist: ["Confirm scope & affected sites/services"] } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc/incident-management/root-cause-analysis");
  await expect(page.getByRole("heading", { name: "NOC Incident War Room & Blast-Radius Command" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Animated incident blast-radius impact graph" })).toBeVisible();
  await expect(page.getByText("420")).toBeVisible();
  await expect(page.getByText("0/2 done")).toBeVisible();

  await page.getByRole("button", { name: "Confirm scope & affected sites/services" }).click();
  await expect(page.getByText("1/2 done")).toBeVisible();
});
