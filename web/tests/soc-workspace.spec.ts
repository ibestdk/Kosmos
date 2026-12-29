import { expect, test, type Page } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

async function mockSoc(page: Page, role: "Admin" | "Operator" | "Viewer", empty = false) {
  const requests: URL[] = [];
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    requests.push(url);
    switch (url.pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: role.toLowerCase(), role, version: "0.25.2" } });
      case "/api/v1/overview/source-widgets/wazuh-rules":
        return route.fulfill({ json: empty ? [] : [{ key: "5710", label: "Example observed alert", value: 8 }] });
      case "/api/v1/overview/firewall":
        return route.fulfill({ json: { enabled: true, blockedCount: 120, idsCount: 4, blocked: [], repeated: [], recent: [] } });
      case "/api/v1/ingress/fleet":
        return route.fulfill({ json: { hours: 24, summary: { totalNodes: 2, onlineNodes: 2, offlineNodes: 0, totalRoutes: 100, totalFiles: 100, totalErrors: 0, totalRequests: 500, total5xx: 0, totalSuspicious: 6 }, nodes: [] } });
      case "/api/v1/netbird/forensics/flows":
        return route.fulfill({ json: { hours: 24, totalReturned: 0, summary: { internalCount: 0, externalCount: 2, anomalyCount: 1, totalBytes: 0 }, items: [] } });
      case "/api/v1/alerts":
      case "/api/v1/incidents":
      case "/api/v1/auth-audit":
      case "/api/v1/audit":
      case "/api/v1/jobs":
        return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } });
      case "/api/v1/firewall/events":
        return route.fulfill({ json: { enabled: false, totals: [], items: [] } });
      case "/api/v1/threat-intelligence":
        return route.fulfill({ json: { indicators: [], limit: 1000 } });
      case "/api/v1/noc/war-room":
        return route.fulfill({ json: { queue: [], checklist: [], incident: null } });
      case "/api/v1/integrations":
      case "/api/v1/sites":
      case "/api/v1/operations/correlations":
      case "/api/v1/operations/notices":
        return route.fulfill({ json: [] });
      default:
        return route.fulfill({ json: {} });
    }
  });
  return requests;
}

test("Admin can open the SOC workspace with dedicated SocSidebar, scoped Wazuh alerts and review/report views", async ({ page }) => {
  const requests = await mockSoc(page, "Admin");
  await page.goto("/?view=soc-dashboard&hours=72");
  const nav = page.getByRole("navigation", { name: "SOC navigation" });
  await expect(nav.getByRole("button", { name: "Login audit" })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Activity audit" })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Suricata evidence" })).toBeVisible();
  await page.getByRole("button", { name: /Example observed alert/ }).click();
  await expect(page.getByRole("heading", { name: "Security operations" })).toBeVisible();
  await expect(page.getByLabel("Rule ID")).toHaveValue("5710");
  await expect.poll(() => requests.findLast(url => url.pathname === "/api/v1/alerts")?.searchParams.get("hours")).toBe("72");
  await page.reload();
  await expect(page.getByLabel("Rule ID")).toHaveValue("5710");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "SOC Dashboard" })).toBeVisible();
  await nav.getByRole("button", { name: "Post-Incident Review" }).click();
  await expect(page.getByRole("heading", { name: "Post-Incident Review", exact: true })).toBeVisible();
  await expect.poll(() => requests.findLast(url => url.pathname === "/api/v1/incidents")?.searchParams.get("status")).toBe("Closed");
  await nav.getByRole("button", { name: "Incident Reports" }).click();
  await page.getByRole("textbox", { name: "Search", exact: true }).fill("review notes");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/view=soc-incident-reports/);
  await expect(page.getByRole("heading", { name: "Incident Reports" })).toBeVisible();
});

for (const role of ["Operator", "Viewer"] as const) {
  test(`${role} sees only allowed SOC Sidebar entries and honest empty rule state`, async ({ page }) => {
    const requests = await mockSoc(page, role, true);
    await page.goto("/?view=soc-dashboard");
    const nav = page.getByRole("navigation", { name: "SOC navigation" });
    await expect(nav.getByRole("button", { name: "Wazuh alerts", exact: true })).toBeVisible();
    await expect(nav.getByRole("button", { name: "Login audit" })).toHaveCount(0);
    await expect(nav.getByRole("button", { name: "IP Investigation" })).toHaveCount(role === "Operator" ? 1 : 0);
    await expect(page.getByText("No Wazuh rule groups were reported in this window.")).toBeVisible();
    expect(requests.every(url => !url.pathname.includes("/audit"))).toBe(true);
    await page.goto("/?view=soc&rule=5710");
    await expect(page.getByLabel("Rule ID")).toHaveValue("5710");
  });
}
