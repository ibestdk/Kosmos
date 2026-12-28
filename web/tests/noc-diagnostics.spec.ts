import { expect, test } from "@playwright/test";

const baseUrl = (process.env.KOSMOS_URL || "http://127.0.0.1:8080").replace(/\/$/, "");

test("Live Network Diagnostics & TLS Inspector Workbench runs latency, TLS, and DNS probes", async ({ page }) => {
  const historyItems = [
    {
      id: "diag-hist-1",
      mode: "latency",
      host: "1.1.1.1",
      port: 443,
      site: "BKK-DC1",
      ok: true,
      status: "Healthy",
      title: "LATENCY · 1.1.1.1:443",
      summary: "TCP:443 avg 8.4 ms · min 7 / max 10 ms · jitter 1.2 ms · loss 0%",
      actor: "admin",
      executedAt: "2026-12-28T04:00:00Z",
    },
  ];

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
    if (p.endsWith("/assets")) {
      return route.fulfill({
        json: {
          items: [
            { id: "a1", name: "bkk-edge-fw01", site: "BKK-DC1", status: "Healthy", metrics: { networkBps: 450_000_000, latencyMs: 4.2, packetLossPct: 0 } },
          ],
          total: 1,
          page: 1,
          pageSize: 50,
        },
      });
    }
    if (p.endsWith("/noc/diagnostics/history")) {
      return route.fulfill({ json: { items: historyItems } });
    }
    if (p.endsWith("/noc/diagnostics/run") && route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { mode: string; target: string; port?: number };
      if (body.mode === "tls") {
        return route.fulfill({
          json: {
            id: "diag-tls-1",
            mode: "tls",
            host: body.target,
            port: body.port ?? 443,
            site: "",
            ok: true,
            status: "Healthy",
            summary: "Tls13 · 84d remaining · Chain valid · 2 SAN(s)",
            actor: "admin",
            executedAt: "2026-12-28T05:00:00Z",
            tls: {
              hostname: body.target,
              resolvedIp: "104.16.132.229",
              port: 443,
              handshakeMs: 42,
              protocol: "Tls13",
              cipherSuite: "TLS_AES_256_GCM_SHA384",
              subject: "CN=cloudflare.com",
              issuer: "CN=WE1, O=Google Trust Services, C=US",
              thumbprint: "AABBCCDD11223344",
              serialNumber: "01FF99",
              notBefore: "2026-10-01T00:00:00Z",
              notAfter: "2027-03-22T00:00:00Z",
              daysRemaining: 84,
              isExpired: false,
              isSelfSigned: false,
              chainValid: true,
              chainErrors: [],
              sans: ["cloudflare.com", "*.cloudflare.com"],
            },
          },
        });
      }
      if (body.mode === "dns") {
        return route.fulfill({
          json: {
            id: "diag-dns-1",
            mode: "dns",
            host: body.target,
            port: 53,
            site: "",
            ok: true,
            status: "Healthy",
            summary: "Resolved 3 record(s) in 14 ms (104.16.132.229, 104.16.133.229)",
            actor: "admin",
            executedAt: "2026-12-28T05:01:00Z",
            dns: {
              hostname: body.target,
              canonicalName: body.target,
              lookupMs: 14,
              ipv4: ["104.16.132.229", "104.16.133.229"],
              ipv6: ["2606:4700::6810:84e5"],
              aliases: [],
              totalRecords: 3,
            },
          },
        });
      }
      return route.fulfill({
        json: {
          id: "diag-lat-1",
          mode: "latency",
          host: body.target,
          port: body.port ?? 443,
          site: "",
          ok: true,
          status: "Healthy",
          summary: "TCP:443 avg 11.2 ms · min 9 / max 14 ms · jitter 1.5 ms · loss 0%",
          actor: "admin",
          executedAt: "2026-12-28T05:00:00Z",
          latency: {
            resolvedIp: "104.16.132.229",
            port: 443,
            sent: 5,
            received: 5,
            lossPct: 0,
            minMs: 9,
            avgMs: 11.2,
            maxMs: 14,
            jitterMs: 1.5,
            samples: [
              { seq: 1, ok: true, latencyMs: 10 },
              { seq: 2, ok: true, latencyMs: 12 },
              { seq: 3, ok: true, latencyMs: 9 },
              { seq: 4, ok: true, latencyMs: 11 },
              { seq: 5, ok: true, latencyMs: 14 },
            ],
          },
        },
      });
    }
    if (p.includes("/noc/records/")) {
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto(baseUrl + "/noc/network/network-overview");
  await expect(page.getByRole("heading", { name: "Live Network Diagnostics & TLS Inspector" })).toBeVisible();
  await expect(page.getByText("1.1.1.1:443")).toBeVisible();

  await page.getByRole("button", { name: "Run Latency probe" }).click();
  await expect(page.getByLabel("Latency statistics")).toContainText("11.2 / 9 / 14 ms");
  await expect(page.getByLabel("Per-probe latency bars")).toContainText("14ms");

  await page.getByRole("tab", { name: "TLS Inspector" }).click();
  await page.getByRole("button", { name: "Run TLS probe" }).click();
  await expect(page.getByLabel("TLS certificate summary")).toContainText("Valid (84d)");
  await expect(page.getByText("TLS_AES_256_GCM_SHA384")).toBeVisible();
  await expect(page.getByText("*.cloudflare.com")).toBeVisible();

  await page.goto(baseUrl + "/noc/services/dns-monitoring");
  await expect(page.getByRole("heading", { name: "Live Network Diagnostics & TLS Inspector" })).toBeVisible();
  await page.getByRole("button", { name: "Run DNS probe" }).click();
  await expect(page.getByLabel("DNS statistics")).toContainText("14 ms");
  await expect(page.getByText("A · 104.16.132.229")).toBeVisible();
});
