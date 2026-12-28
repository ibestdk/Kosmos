import { expect, test } from "@playwright/test";

const baseUrl = (process.env.KOSMOS_URL || "http://127.0.0.1:8080").replace(/\/$/, "");

test("Backup Overview renders Config Backup Diff Viewer, Drift Badge, and Side-by-Side mode", async ({ page }) => {
  await page.route("**/api/v1/**", async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p.endsWith("/auth/me")) {
      return route.fulfill({ json: { id: "u1", username: "admin", role: "Admin", sites: [] } });
    }
    if (p.endsWith("/setup/wizard")) {
      return route.fulfill({ json: { needsSetup: false } });
    }
    if (p.endsWith("/overview")) {
      return route.fulfill({ json: { demo: false } });
    }
    if (p.endsWith("/operations/restore-drills")) {
      return route.fulfill({ json: [] });
    }
    if (p.endsWith("/operations/health")) {
      return route.fulfill({ json: { issues: [], auditForwarding: false, notificationForwarding: false, autoTriage: false } });
    }
    if (p.includes("/noc/records/")) {
      return route.fulfill({ json: [] });
    }
    if (p.endsWith("/noc/config-backups")) {
      return route.fulfill({
        json: {
          summary: { totalDevices: 1, totalSnapshots: 2, driftedDevices: 1, syncedDevices: 0 },
          devices: [
            {
              device: "bkk-core-sw01",
              site: "BKK-DC1",
              snapshotCount: 2,
              latestId: "snap-2",
              latestVersion: 2,
              latestHash: "bbbb2222cccc",
              latestAt: "2026-12-28T05:00:00Z",
              baselineId: "snap-1",
              baselineVersion: 1,
              driftDetected: true,
              status: "Drifted",
            },
          ],
          snapshots: [
            {
              id: "snap-2",
              device: "bkk-core-sw01",
              site: "BKK-DC1",
              version: 2,
              sha256: "bbbb2222ccccdddd",
              shortHash: "bbbb2222cccc",
              lineCount: 4,
              isBaseline: false,
              driftDetected: true,
              status: "Drifted",
              notes: "Added VLAN 210",
              createdBy: "admin",
              createdAt: "2026-12-28T05:00:00Z",
            },
            {
              id: "snap-1",
              device: "bkk-core-sw01",
              site: "BKK-DC1",
              version: 1,
              sha256: "aaaa1111bbbbcccc",
              shortHash: "aaaa1111bbbb",
              lineCount: 3,
              isBaseline: true,
              driftDetected: false,
              status: "Baseline",
              notes: "Golden baseline",
              createdBy: "admin",
              createdAt: "2026-12-27T05:00:00Z",
            },
          ],
        },
      });
    }
    if (p.endsWith("/noc/config-backups/diff")) {
      return route.fulfill({
        json: {
          identical: false,
          from: {
            id: "snap-1",
            device: "bkk-core-sw01",
            version: 1,
            sha256: "aaaa1111bbbbcccc",
            isBaseline: true,
            createdAt: "2026-12-27T05:00:00Z",
            lineCount: 3,
            content: "hostname bkk-core-sw01\nvlan 100\nend",
          },
          to: {
            id: "snap-2",
            device: "bkk-core-sw01",
            version: 2,
            sha256: "bbbb2222ccccdddd",
            isBaseline: false,
            createdAt: "2026-12-28T05:00:00Z",
            lineCount: 4,
            content: "hostname bkk-core-sw01\nvlan 100\nvlan 210\nend",
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto(baseUrl + "/noc/backup-and-recovery/backup-overview");
  await expect(page.getByRole("heading", { name: "Network Config Backup Diff & Golden Baseline Drift" })).toBeVisible();
  await expect(page.getByLabel("Config drift summary")).toContainText("Drift detected1");
  await expect(page.getByLabel("Configuration diff viewer")).toContainText("Drift Detected");
  await expect(page.getByLabel("Unified configuration diff")).toContainText("vlan 210");

  await page.getByRole("button", { name: "Side-by-side" }).click();
  await expect(page.getByLabel("Side-by-side configuration diff")).toContainText("vlan 210");
});
