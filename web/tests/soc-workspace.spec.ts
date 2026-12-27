import { expect, test, type Page } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

async function mockSoc(page: Page, role: "Admin" | "Operator" | "Viewer", empty = false) {
  const requests: URL[] = [];
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const url = new URL(route.request().url());
    requests.push(url);
    switch (url.pathname) {
      case "/api/v1/auth/me":
        return route.fulfill({ json: { username: role.toLowerCase(), role } });
      case "/api/v1/overview/source-widgets/wazuh-rules":
        return route.fulfill({ json: empty ? [] : [{ key: "5710", label: "Example observed alert", value: 8 }] });
      case "/api/v1/alerts":
      case "/api/v1/incidents":
        return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } });
      default:
        return route.fulfill({ json: {} });
    }
  });
  return requests;
}

test("Admin can open the SOC workspace, scoped Wazuh alerts and existing review/report views", async ({ page }) => {
  const requests = await mockSoc(page, "Admin");
  await page.goto("/?view=soc-dashboard&hours=72");
  const workflows = page.getByRole("navigation", { name: "SOC workflows" });
  await expect(workflows.getByRole("button", { name: "Login audit" })).toBeVisible();
  await expect(workflows.getByRole("button", { name: "Activity audit" })).toBeVisible();
  await expect(workflows.getByRole("button", { name: "Suricata evidence" })).toBeVisible();
  await page.getByRole("button", { name: /Example observed alert/ }).click();
  await expect(page.getByRole("heading", { name: "Security operations" })).toBeVisible();
  await expect(page.getByLabel("Rule ID")).toHaveValue("5710");
  await expect.poll(() => requests.findLast(url => url.pathname === "/api/v1/alerts")?.searchParams.get("hours")).toBe("72");
  await page.reload();
  await expect(page.getByLabel("Rule ID")).toHaveValue("5710");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "SOC Dashboard" })).toBeVisible();
  await workflows.getByRole("button", { name: "Post-Incident Review" }).click();
  await expect(page.getByRole("heading", { name: "Post-Incident Review" })).toBeVisible();
  await expect.poll(() => requests.findLast(url => url.pathname === "/api/v1/incidents")?.searchParams.get("status")).toBe("Closed");
  await page.getByRole("button", { name: "SOC", exact: true }).click();
  await workflows.getByRole("button", { name: "Incident Reports" }).click();
  await page.getByRole("textbox", { name: "Search", exact: true }).fill("review notes");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/view=soc-incident-reports/);
  await expect(page.getByRole("heading", { name: "Incident Reports" })).toBeVisible();
});

for (const role of ["Operator", "Viewer"] as const) {
  test(`${role} sees only allowed SOC workflows and an honest empty rule state`, async ({ page }) => {
    const requests = await mockSoc(page, role, true);
    await page.goto("/?view=soc-dashboard");
    const workflows = page.getByRole("navigation", { name: "SOC workflows" });
    await expect(workflows.getByRole("button", { name: "Wazuh alerts", exact: true })).toBeVisible();
    await expect(workflows.getByRole("button", { name: "Login audit" })).toHaveCount(0);
    await expect(workflows.getByRole("button", { name: "IP Investigation" })).toHaveCount(role === "Operator" ? 1 : 0);
    await expect(page.getByText("No Wazuh rule groups were reported in this window.")).toBeVisible();
    expect(requests.every(url => !url.pathname.includes("/audit"))).toBe(true);
    await page.goto("/?view=soc&rule=5710");
    await expect(page.getByLabel("Rule ID")).toHaveValue("5710");
  });
}
