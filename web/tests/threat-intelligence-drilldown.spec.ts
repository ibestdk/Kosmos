import { expect, test, type Page } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

const ipv4 = "192.0.2.10";
const ipv6 = "2001:db8::10";
const indicators = [
  { ip: ipv4, firewall: 3, suricata: 2, haProxy: 0, wazuh: 4 },
  { ip: ipv6, firewall: 0, suricata: 0, haProxy: 1, wazuh: 0 },
];

async function mockSoc(page: Page, role: "Admin" | "Operator" | "Viewer") {
  const evidenceRequests: URL[] = [];
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    switch (url.pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: role.toLowerCase(), role } });
      case "/api/v1/threat-intelligence":
        return route.fulfill({ json: { limit: 1000, indicators: indicators.map(row => ({
          ...row, id: row.ip, label: "Sanitized fixture", source: "Verification", lastSeen: "2026-12-25T00:00:00Z",
        })) } });
      case "/api/v1/investigation/ip":
        evidenceRequests.push(url);
        return route.fulfill({ json: { ip: url.searchParams.get("ip"), limit: 200, items: [], counts: [] } });
      default:
        return route.fulfill({ json: {} });
    }
  });
  return evidenceRequests;
}

for (const role of ["Admin", "Operator"] as const) {
  test(`${role} can drill into observed matches and return to the watchlist`, async ({ page }) => {
    const evidenceRequests = await mockSoc(page, role);
    await page.goto("/?view=threat-intelligence&hours=168&country=unknown");
    await expect(page.getByText(/matches are observations/i)).toBeVisible();
    const ipv4Row = page.getByRole("row").filter({ has: page.getByRole("button", { name: ipv4, exact: true }) });
    await expect(ipv4Row.getByRole("button", { name: /HAProxy/ })).toHaveCount(0);
    for (const [ip, label, source] of [
      [ipv4, "OPNsense", "Firewall"], [ipv4, "Suricata", "Suricata"], [ipv4, "Wazuh", "Wazuh"], [ipv6, "HAProxy", "HAProxy"],
    ]) {
      await page.getByRole("button", { name: new RegExp(`^${label}: .* matches for`) }).click();
      await expect(page.getByRole("heading", { name: "Timeline · " + ip })).toBeVisible();
      expect(evidenceRequests.at(-1)?.searchParams.get("ip")).toBe(ip);
      expect(evidenceRequests.at(-1)?.searchParams.get("hours")).toBe("168");
      expect(evidenceRequests.at(-1)?.searchParams.get("source")).toBe(source);
      if (ip === ipv6) {
        await page.reload();
        await expect(page.getByRole("button", { name: source })).toHaveAttribute("aria-pressed", "true");
        await expect.poll(() => evidenceRequests.at(-1)?.searchParams.get("source")).toBe(source);
      }
      await page.goBack();
      await expect(page).toHaveURL(/country=unknown/);
      await expect(page.getByRole("heading", { name: "IP watchlist" })).toBeVisible();
    }
    await ipv4Row.getByRole("button", { name: ipv4, exact: true }).click();
    await expect(page.getByRole("heading", { name: "Timeline · " + ipv4 })).toBeVisible();
    expect(evidenceRequests.at(-1)?.searchParams.get("source")).toBeNull();
    expect(evidenceRequests.at(-1)?.searchParams.get("hours")).toBe("168");
  });
}

test("Viewer cannot open direct watchlist or evidence routes", async ({ page }) => {
  const evidenceRequests = await mockSoc(page, "Viewer");
  for (const path of ["/?view=threat-intelligence", "/?view=investigation&ip=192.0.2.10&source=Wazuh&hours=168"]) {
    await page.goto(path);
    await expect(page.getByText("Operator access required.")).toBeVisible();
  }
  expect(evidenceRequests).toHaveLength(0);
});
