import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3106";
test.use({ baseURL });

test("uses standardized Input primitives in IP Investigation and Network Rules forms", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") { await route.fulfill({ json: { username: "admin", role: "Admin" } }); return; }
    if (path === "/api/v1/setup/wizard") { await route.fulfill({ json: { needsSetup: false } }); return; }
    if (path === "/api/v1/overview") { await route.fulfill({ json: { demo: false } }); return; }
    if (path === "/api/v1/operations/network-rules") { await route.fulfill({ json: [] }); return; }
    await route.fulfill({ json: [] });
  });

  await page.goto("/?view=investigation");
  await expect(page.getByLabel("Source IP address")).toHaveAttribute("data-slot", "input");
  await expect(page.getByLabel("OPNsense firewall (optional)")).toHaveAttribute("data-slot", "input");

  await page.goto("/?view=settings&tab=network-rules");
  await page.getByRole("button", { name: "Add rule", exact: true }).click();
  await expect(page.getByLabel("Minimum requests per backend")).toHaveAttribute("data-slot", "input");
  await expect(page.getByLabel("Cooldown per matching group (minutes)")).toHaveAttribute("data-slot", "input");
});
