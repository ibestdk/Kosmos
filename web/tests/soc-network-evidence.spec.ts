import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL || "http://127.0.0.1:3102" });

test("Firewall and Suricata presets keep evidence scope and show source and receipt times", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname.endsWith("/auth/me")) return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (!pathname.endsWith("/firewall/events")) return route.fulfill({ json: {} });
    if (searchParams.get("signature") === "unavailable") {
      return route.fulfill({ status: 503, json: { error: "Receiver status unavailable" } });
    }
    const detected = { id: "1", kind: "Suricata", action: "Detected", signature: "Fixture signature",
      sourceIp: "192.0.2.14", firewall: "Edge", receivedAt: "2026-12-28T09:00:00Z" };
    const dropped = { ...detected, id: "2", action: "Dropped", receivedAt: "2026-12-28T08:00:00Z", occurredAt: "2026-12-28T07:59:00Z" };
    const items = searchParams.get("kind") !== "Suricata" || searchParams.get("signature") === "empty" ? []
      : searchParams.get("action") === "Dropped" ? [dropped] : [detected, dropped];
    return route.fulfill({ json: { enabled: searchParams.get("kind") === "Suricata", until: detected.receivedAt,
      items, totals: items.map(row => ({ action: row.action, kind: row.kind, count: 1 })),
      next: items.length > 0 && !searchParams.has("before") ? { before: dropped.receivedAt, beforeId: dropped.id } : null } });
  });
  const range = "rangeFrom=2026-12-28T07%3A00%3A00Z&rangeUntil=2026-12-28T10%3A00%3A00Z";
  await page.goto(`/?view=firewall&kind=Firewall&firewall=Edge&${range}`);
  await page.getByRole("button", { name: "Inbound blocked" }).click();
  await expect(page).toHaveURL(/action=Blocked/);
  const firewall = new URL(page.url()).searchParams;
  expect(firewall.get("direction")).toBe("in");
  expect(firewall.get("firewall")).toBe("Edge");
  expect(firewall.get("rangeFrom")).toBe("2026-12-28T07:00:00Z");
  await expect(page.getByText(/receiver is off/)).toBeVisible();

  await page.goto(`/?view=firewall&kind=Suricata&${range}`);
  await expect(page.getByText("Not reported")).toBeVisible();
  await page.getByText("Suricata signatures on this page (1)").click();
  const signatures = page.getByRole("table", { name: "Suricata signatures on this page" });
  await expect(signatures.getByRole("cell", { name: "1", exact: true })).toHaveCount(2);
  await signatures.getByRole("button", { name: "Fixture signature" }).click();
  await expect(page).toHaveURL(/signature=Fixture\+signature/);
  await page.getByRole("button", { name: "Dropped only" }).click();
  await expect(page).toHaveURL(/action=Dropped/);
  await expect(page.getByText(/does not confirm that each source is sending events/)).toBeVisible();

  await page.goto("/?view=soc-event-search&feed=suricata&hours=72&signature=Fixture+signature");
  await expect(page.getByRole("navigation", { name: "Security event sources" })).toBeVisible();
  await expect(page.getByRole("button", { name: "All events", exact: true })).toHaveCount(0);
  await expect(page.getByText(/^Received /).first()).toBeVisible();
  await page.getByRole("button", { name: "Older events" }).click();
  await expect(page).toHaveURL(/before=/);
  const embedded = new URL(page.url()).searchParams;
  expect(embedded.get("feed")).toBe("suricata");
  expect(embedded.get("signature")).toBe("Fixture signature");
  expect(embedded.get("hours")).toBe("72");
  const signature = page.getByRole("textbox", { name: "Suricata signature", exact: true });
  await signature.fill("unavailable");
  await page.getByRole("button", { name: "Apply event filters" }).click();
  await expect(page.getByText("Receiver status unavailable")).toBeVisible();
  await expect(page.getByText("No records matched this evidence window and filters.")).toHaveCount(0);
  await signature.fill("empty");
  await page.getByRole("button", { name: "Apply event filters" }).click();
  await expect(page.getByText("No records matched this evidence window and filters.")).toBeVisible();
});
