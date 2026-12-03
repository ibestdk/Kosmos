import { expect, test } from "@playwright/test";

test.use({ baseURL: process.env.KOSMOS_URL, ignoreHTTPSErrors: true });

test("OIDC code exchange, mapped role, and signed audit evidence", async ({ browser, baseURL }) => {
  if (!baseURL?.startsWith("https://")) throw new Error("Run the dedicated OIDC fixture.");
  for (const access of ["allow", "deny"]) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    await page.route("https://oidc-proxy/authorize?**", async route => {
      const authorization = new URL(route.request().url());
      const redirect = authorization.searchParams.get("redirect_uri")!;
      expect(redirect).toBe(baseURL + "/signin-authentik");
      expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authorization.searchParams.get("response_type")).toBe("code");
      const code = Buffer.from(JSON.stringify({
        nonce: authorization.searchParams.get("nonce"), challenge: authorization.searchParams.get("code_challenge"), redirect, access,
      })).toString("base64url");
      const callback = new URL(redirect);
      callback.searchParams.set("code", code);
      callback.searchParams.set("state", authorization.searchParams.get("state")!);
      await route.fulfill({ status: 302, headers: { Location: callback.href } });
    });
    await page.goto(baseURL);
    await page.getByRole("button", { name: "Continue with Authentik" }).click();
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
