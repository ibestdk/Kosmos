import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3116";
test.use({ baseURL });

test("Wave 2 loops: maintenance banner, active DNS probe check, unified log explorer, and markdown KB preview", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  let dnsChecked = false;

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/overview") return route.fulfill({ json: { demo: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 0, openIncidents: 0, activeMaintenance: 1, pendingApprovals: 0 } });
    if (path === "/api/v1/noc/maintenance/active") {
      return route.fulfill({
        json: {
          checkedAt: "2026-12-27T10:00:00Z",
          count: 1,
          items: [{ id: "mw-1", domain: "maintenance", site: "HQ-BKK", title: "Core switch firmware upgrade", status: "In Progress", createdBy: "operator", createdAt: "2026-12-27T09:00:00Z", updatedAt: "2026-12-27T09:00:00Z" }],
        },
      });
    }
    if (path === "/api/v1/noc/records/maintenance") {
      return route.fulfill({
        json: [{ id: "mw-1", domain: "maintenance", site: "HQ-BKK", title: "Core switch firmware upgrade", status: "In Progress", reference: "CHG-2041", createdBy: "operator", createdAt: "2026-12-27T09:00:00Z", updatedAt: "2026-12-27T09:00:00Z" }],
      });
    }
    if (path === "/api/v1/noc/records/dns-probe") {
      return route.fulfill({
        json: [{
          id: "dns-1",
          domain: "dns-probe",
          site: "HQ-BKK",
          title: "Primary API DNS",
          status: dnsChecked ? "Healthy" : "Degraded",
          reference: "api.example.org",
          metadata: { hostname: "api.example.org", latencyMs: dnsChecked ? 4.2 : null, resolvedIps: dnsChecked ? "192.0.2.10" : "" },
          createdBy: "operator",
          createdAt: "2026-12-27T09:00:00Z",
          updatedAt: "2026-12-27T09:00:00Z",
        }],
      });
    }
    if (path === "/api/v1/noc/dns/dns-1/check" && method === "POST") {
      dnsChecked = true;
      return route.fulfill({
        json: { hostname: "api.example.org", latencyMs: 4.2, matched: true, resolvedIps: ["192.0.2.10"], checkedAt: "2026-12-27T10:00:00Z" },
      });
    }
    if (path === "/api/v1/noc/records/saved-query") {
      return route.fulfill({
        json: [{ id: "sq-1", domain: "saved-query", site: "", title: "App 5xx errors", status: "Active", reference: "source=application&level=Error&hours=6&q=timeout", createdBy: "operator", createdAt: "2026-12-27T09:00:00Z", updatedAt: "2026-12-27T09:00:00Z" }],
      });
    }
    if (path === "/api/v1/noc/logs") {
      return route.fulfill({
        json: {
          source: url.searchParams.get("source") || "all",
          hours: 6,
          level: url.searchParams.get("level"),
          total: 1,
          buckets: Array.from({ length: 12 }, (_, i) => ({ at: `2026-12-27T0${i % 10}:00:00Z`, count: i === 11 ? 5 : 1 })),
          items: [{ id: "app:1", source: "application", at: "2026-12-27T09:58:00Z", level: "Error", origin: "checkout-api (HQ)", message: "Upstream timeout 504", requestId: "req-77" }],
        },
      });
    }
    if (path === "/api/v1/noc/records/knowledge") {
      return route.fulfill({
        json: [{
          id: "kb-1",
          domain: "knowledge",
          site: "HQ-BKK",
          title: "BGP Flap SOP",
          status: "Published",
          reference: "SOP-NOC-010",
          summary: "## Recovery Steps\n- [x] Check peer state\n```bash\nvtysh -c 'show ip bgp summary'\n```",
          metadata: { category: "sop" },
          createdBy: "operator",
          createdAt: "2026-12-27T09:00:00Z",
          updatedAt: "2026-12-27T09:00:00Z",
        }],
      });
    }
    return route.fulfill({ json: {} });
  });

  // 1. Maintenance active auto-suppression banner
  await page.goto("/noc/operations/maintenance-calendar");
  await expect(page.getByText("Active alert suppression (1 window)")).toBeVisible();
  await expect(page.locator(".noc-mw-banner")).toContainText("Core switch firmware upgrade");

  // 2. Active DNS probe check
  await page.goto("/noc/services/dns-monitoring");
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByText(/api\.example\.org: Healthy \(4\.2ms/)).toBeVisible();

  // 3. Saved Query -> Run in Log Explorer with histogram
  await page.goto("/noc/logs/saved-queries");
  await page.getByRole("button", { name: "Run in Explorer" }).click();
  await expect(page.getByRole("heading", { name: "Log Explorer" })).toBeVisible();
  await expect(page.getByLabel("Log volume over time")).toBeVisible();
  await expect(page.getByText("Upstream timeout 504")).toBeVisible();

  // 4. Knowledge Base safe Markdown preview + Copy button
  await page.goto("/noc/knowledge-base/sop");
  await page.getByRole("button", { name: "Read", exact: true }).click();
  await expect(page.getByText("Article preview · BGP Flap SOP")).toBeVisible();
  await expect(page.locator(".noc-markdown code")).toContainText("show ip bgp summary");
});
