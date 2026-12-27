import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3135";
test.use({ baseURL });

const mockInterfaces = [
  { id: "if1", domain: "net-interface", site: "HQ-BKK", title: "core-sw-01 Gi1/0/1", status: "Online", reference: "pve-node-01", metadata: { device: "core-sw-01", ifName: "Gi1/0/1", speedMbps: 1000, inMbps: 220, outMbps: 140, errors: 0, vlan: "100", peer: "pve-node-01" } },
  { id: "if2", domain: "net-interface", site: "HQ-BKK", title: "core-sw-01 Gi1/0/2", status: "Online", reference: "k3s-worker-01", metadata: { device: "core-sw-01", ifName: "Gi1/0/2", speedMbps: 1000, inMbps: 890, outMbps: 420, errors: 0, vlan: "200", peer: "k3s-worker-01" } },
  { id: "if3", domain: "net-interface", site: "HQ-BKK", title: "core-sw-01 SFP1", status: "Online", reference: "opnsense-hq", metadata: { device: "core-sw-01", ifName: "SFP+1", speedMbps: 10000, inMbps: 4120, outMbps: 2890, errors: 0, vlan: "trunk", peer: "opnsense-hq" } },
];

test("Switch Port Faceplate Matrix renders live LEDs on Interfaces and drills down from 42U Rack Elevation", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 0, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/noc/records/net-interface") return route.fulfill({ json: mockInterfaces });
    if (path === "/api/v1/noc/records/rack") {
      return route.fulfill({
        json: [
          { id: "rk1", domain: "rack", site: "HQ-BKK", title: "core-sw-01", status: "Active", reference: "DC1-R01 · U40", metadata: { rackCode: "DC1-R01", uStart: 40, uHeight: 1, powerWatts: 180 } },
        ],
      });
    }
    if (path === "/api/v1/assets") return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } });
    if (path === "/api/v1/overview/source-widgets/firewall-ports") return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });

  // 1. Interfaces & Ports switch faceplate
  await page.goto("/noc/network/interfaces-and-ports");
  await expect(page.getByRole("heading", { name: "Interactive Switch Port Faceplate Matrix" })).toBeVisible();
  await page.getByRole("button", { name: /Port P2 \(Gi1\/0\/2\): hot/ }).click();
  const inspector = page.getByRole("region", { name: "Selected switch port details" });
  await expect(inspector).toContainText("890.0 Mbps");
  await expect(inspector).toContainText("k3s-worker-01");

  // 2. Clickable 42U Rack Elevation drill-down
  await page.goto("/noc/asset-management/rack-management");
  await page.getByRole("button", { name: /U40 core-sw-01/ }).click();
  await expect(page.getByRole("heading", { name: "Rack Device Port Matrix · core-sw-01" })).toBeVisible();
});
