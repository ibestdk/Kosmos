import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL, ignoreHTTPSErrors: true });

test("OIDC code exchange, mapped role, and signed audit evidence", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  if (!baseURL?.startsWith("https://")) throw new Error("Run the dedicated OIDC fixture.");
  const first = await browser.newContext({ ignoreHTTPSErrors: true });
  const setup = await first.newPage();
  await setup.goto(baseURL);
  await setup.getByRole("button", { name: "Set up KOSMOS core" }).click();
  const csrfResponse = await setup.request.get("/api/v1/auth/csrf");
  const csrf = (await csrfResponse.json()).token;
  const setupPath = "/api/v1/setup/administrator";
  const adminName = process.env.KOSMOS_ADMIN_USERNAME!;
  const adminPassword = process.env.KOSMOS_ADMIN_PASSWORD!;
  const token = process.env.KOSMOS_SETUP_TOKEN!;
  const access = await setup.request.post(setupPath, { headers: { "X-CSRF-Token": csrf },
    data: { token: "0".repeat(64), username: adminName, password: adminPassword } });
  expect(access.status()).toBe(401);
  await setup.getByLabel("Setup token").fill(token);
  await setup.getByLabel("Administrator username").fill(adminName);
  await setup.getByLabel("Administrator password").fill(adminPassword);
  await setup.getByRole("button", { name: "Create administrator" }).click();
  await expect(setup.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  expect((await (await setup.request.get("/api/v1/setup/status")).json()).available).toBe(false);
  const repeated = await setup.request.post(setupPath, { headers: { "X-CSRF-Token": csrf },
    data: { token, username: "another-admin", password: adminPassword } });
  expect(repeated.status()).toBe(409);
  await setup.getByRole("textbox", { name: "Username" }).fill(adminName);
  await setup.getByLabel("Password").fill(adminPassword);
  await setup.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(setup.getByRole("heading", { name: "Site and environment" })).toBeVisible();
  await setup.getByLabel("Site name").fill("test-https-site");
  await setup.getByLabel("Environment").fill("Verification");
  await setup.getByRole("button", { name: "Create site" }).click();
  await setup.getByRole("button", { name: "Finish setup" }).click();
  await expect(setup.getByRole("heading", { name: "Operations overview" })).toBeVisible();
  await setup.getByRole("button", { name: "Settings", exact: true }).click();
  await setup.getByRole("button", { name: "Notifications", exact: true }).click();
  await setup.getByRole("button", { name: "Add channel" }).click();
  await setup.getByLabel("Channel name").fill("Signed fixture webhook");
  await setup.getByLabel("Provider").selectOption("Webhook");
  await setup.getByRole("checkbox", { name: "Health", exact: true }).check();
  await setup.getByRole("checkbox", { name: "Network", exact: true }).check();
  const fixtureUrl = "https://oidc-proxy/test-notifications";
  const fixtureSecret = "notification-fixture-signing-secret";
  await setup.getByLabel("Webhook URL").fill("https://127.0.0.1/internal");
  await setup.getByLabel("Webhook signing secret").fill(fixtureSecret);
  await setup.getByRole("button", { name: "Save channel" }).click();
  await expect(setup.getByText("Check the destination, credential and host configuration for this provider.")).toBeVisible();
  await setup.getByLabel("Webhook URL").fill(fixtureUrl);
  await setup.getByLabel("Webhook signing secret").fill(fixtureSecret);
  await setup.getByRole("button", { name: "Save channel" }).click();
  await expect(setup.getByRole("heading", { name: "Signed fixture webhook" })).toBeVisible();
  const channels = await (await setup.request.get("/api/v1/notifications")).json();
  expect(channels.channels[0].events).toEqual(expect.arrayContaining(["Alerts", "Incidents", "Health", "Network"]));
  expect(JSON.stringify(channels)).not.toContain(fixtureSecret);
  expect(JSON.stringify(channels)).not.toContain(fixtureUrl);
  await setup.getByRole("button", { name: "Send test" }).click();
  await expect.poll(async () => {
    const page = await (await setup.request.get("/api/v1/notifications/deliveries")).json();
    return page.items.find((row: { kind: string }) => row.kind === "Test")?.status;
  }, { timeout: 15_000 }).toBe("Delivered");
  await setup.getByRole("button", { name: "Enable", exact: true }).click();
  await expect(setup.getByText("Enabled", { exact: true })).toBeVisible();
  const adminCsrf = (await (await setup.request.get("/api/v1/auth/csrf")).json()).token;
  const integrationResponse = await setup.request.post("/api/v1/integrations", { headers: { "X-CSRF-Token": adminCsrf },
    data: { name: "setup-smoke", source: "zabbix", instance: "setup-smoke", site: "test-https-site", demo: false } });
  expect(integrationResponse.status()).toBe(200);
  const integration = await integrationResponse.json();
  const alert = { schemaVersion: 1, externalEventId: "setup-verification-alert", sourceInstance: "setup-smoke",
    eventType: "problem", occurredAt: new Date().toISOString(), severity: "high", title: "Fixture source alert",
    asset: { id: "fixture-node", name: "Verification asset" }, correlationKey: "setup-fixture" };
  const delivery = await setup.request.post("/api/v1/ingest/zabbix", { headers: { "X-Ingestion-Key": integration.key }, data: alert });
  expect(delivery.status()).toBe(202);
  await expect.poll(async () => {
    const page = await (await setup.request.get("/api/v1/notifications/deliveries")).json();
    return page.items.find((row: { kind: string }) => row.kind === "Alerts")?.status;
  }, { timeout: 15_000 }).toBe("Delivered");
  await first.close();

  for (const access of ["allow", "deny"]) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const idp = "https://localhost:" + (process.env.KOSMOS_IDP_TEST_PORT || "18445");
    await context.addCookies([{ name: "kosmos_oidc_fixture", value: access, url: idp, secure: true }]);
    const outgoing = page.waitForRequest(x => x.url().startsWith(idp + "/authorize?"), { timeout: 10000 });
    const callback = page.waitForResponse(x => new URL(x.url()).pathname === "/signin-authentik", { timeout: 10000 });
    await page.goto(baseURL);
    await page.getByRole("button", { name: "Continue with Authentik" }).click();
    const [authorization, received] = await Promise.all([outgoing, callback]);
    const params = new URL(authorization.url()).searchParams;
    expect(params.get("redirect_uri")).toBe(baseURL + "/signin-authentik");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(received.status()).toBe(302);
    if (access === "allow") {
      await expect(page.getByRole("heading", { name: "Operations overview" })).toBeVisible();
      const identity = await page.request.get(baseURL + "/api/v1/auth/me");
      expect((await identity.json()).role).toBe("Viewer");
      expect((await page.request.get(baseURL + "/api/v1/auth-audit")).status()).toBe(403);
    } else {
      await expect(page.getByText("Your Authentik account has no assigned KOSMOS core role.")).toBeVisible();
      expect((await page.request.get(baseURL + "/api/v1/auth/me")).status()).toBe(401);
    }
    await context.close();
  }

  const admin = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await admin.newPage();
  await page.goto(baseURL);
  await page.getByRole("textbox", { name: "Username" }).fill(process.env.KOSMOS_ADMIN_USERNAME!);
  await page.getByLabel("Password").fill(process.env.KOSMOS_ADMIN_PASSWORD!);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Operations overview" })).toBeVisible();
  const records = await page.request.get(baseURL + "/api/v1/auth-audit");
  expect((await records.json()).items).toEqual(expect.arrayContaining([
    expect.objectContaining({ authenticationMethod: "Authentik", outcome: "Success", issuer: "https://oidc-proxy/",
      providerSubject: "fixture-allow", assurance: "fixture-mfa", deviceName: "fixture-workstation", deviceSource: "Identity provider claim" }),
    expect.objectContaining({ authenticationMethod: "Authentik", outcome: "Denied", providerSubject: "fixture-deny" }),
  ]));
  await admin.close();
});
