import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3135";
test.use({ baseURL });

test("renders Shift Handover and Daily Checklist on NOC routes, copies brief, and isolates Viewer role", async ({ page }) => {
  let role: "Operator" | "Viewer" = "Operator";
  const operatorCalls: string[] = [];
  const hour = new Date().getUTCHours();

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
    if (path === "/api/v1/operations/duty") {
      await route.fulfill({
        json: [
          { hour, primary: "ops-primary", escalation: "ops-lead", escalateAfter: 15 },
          { hour: (hour + 1) % 24, primary: "ops-next", escalation: "ops-lead", escalateAfter: 15 },
        ],
      });
      return;
    }
    if (path === "/api/v1/incidents") {
      await route.fulfill({
        json: {
          items: [
            {
              id: "inc-handover-1",
              title: "WAN link packet drops",
              status: "Open",
              priority: 4,
              owner: "ops-primary",
              openedAt: "2026-12-26T15:00:00Z",
              demo: false,
              checklist: [],
            },
          ],
          total: 1,
          page: 1,
          pageSize: 25,
        },
      });
      return;
    }
    if (path === "/api/v1/operations/notices") {
      operatorCalls.push(path);
      if (role === "Viewer") {
        await route.fulfill({ status: 403, json: { error: "Forbidden" } });
        return;
      }
      await route.fulfill({
        json: [
          {
            key: "notice-1",
            kind: "Incident awaiting acknowledgement",
            message: "WAN link packet drops requires operator acknowledgement.",
            at: "2026-12-26T15:10:00Z",
            severity: 4,
          },
        ],
      });
      return;
    }
    if (path === "/api/v1/operations/health") {
      operatorCalls.push(path);
      if (role === "Viewer") {
        await route.fulfill({ status: 403, json: { error: "Forbidden" } });
        return;
      }
      await route.fulfill({
        json: {
          issues: [],
          lastRestore: "2026-12-26T02:00:00Z",
          auditForwarding: true,
          notificationForwarding: true,
          autoTriage: false,
        },
      });
      return;
    }
    await route.fulfill({ json: [] });
  });

  await page.goto("/noc/operations/shift-handover");
  await expect(page.getByRole("heading", { name: "Shift Handover", exact: true })).toBeVisible();
  const nocNav = page.getByRole("navigation", { name: "NOC navigation" });
  await expect(nocNav.getByRole("link", { name: "Shift Handover", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("ops-primary", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "WAN link packet drops" })).toBeVisible();
  await expect(page.getByText("No steps done", { exact: true })).toBeVisible();
  await expect(page.getByText("Incident awaiting acknowledgement")).toBeVisible();

  await page.getByRole("button", { name: "Copy handover brief" }).click();
  await expect(page.getByRole("button", { name: "Handover brief copied" })).toBeVisible();

  await page.goto("/noc/operations/daily-checklist");
  await expect(page.getByRole("heading", { name: "Daily Checklist", exact: true })).toBeVisible();
  await page.reload();
  await expect(nocNav.getByRole("link", { name: "Daily Checklist", exact: true })).toHaveAttribute("aria-current", "page");

  // Viewer role must not call Operator-only /operations/health or /operations/notices
  operatorCalls.length = 0;
  role = "Viewer";
  await page.goto("/noc/operations/shift-handover");
  await expect(page.getByRole("heading", { name: "Shift Handover", exact: true })).toBeVisible();
  await expect(page.getByText("Pipeline diagnostics require Operator role")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Pipeline & notices" })).toHaveCount(0);
  expect(operatorCalls).toHaveLength(0);
});
