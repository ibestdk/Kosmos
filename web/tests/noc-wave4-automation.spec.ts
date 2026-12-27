import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3118";
test.use({ baseURL });

test("Wave 4 automation: topology zoom/layers, workflow run, scheduled report digest, webhook test, and RBAC matrix", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "admin", role: "Admin" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/overview") return route.fulfill({ json: { demo: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 1, openIncidents: 1, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/noc/topology") {
      return route.fulfill({
        json: {
          site: null,
          sites: ["HQ-BKK"],
          assets: [{ id: "a1", name: "core-sw-01", site: "HQ-BKK", environment: "Prod", status: "Healthy", lastSeen: "2026-12-27T10:00:00Z", tags: [] }],
          services: [{ id: "s1", name: "Checkout API", site: "HQ-BKK", dependencyAssetIds: ["a1"] }],
          proxyBindings: [{ serviceId: "s1", firewall: "fw-hq", backend: "be-api" }],
          trafficBindings: [],
        },
      });
    }
    if (path === "/api/v1/noc/records/workflow") {
      return route.fulfill({
        json: [{ id: "wf-1", domain: "workflow", site: "HQ-BKK", title: "Shift Diagnostic Snapshot", status: "Active", reference: "kosmos-builtin", metadata: { category: "workflow", actionType: "diagnostic-snapshot" }, createdBy: "admin", createdAt: "2026-12-27T09:00:00Z", updatedAt: "2026-12-27T09:00:00Z" }],
      });
    }
    if (path === "/api/v1/noc/workflows/wf-1/run" && method === "POST") {
      return route.fulfill({ json: { durationMs: 12.4, outputSummary: "Diagnostic snapshot: 5 assets, 1 active alerts, 1 open incidents." } });
    }
    if (path === "/api/v1/noc/records/workflow-run") {
      return route.fulfill({
        json: [{ id: "run-1", domain: "workflow-run", site: "HQ-BKK", title: "Run: Shift Diagnostic Snapshot", status: "Completed", owner: "admin", summary: "Diagnostic snapshot: 5 assets", metadata: { actionType: "diagnostic-snapshot", durationMs: 12.4 }, createdBy: "admin", createdAt: "2026-12-27T10:00:00Z", updatedAt: "2026-12-27T10:00:00Z" }],
      });
    }
    if (path === "/api/v1/jobs") return route.fulfill({ json: [] });
    if (path === "/api/v1/noc/records/scheduled-report") {
      return route.fulfill({
        json: [{ id: "rep-1", domain: "scheduled-report", site: "HQ-BKK", title: "Daily Executive Digest", status: "Active", reference: "Daily 08:00 UTC", createdBy: "admin", createdAt: "2026-12-27T09:00:00Z", updatedAt: "2026-12-27T09:00:00Z" }],
      });
    }
    if (path === "/api/v1/noc/reports/scheduled/rep-1/run" && method === "POST") {
      return route.fulfill({
        json: { generatedAt: "2026-12-27T10:00:00Z", reportTitle: "Daily Executive Digest", site: "HQ-BKK", summary: "HQ-BKK: 5 assets (0 problem), 2 services, 1 active alerts, 1 open incidents.", metrics: { totalAssets: 5, problemAssets: 0, services: 2, activeAlerts: 1, openIncidents: 1 } },
      });
    }
    if (path === "/api/v1/noc/records/webhook-endpoint") {
      return route.fulfill({
        json: [{ id: "wh-1", domain: "webhook-endpoint", site: "", title: "Pager Bridge", status: "Active", reference: "https://hooks.example.org/kosmos", metadata: { url: "https://hooks.example.org/kosmos", events: "incident.created" }, createdBy: "admin", createdAt: "2026-12-27T09:00:00Z", updatedAt: "2026-12-27T09:00:00Z" }],
      });
    }
    if (path === "/api/v1/noc/webhooks/wh-1/test" && method === "POST") {
      return route.fulfill({ json: { outcome: "Completed", statusCode: 200, durationMs: 42.1, detail: "HTTP 200 from hooks.example.org", signaturePrefix: "sha256=abcdef123456…" } });
    }
    if (path === "/api/v1/notifications") return route.fulfill({ json: [] });
    if (path === "/api/v1/operations/health") return route.fulfill({ json: { auditForwarding: false, notificationForwarding: true, autoTriage: false } });
    return route.fulfill({ json: {} });
  });

  // 1. Interactive Topology zoom & layers
  await page.goto("/noc/network/network-topology");
  await page.getByRole("button", { name: "Zoom in topology" }).click();
  await expect(page.getByText("120%")).toBeVisible();

  // 2. Workflow Run Now + Execution History
  await page.goto("/noc/automation/workflows");
  await page.getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText(/Shift Diagnostic Snapshot completed/)).toBeVisible();

  await page.goto("/noc/automation/execution-history");
  await expect(page.getByText("Run: Shift Diagnostic Snapshot")).toBeVisible();

  // 3. Scheduled Report Run Now
  await page.goto("/noc/reports-and-analytics/scheduled-reports");
  await page.getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText("Generated digest · Daily Executive Digest")).toBeVisible();

  // 4. Signed Webhook Test
  await page.goto("/noc/integrations/webhooks");
  await page.getByRole("button", { name: "Test delivery" }).click();
  await expect(page.getByText(/Pager Bridge: Completed/)).toBeVisible();

  // 5. RBAC Permission Matrix
  await page.goto("/noc/administration/roles-and-permissions");
  await expect(page.getByText("KOSMOS RBAC permission matrix")).toBeVisible();
  await expect(page.getByText("Approval Requests (Approve / Reject)")).toBeVisible();
});
