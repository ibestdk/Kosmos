import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3140";
test.use({ baseURL });

test("VLAN & IPAM renders Visual 256-slot Subnet Map and Conflict Detector", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  const slots = Array.from({ length: 256 }, (_, i) => ({
    offset: i,
    ip: `10.20.100.${i}`,
    octet: i,
    state: i === 0 || i === 255 || i === 1 ? "reserved" : i === 10 ? "conflict" : i === 20 ? "allocated" : i === 30 ? "observed" : "free",
    role: i === 0 ? "Network" : i === 255 ? "Broadcast" : i === 1 ? "Gateway" : null,
    allocations: i === 10 ? ["ipam-lease: db-01", "vpn-peer: wg-dup"] : i === 20 ? ["ipam-lease: web-01"] : [],
    observations: i === 30 ? ["fw:Firewall"] : [],
  }));

  await page.route("**/api/v1/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "operator", role: "Operator" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 0, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/noc/records/ipam-subnet") return route.fulfill({ json: [] });
    if (path === "/api/v1/noc/ipam/subnet-map") {
      return route.fulfill({
        json: {
          cidr: "10.20.100.0/24",
          prefix: 24,
          network: "10.20.100.0",
          broadcast: "10.20.100.255",
          netmask: "255.255.255.0",
          firstUsable: "10.20.100.1",
          lastUsable: "10.20.100.254",
          totalAddresses: 256,
          usableCount: 254,
          displayedSlots: 256,
          truncated: false,
          utilizationPct: 1.2,
          exhaustionWarning: false,
          summary: { reserved: 3, allocated: 1, observed: 1, conflict: 1, free: 250 },
          savedSubnets: [],
          slots,
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto("/noc/network/vlan-and-ipam");
  await expect(page.getByRole("heading", { name: "Visual IPAM & Subnet Utilization Map" })).toBeVisible();
  await expect(page.getByRole("region", { name: "IPv4 utilization grid for 10.20.100.0/24" })).toBeVisible();

  await page.getByRole("button", { name: "10.20.100.10 (conflict)" }).click();
  const details = page.getByRole("region", { name: "Selected IP address details" });
  await expect(details).toContainText("10.20.100.10");
  await expect(details).toContainText("ipam-lease: db-01");
});
