import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL, ignoreHTTPSErrors: true });

test("OIDC code exchange, mapped role, and signed audit evidence", async ({ browser, baseURL }) => {
  if (!baseURL?.startsWith("https://")) throw new Error("Run the dedicated OIDC fixture.");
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
      await expect(page.getByText("Your Authentik account has no assigned Kosmos role.")).toBeVisible();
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
