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
  const map = page.getByRole("article", { name: "Connection origins" });
  await expect(map.getByRole("img", { name: "World map of connection origins by country" })).toBeVisible();
  await map.getByRole("button", { name: "Sign-ins" }).click();
  const thailand = map.getByRole("button", { name: /Thailand/ });
  await expect(thailand).toBeVisible();
  await thailand.click();
  await expect(thailand).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Customize dashboard" }).click();
  await page.getByRole("button", { name: "Remove AI usage today (UTC)", exact: true }).click();
  await expect(page.getByRole("article", { name: "AI usage today (UTC)", exact: true })).toHaveCount(0);
  await page.getByLabel("Widget to add").selectOption("ai");
  await page.getByRole("button", { name: "Add widget" }).click();
  await expect(page.getByRole("article", { name: "AI usage today (UTC)", exact: true })).toBeAttached();
  await page.getByRole("button", { name: "Remove Asset health", exact: true }).click();

  await map.scrollIntoViewIfNeeded();
  const original = (await map.boundingBox())!;
  const corner = (await map.locator(".react-resizable-handle-se").boundingBox())!;
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x - original.width / 5, corner.y - 26, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await map.boundingBox())!.width).toBeLessThan(original.width - 50);

  const handle = map.getByRole("button", { name: "Move or resize Connection origins", exact: true });
  const grip = (await handle.boundingBox())!;
  await page.mouse.move(grip.x + 10, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 115, grip.y + grip.height / 2, { steps: 9 });
  await page.mouse.up();
  await expect.poll(async () => (await map.boundingBox())!.x).toBeGreaterThan(original.x + 40);

  await page.getByRole("button", { name: "Save layout" }).click();
  await expect(page.getByText("Dashboard layout saved.", { exact: true })).toBeVisible();
  const stored = await (await page.request.get("/api/v1/overview/layout")).json();
  expect(stored.desktop.find((item: { id: string }) => item.id === "map").x).toBeGreaterThan(0);
  expect(stored.desktop.find((item: { id: string }) => item.id === "map").w).toBeLessThan(24);
  expect(stored.mobile.find((item: { id: string }) => item.id === "map").w).toBe(12);
  await page.reload();
  await expect(map).toBeVisible();
  await expect(page.getByRole("article", { name: "Asset health", exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 804 });
  await page.getByRole("button", { name: "Customize dashboard" }).click();
  await expect(page.getByText(/Editing mobile layout/)).toBeVisible();
  await map.getByRole("button", { name: "Move or resize Connection origins", exact: true }).press("Shift+ArrowUp");
  await page.getByRole("button", { name: "Save layout" }).click();
  await expect(page.getByText("Dashboard layout saved.", { exact: true })).toBeVisible();
  const mobile = await (await page.request.get("/api/v1/overview/layout")).json();
  expect(mobile.desktop).toEqual(stored.desktop);
  expect(mobile.mobile.find((item: { id: string }) => item.id === "map").h).toBeLessThan(19);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "Customize dashboard" }).click();
  await page.getByRole("button", { name: "Reset to default" }).click();
  await page.getByRole("button", { name: "Save layout" }).click();
  await expect(page.getByRole("article", { name: "Asset health", exact: true })).toBeAttached();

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
