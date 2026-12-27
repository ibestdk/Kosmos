import { expect, test } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://127.0.0.1:3131";
test.use({ baseURL });

test("Proxmox VE and Kubernetes/K3s live poller cards support Admin config and Sync Now", async ({ page }) => {
  await page.route("**/hubs/updates**", route => route.abort());
  let proxmoxSynced = 12;
  let k8sSynced = 28;

  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path === "/api/v1/auth/me") return route.fulfill({ json: { username: "admin", role: "Admin" } });
    if (path === "/api/v1/auth/csrf") return route.fulfill({ json: { token: "csrf-ok" } });
    if (path === "/api/v1/setup/wizard") return route.fulfill({ json: { needsSetup: false } });
    if (path === "/api/v1/noc/nav-counts") return route.fulfill({ json: { activeAlerts: 0, openIncidents: 0, activeMaintenance: 0, pendingApprovals: 0 } });
    if (path === "/api/v1/noc/connectors/proxmox/config" && method === "GET") {
      return route.fulfill({ json: { kind: "proxmox", configured: true, enabled: true, baseUrl: "https://pve.example.internal:8006", site: "HQ-BKK", clusterName: "pve-bkk-01", pollIntervalSeconds: 300, hasToken: true, lastSyncAt: "2026-12-28T02:50:00Z", lastSyncedCount: proxmoxSynced } });
    }
    if (path === "/api/v1/noc/connectors/proxmox/sync" && method === "POST") {
      proxmoxSynced = 14;
      return route.fulfill({ json: { kind: "proxmox", ok: true, syncedCount: 14, lastSyncAt: "2026-12-28T03:00:00Z", lastSyncedCount: 14 } });
    }
    if (path === "/api/v1/noc/connectors/k8s/config" && method === "GET") {
      return route.fulfill({ json: { kind: "k8s", configured: true, enabled: true, baseUrl: "https://k3s.example.internal:6443", site: "HQ-BKK", clusterName: "k3s-prod", pollIntervalSeconds: 300, hasToken: true, lastSyncAt: "2026-12-28T02:55:00Z", lastSyncedCount: k8sSynced } });
    }
    if (path === "/api/v1/noc/connectors/k8s/sync" && method === "POST") {
      k8sSynced = 31;
      return route.fulfill({ json: { kind: "k8s", ok: true, syncedCount: 31, lastSyncAt: "2026-12-28T03:00:00Z", lastSyncedCount: 31 } });
    }
    if (path === "/api/v1/noc/records/infra-item" || path === "/api/v1/noc/records/container-item") return route.fulfill({ json: [] });
    if (path === "/api/v1/assets") return route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 20 } });
    if (path === "/api/v1/noc/capacity") return route.fulfill({ json: { items: [] } });
    return route.fulfill({ json: {} });
  });

  // 1. Proxmox VE live poller on NOC Infrastructure
  await page.goto("/noc/infrastructure/virtualization");
  await expect(page.getByRole("heading", { name: "Proxmox VE Live Poller (Read-Only)" })).toBeVisible();
  await expect(page.getByText("pve-bkk-01")).toBeVisible();
  await page.getByRole("button", { name: "Sync Now" }).click();
  await expect(page.getByText("Synced 14 live Proxmox items.")).toBeVisible();

  // 2. K3s / Kubernetes live poller on NOC Containers
  await page.goto("/noc/containers/cluster-overview");
  await expect(page.getByRole("heading", { name: "Kubernetes / K3s Live Poller (Read-Only)" })).toBeVisible();
  await expect(page.getByText("k3s-prod")).toBeVisible();
  await page.getByRole("button", { name: "Sync Now" }).click();
  await expect(page.getByText("Synced 31 live Kubernetes items.")).toBeVisible();
});
