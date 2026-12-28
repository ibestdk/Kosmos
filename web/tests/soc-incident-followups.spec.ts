import { expect, test } from "@playwright/test";

const baseUrl = (process.env.KOSMOS_URL || "http://127.0.0.1:8080").replace(/\/$/, "");

test("Incident Detail manages structured follow-ups and explicit review-ready lifecycle", async ({ page }) => {
  let reviewState: "None" | "ReadyForReview" | "Reviewed" = "None";
  const items: Array<{
    id: string;
    incidentId: string;
    title: string;
    ownerUsername?: string | null;
    dueAt?: string | null;
    status: string;
    createdBy: string;
    createdAt: string;
    updatedAt: string;
  }> = [];

  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p.endsWith("/auth/me")) return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (p.endsWith("/auth/csrf")) return route.fulfill({ json: { token: "csrf-ok" } });
    if (p.endsWith("/overview")) return route.fulfill({ json: { demo: false } });
    if (p.endsWith("/ai/status")) return route.fulfill({ json: { state: "Disabled", available: false } });
    if (p.includes("/noc/records/")) return route.fulfill({ json: [] });
    if (p.endsWith("/incidents/inc-1")) {
      return route.fulfill({
        json: {
          incident: {
            id: "inc-1",
            title: "Wazuh SSH Brute Force",
            status: "Closed",
            priority: 3,
            owner: "operator",
            resolution: "Blocked source IP and tightened SSH policy.",
            openedAt: "2026-12-28T01:00:00Z",
            closedAt: "2026-12-28T02:00:00Z",
            demo: false,
            reviewState,
          },
          alerts: [],
          assets: [],
          activity: [],
          services: [],
          checklistSteps: [],
        },
      });
    }
    if (p.endsWith("/incidents/inc-1/follow-ups") && route.request().method() === "GET") {
      return route.fulfill({
        json: {
          incidentId: "inc-1",
          reviewState,
          reviewRequestedAt: reviewState !== "None" ? "2026-12-28T03:00:00Z" : null,
          reviewCompletedAt: reviewState === "Reviewed" ? "2026-12-28T03:10:00Z" : null,
          reviewedBy: reviewState === "Reviewed" ? "operator" : null,
          items,
        },
      });
    }
    if (p.endsWith("/incidents/inc-1/follow-ups") && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { title: string; ownerUsername?: string; dueAt?: string };
      const created = {
        id: "fu-1",
        incidentId: "inc-1",
        title: body.title,
        ownerUsername: body.ownerUsername ?? null,
        dueAt: body.dueAt ?? null,
        status: "Open",
        createdBy: "operator",
        createdAt: "2026-12-28T03:05:00Z",
        updatedAt: "2026-12-28T03:05:00Z",
      };
      items.push(created);
      return route.fulfill({ status: 201, json: created });
    }
    if (p.endsWith("/incidents/inc-1/review-state") && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { state: "None" | "ReadyForReview" | "Reviewed" };
      reviewState = body.state;
      return route.fulfill({ json: { incidentId: "inc-1", reviewState } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto(baseUrl + "/?view=incident&id=inc-1");
  await expect(page.getByRole("heading", { name: "Post-Incident Review & Follow-Up Actions" })).toBeVisible();

  await page.getByRole("button", { name: "Mark ready for review" }).click();
  await expect(page.getByLabel("Follow-up and review summary")).toContainText("Ready for review");

  await page.getByRole("button", { name: "Complete review" }).click();
  await expect(page.getByLabel("Follow-up and review summary")).toContainText("Reviewed by operator");

  await page.locator('input[name="followUpTitle"]').fill("Add fail2ban alert rule");
  await page.locator('input[name="followUpOwner"]').fill("operator");
  await page.getByRole("button", { name: "Add follow-up" }).click();
  await expect(page.getByText("Add fail2ban alert rule")).toBeVisible();
});
