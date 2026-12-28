import { expect, test, type Page } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });
const address = "2001:db8::20";
const at = "2026-12-27T06:00:00Z";
const fixtureAlert = {
  id: "wazuh-1", source: "wazuh", site: "fixture-hq", sourceIp: address, title: "Wazuh fixture",
  severity: 3, teamStatus: "New", sourceStatus: "Active", occurrences: 4, lastSeen: at, ruleId: "5710",
  description: "Sample alert evidence", mitre: [],
};

async function mockEvidence(page: Page, role: "Operator" | "Viewer") {
  const seen: URL[] = [];
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    seen.push(url);
    switch (url.pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: role.toLowerCase(), role } });
      case "/api/v1/alerts":
        return route.fulfill({ json: { page: 1, pageSize: 25, total: 1, items: [fixtureAlert] } });
      case "/api/v1/alerts/wazuh-1":
        return route.fulfill({ json: { alert: fixtureAlert, incidents: [], activity: [], deliveries: [] } });
      case "/api/v1/firewall/events":
        return route.fulfill({ json: {
          enabled: false, until: "2026-12-27T07:00:00Z", totals: [{ kind: "Suricata", action: "Detected", count: 2 }],
          items: [{ id: "ids-1", kind: "Suricata", firewall: "fixture-edge", sourceIp: address, action: "Detected", receivedAt: at }],
          next: url.searchParams.has("before") ? null : { before: at, beforeId: "ids-1" },
        } });
      case "/api/v1/investigation/ip":
        return route.fulfill({ json: { ip: url.searchParams.get("ip"), items: [], counts: [], limit: 100 } });
      case "/api/v1/overview/source-widgets/wazuh-rules":
        if (url.searchParams.get("hours") === "1") return route.fulfill({ status: 503, json: { error: "Fixture source unavailable" } });
        return route.fulfill({ json: url.searchParams.get("hours") === "72" ? [] : [{ key: "5710", label: "Example observed alert", value: 8 }] });
      default:
        return route.fulfill({ json: {} });
    }
  });
  return seen;
}

test("Operator can switch evidence sources, page received events and investigate their exact source", async ({ page }) => {
  const seen = await mockEvidence(page, "Operator");
  await page.goto("/?view=soc-event-search&feed=wazuh&site=fixture-hq&hours=24");
  await expect(page.getByRole("button", { name: "Wazuh fixture" })).toBeVisible();
  expect(seen.findLast(url => url.pathname === "/api/v1/alerts")?.searchParams.get("site")).toBe("fixture-hq");
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  await page.getByRole("button", { name: address }).click();
  await expect(page.getByRole("heading", { name: "Timeline · " + address })).toBeVisible();
  expect(seen.findLast(url => url.pathname === "/api/v1/investigation/ip")?.searchParams.get("source")).toBe("Wazuh");
  await page.goBack();
  await page.getByRole("button", { name: "Suricata alerts" }).click();
  await expect(page.getByText(/Direct syslog receiver is off/)).toBeVisible();
  await page.getByLabel("Suricata signature").fill("Sanitized signature");
  await page.getByRole("button", { name: "Apply event filters" }).click();
  await expect(page).toHaveURL(/feed=suricata/);
  await page.getByRole("button", { name: "Older events" }).click();
  await expect.poll(() => seen.findLast(url => url.pathname === "/api/v1/firewall/events")?.searchParams.get("before")).toBe(at);
  const request = seen.findLast(url => url.pathname === "/api/v1/firewall/events");
  expect(request?.searchParams.get("signature")).toBe("Sanitized signature");
  expect(request?.searchParams.get("kind")).toBe("Suricata");
  expect(request?.searchParams.has("site")).toBe(false);
  await page.reload();
  await expect(page.getByLabel("Suricata signature")).toHaveValue("Sanitized signature");
  await page.getByRole("button", { name: address }).click();
  await expect(page.getByRole("heading", { name: "Timeline · " + address })).toBeVisible();
  const investigation = seen.findLast(url => url.pathname === "/api/v1/investigation/ip");
  expect(investigation?.searchParams.get("source")).toBe("Suricata");
  expect(investigation?.searchParams.get("firewall")).toBe("fixture-edge");
  expect(seen.every(url => !url.pathname.startsWith("/api/v1/auth-audit"))).toBe(true);
});

test("Viewer cannot query network evidence using a direct Event Search URL", async ({ page }) => {
  const seen = await mockEvidence(page, "Viewer");
  await page.goto("/?view=soc-event-search&feed=firewall");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Operator access required");
  await expect(page.getByRole("button", { name: "OPNsense firewall" })).toHaveCount(0);
  await page.getByRole("button", { name: "Wazuh alert groups" }).click();
  await expect(page.getByRole("button", { name: "Wazuh fixture" })).toBeVisible();
  await expect(page.getByRole("button", { name: address })).toHaveCount(0);
  expect(seen.every(url => url.pathname !== "/api/v1/firewall/events")).toBe(true);
});

test("Event Search restores independent source filters and previews Wazuh evidence in place", async ({ page }) => {
  await mockEvidence(page, "Operator");
  await page.goto("/?view=soc-event-search&feed=wazuh&site=fixture-hq&hours=72&page=2");
  await page.getByText("Preview alert", { exact: true }).click();
  await expect(page.getByText("Sample alert evidence")).toBeVisible();
  await expect(page).toHaveURL(/page=2/);
  await page.getByRole("button", { name: "Suricata alerts" }).click();
  await page.getByLabel("Firewall time window").selectOption("720");
  await page.getByLabel("Suricata signature").fill("Fixture signature");
  await page.getByRole("button", { name: "Apply event filters" }).click();
  await expect(page.getByRole("button", { name: "Remove Signature filter" })).toBeVisible();
  await page.getByRole("button", { name: "Wazuh alert groups" }).click();
  await expect(page).toHaveURL(/site=fixture-hq/);
  await expect(page).toHaveURL(/hours=72/);
  await page.getByRole("button", { name: "Suricata alerts" }).click();
  await expect(page.getByLabel("Firewall time window")).toHaveValue("720");
  await expect(page.getByLabel("Suricata signature")).toHaveValue("Fixture signature");
  await page.getByRole("button", { name: "Remove Signature filter" }).click();
  await expect(page.getByLabel("Suricata signature")).toHaveValue("");
  await page.getByRole("button", { name: "Wazuh alert groups" }).click();
  await page.getByRole("button", { name: "Wazuh fixture" }).click();
  await expect(page.getByRole("heading", { name: "Wazuh fixture", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/view=soc-event-search/);
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByLabel("Site", { exact: true })).toHaveValue("fixture-hq");
});

test("Observed Detections distinguishes empty and unavailable data and preserves rule navigation", async ({ page }) => {
  await mockEvidence(page, "Operator");
  await page.goto("/?view=soc-detections&hours=72");
  await expect(page.getByText("No Wazuh rule groups were reported in this window.")).toBeVisible();
  await page.getByLabel("Time range", { exact: true }).selectOption("1");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Fixture source unavailable");
  await expect(page.getByText("No Wazuh rule groups were reported in this window.")).toHaveCount(0);
  await page.getByLabel("Time range", { exact: true }).selectOption("24");
  await page.getByRole("button", { name: /Example observed alert/ }).click();
  await expect(page.getByLabel("Rule ID")).toHaveValue("5710");
  await expect(page).toHaveURL(/hours=24/);
});
