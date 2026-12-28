import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

test("Login Audit exports only supported dates and Activity Audit preserves the entity filter", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith("/auth/me") ? { username: "admin", role: "Admin" } :
      { items: [], page: 1, pageSize: 25, total: 0 } });
  });
  await page.goto("/?view=settings&tab=auth");
  const from = page.getByLabel("From (UTC, inclusive)");
  const before = page.getByLabel("Before (UTC, exclusive)");
  await from.fill("2026-12-28T09:00");
  await before.fill("2026-12-28T08:00");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByText("Choose a valid UTC range with From earlier than Before.")).toBeVisible();
  await before.fill("2026-12-28T10:00");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/after=/);
  const exportLink = page.getByRole("link", { name: "Export JSON" });
  await expect(exportLink).toHaveAttribute("href", /[?&]after=/);
  const exportHref = await exportLink.getAttribute("href");
  const exportQuery = new URL(exportHref!, page.url()).searchParams;
  expect(exportQuery.get("after")).toBe("2026-12-28T09:00:00Z");
  expect(exportQuery.get("before")).toBe("2026-12-28T10:00:00Z");
  const failed = page.getByRole("button", { name: "Failed logins" });
  await failed.click();
  await expect(failed).toHaveAttribute("aria-pressed", "true");
  expect(new URL(page.url()).searchParams.get("after")).toBe("2026-12-28T09:00:00Z");
  await expect(exportLink).toHaveCount(0);
  await failed.click();
  await expect(exportLink).toHaveAttribute("href", /[?&]after=/);
  await page.getByLabel("Actor", { exact: true }).fill("sample-user");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByRole("link", { name: "Export JSON" })).toHaveCount(0);
  await expect(page.getByText(/export API supports date filters only/)).toBeVisible();

  await page.getByRole("button", { name: "Activity audit", exact: true }).click();
  await page.getByLabel("Entity type").fill("Incident");
  await page.getByLabel("Actor", { exact: true }).fill("sample-user");
  await page.getByLabel("Action", { exact: true }).fill("Resolution updated");
  await page.getByLabel("From (UTC, inclusive)").fill("2026-12-28T09:00");
  await page.getByLabel("Before (UTC, exclusive)").fill("2026-12-28T10:00");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/entity=Incident/);
  await expect(page.getByLabel("Entity type")).toHaveValue("Incident");
  const activity = new URL(page.url()).searchParams;
  expect(activity.get("actor")).toBe("sample-user");
  expect(activity.get("action")).toBe("Resolution updated");
  expect(activity.get("after")).toBe("2026-12-28T09:00:00Z");
});
