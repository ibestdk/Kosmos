import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

test("IOC evidence keeps source and restores the filtered watchlist after reload", async ({ page }) => {
  const indicators = Array.from({ length: 26 }, (_, index) => ({
    id: String(index), ip: `2001:db8::${index + 1}`, label: "Test watchlist", source: "Fixture",
    lastSeen: new Date(Date.UTC(2026, 11, 27, 0, index)).toISOString(), country: "TH",
    firewall: 2, suricata: 0, haProxy: 0, wazuh: 0,
  }));
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: "operator", role: "Operator" } });
      case "/api/v1/threat-intelligence":
        return route.fulfill({ json: { indicators, limit: 500, geoIpConfigured: true } });
      case "/api/v1/investigation/ip":
        expect(url.searchParams.has("watchlist")).toBe(false);
        return route.fulfill({ json: { ip: url.searchParams.get("ip"), limit: 50, items: [], counts: [] } });
      default:
        return route.fulfill({ json: {} });
    }
  });
  await page.goto("/?view=threat-intelligence&hours=72&country=TH");
  await page.getByLabel("Search indicators").fill("Test watchlist");
  await page.getByLabel("Evidence source").selectOption("Firewall");
  await page.getByLabel("Sort indicators").selectOption("recent");
  await page.getByLabel("Matches only").check();
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.getByRole("table").getByRole("row").nth(1)).toContainText("2001:db8::26");
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByRole("button", { name: "OPNsense: 2 matches for 2001:db8::1", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Timeline · 2001:db8::1" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("source")).toBe("Firewall");
  expect(new URL(page.url()).searchParams.get("hours")).toBe("72");
  await page.reload();
  await page.getByRole("button", { name: "Back to IP watchlist" }).click();
  await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Search indicators")).toHaveValue("Test watchlist");
  await expect(page.getByLabel("Evidence source")).toHaveValue("Firewall");
  await expect(page.getByLabel("Sort indicators")).toHaveValue("recent");
  await expect(page.getByLabel("Matches only")).toBeChecked();
  await expect(page.getByLabel("Origin country")).toHaveValue("TH");
});

test("IOC import previews invalid addresses and duplicate IPv6 literals before sending", async ({ page }) => {
  let writes = 0;
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith("/auth/me")) return route.fulfill({ json: { username: "admin", role: "Admin" } });
    if (pathname.endsWith("/threat-intelligence")) return route.fulfill({ json: { indicators: [], limit: 1000 } });
    if (pathname.endsWith("/threat-intelligence/indicators")) {
      writes++;
      return route.fulfill({ json: { added: 2, duplicates: 1 } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/?view=threat-intelligence");
  await page.getByLabel("Origin country").selectOption("TH");
  await expect(page).toHaveURL(/country=TH/);
  await page.getByLabel("Origin country").selectOption("");
  await page.getByRole("button", { name: "Import indicators" }).click();
  await page.getByLabel("Label", { exact: true }).fill("Fixture");
  await page.getByLabel("Intelligence source").fill("Fixture source");
  const addresses = page.getByLabel("IPv4 or IPv6 addresses");
  await addresses.fill("2001:db8::1\n2001:0db8:0:0:0:0:0:1\n192.0.2.5\n192.0.2.0/24");
  await expect(page.getByText("Invalid addresses (1): 192.0.2.0/24")).toBeVisible();
  await page.getByRole("button", { name: "Add to watchlist" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Fix invalid addresses");
  expect(writes).toBe(0);
  await addresses.fill("2001:db8::1\n2001:0db8:0:0:0:0:0:1\n192.0.2.5");
  await expect(page.getByText(/2 candidate addresses · 1 duplicates/)).toBeVisible();
  await page.getByRole("button", { name: "Add to watchlist" }).click();
  await expect(page.getByText("2 added · 1 duplicates skipped")).toBeVisible();
  expect(writes).toBe(1);
});
