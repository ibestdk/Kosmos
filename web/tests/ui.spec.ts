import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://localhost:8080" });

test("sign-in and operations dashboard", async ({ page }) => {
  const username = process.env.KOSMOS_ADMIN_USERNAME;
  const password = process.env.KOSMOS_ADMIN_PASSWORD;
  if (!username || !password) throw new Error("Set KOSMOS_ADMIN_USERNAME and KOSMOS_ADMIN_PASSWORD.");
  const galaxyResponse = page.waitForResponse(response => /\/galaxy[^/]*\.webp$/.test(new URL(response.url()).pathname));
  await page.goto("/");
  const login = page.getByRole("heading", { name: "Sign in", exact: true });
  await expect(login).toBeVisible();
  const galaxy = await galaxyResponse;
  expect(galaxy.ok()).toBe(true);
  expect(galaxy.headers()["content-type"]).toContain("image/webp");
  const galaxyScene = page.locator(".login-galaxy");
  const pauseGalaxy = page.getByRole("button", { name: "Pause galaxy rotation" });
  await expect(galaxyScene).toHaveCSS("animation-name", "galaxy-rotation");
  await pauseGalaxy.click();
  await expect(galaxyScene).toHaveCSS("animation-play-state", "paused");
  await page.getByRole("button", { name: "Resume galaxy rotation" }).click();
  await expect(galaxyScene).toHaveCSS("animation-play-state", "running");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(galaxyScene).toHaveCSS("animation-name", "none");
  await expect(pauseGalaxy).toBeHidden();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const iconUrl = await page.locator('link[rel="icon"]').getAttribute("href");
  expect(iconUrl).toBeTruthy();
  const icon = await page.request.get(iconUrl!);
  expect(icon.ok()).toBe(true);
  expect(icon.headers()["content-type"]).toContain("image/png");
  await page.getByRole("button", { name: "Use light theme" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.reload();
  await expect(login).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("button", { name: "Use dark theme" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("textbox", { name: "Username" }).fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByLabel("Device name").fill("Playwright verification");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  const overview = page.getByRole("heading", { name: "Operations overview" });
  await expect(overview).toBeVisible();
  await expect(page.locator(".overview-heading").filter({ has: overview })).toHaveCSS("background-image", /galaxy[^/]*\.webp/);
  await expect(page.getByRole("button", { name: /Active alerts/ })).toBeVisible();
  await expect(page.getByText("Live updates", { exact: true })).toBeVisible();
  const map = page.getByRole("article", { name: "Connection origins" });
  await expect(map.getByRole("img", { name: "World map of connection origins by country" })).toBeVisible();
  if (process.env.KOSMOS_OPNSENSE_FIREWALL) {
    const opnsense = map.getByRole("button", { name: "OPNsense", exact: true });
    await opnsense.click();
    await expect(opnsense).toHaveAttribute("aria-pressed", "true");
    await expect(map.getByText(/inbound firewall records/)).toBeVisible();
  }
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
  if (process.env.KOSMOS_OPNSENSE_FIREWALL) {
    await page.getByLabel("Widget to add").selectOption("firewall");
    await page.getByRole("button", { name: "Add widget" }).click();
    await page.getByLabel("Widget to add").selectOption("haproxy");
    await page.getByRole("button", { name: "Add widget" }).click();
  }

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
  if (process.env.KOSMOS_OPNSENSE_FIREWALL) {
    const firewall = page.getByRole("article", { name: "OPNsense firewall", exact: true });
    await expect(firewall.getByRole("heading", { name: "Top blocked inbound sources" })).toBeVisible();
    await firewall.getByRole("button", { name: /192\.0\.2\.3/ }).first().click();
    await expect(firewall.getByRole("heading", { name: "Recent events · 192.0.2.3" })).toBeVisible();
    await expect(firewall.getByText(/Synthetic verification alert/)).toBeVisible();
    await firewall.getByRole("button", { name: "Clear IP filter" }).click();
    const proxy = page.getByRole("article", { name: "HAProxy traffic", exact: true });
    await proxy.getByRole("button", { name: /^shop / }).click();
    await expect(proxy.getByRole("heading", { name: "Recent HTTP requests · shop" })).toBeVisible();
    await expect(proxy.getByText(/shop\/app1/)).toBeVisible();
  }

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
  await page.getByRole("button", { name: "Operations desk", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Suggested correlations" })).toBeVisible();
  await page.getByRole("button", { name: "On call", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Daily on-call coverage" })).toBeVisible();
  await page.getByRole("button", { name: "Service health", exact: true }).click();
  await page.getByRole("button", { name: /Verification service/ }).click();
  await expect(page.getByText("30-day availability", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Pipeline health", exact: true }).click();
  await expect(page.getByText("Last verified restore", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Incidents", exact: true }).click();
  await page.getByRole("button", { name: /Correlated alerts for/ }).click();
  await expect(page.getByRole("heading", { name: "Response checklist" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Triage evidence" })).toBeChecked();
  await expect(page.getByRole("heading", { name: "Potentially affected services" })).toBeVisible();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.route("**/api/v1/openrouter/models", route => route.fulfill({ json: [
    { id: "fixture/free:free", name: "Fixture Free", free: true, promptPerMillion: 0, completionPerMillion: 0, perRequest: 0 },
    { id: "fixture/paid", name: "Fixture Paid", free: false, promptPerMillion: 1, completionPerMillion: 2, perRequest: 0 },
  ] }));
  await page.getByRole("button", { name: "OpenRouter", exact: true }).click();
  await expect(page.getByRole("heading", { name: "OpenRouter model routing" })).toBeVisible();
  const primaryModel = page.getByLabel("Primary model");
  await primaryModel.selectOption("fixture/free:free");
  await expect(page.getByText("Catalog price: free")).toBeVisible();
  await expect(primaryModel.locator('option[value="fixture/paid"]')).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Allow paid requests" }).check();
  await primaryModel.selectOption("fixture/paid");
  await expect(page.getByText("Output per million tokens", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Reserve per paid attempt")).toBeVisible();
  await expect(page.getByText("Open Kosmos over HTTPS to enter an API key.")).toBeVisible();
  await page.getByRole("button", { name: "Login audit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Authentication events" })).toBeVisible();
  await expect(page.getByText("Playwright verification", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Use light theme" }).click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(login).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});
