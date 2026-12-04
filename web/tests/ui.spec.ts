import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://localhost:8080" });

test("sign-in and operations dashboard", async ({ page }) => {
  const username = process.env.KOSMOS_ADMIN_USERNAME;
  const password = process.env.KOSMOS_ADMIN_PASSWORD;
  if (!username || !password) throw new Error("Set KOSMOS_ADMIN_USERNAME and KOSMOS_ADMIN_PASSWORD.");
  await page.goto("/");
  await page.getByRole("textbox", { name: "Username" }).fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByLabel("Device name").fill("Playwright verification");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Operations overview" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Active alerts/ })).toBeVisible();
  await expect(page.getByText("Live updates", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "SOC", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Security operations" })).toBeVisible();
  await page.getByRole("button", { name: /Repeated SSH authentication failures/ }).first().click();
  await expect(page.getByRole("heading", { name: "Alert details" })).toBeVisible();
  await expect(page.getByText("MITRE ATT&CK", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Login audit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Authentication events" })).toBeVisible();
  await expect(page.getByText("Playwright verification", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Use light theme" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
});
