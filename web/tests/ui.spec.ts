import { chromium, expect, test, type Cookie, type Locator, type Page } from "@playwright/test";

const baseURL = process.env.KOSMOS_URL || "http://localhost:8080";
test.use({ baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" });

let adminCookies: Cookie[] = [];

async function signInAdmin(page: Page, deviceName?: string) {
  const username = process.env.KOSMOS_ADMIN_USERNAME;
  const password = process.env.KOSMOS_ADMIN_PASSWORD;
  if (!username || !password) throw new Error("Set KOSMOS_ADMIN_USERNAME and KOSMOS_ADMIN_PASSWORD.");
  await page.goto("/");
  await page.getByRole("textbox", { name: "Username" }).fill(username);
  await page.getByLabel("Password").fill(password);
  if (deviceName) await page.getByLabel("Device name").fill(deviceName);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Operations overview" })).toBeVisible();
  adminCookies = await page.context().cookies();
}

async function openSignedInDashboard(page: Page) {
  if (adminCookies.length > 0) {
    await page.context().addCookies(adminCookies);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Operations overview" })).toBeVisible();
    return;
  }
  await signInAdmin(page, "Playwright verification");
}

async function stableBox(locator: Locator) {
  await expect(locator).toBeVisible();
  await locator.scrollIntoViewIfNeeded();
  let previous = await locator.boundingBox();
  await expect.poll(async () => {
    const current = await locator.boundingBox();
    const settled = Boolean(
      previous && current &&
      Math.abs(current.x - previous.x) < 1 &&
      Math.abs(current.y - previous.y) < 1 &&
      Math.abs(current.width - previous.width) < 1 &&
      Math.abs(current.height - previous.height) < 1,
    );
    previous = current;
    return settled;
  }).toBe(true);
  return previous!;
}

test.describe("Cosmos login", () => {
  test("renders the Three.js scene and respects motion preferences", async ({}, info) => {
    const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    try {
      const page = await browser.newPage({ baseURL });
      await page.addInitScript(() => {
        const gl = WebGL2RenderingContext.prototype;
        const draw = gl.drawArrays;
        gl.drawArrays = function (mode, first, count) {
          if (mode === this.POINTS && count > 10000 && this.canvas instanceof HTMLCanvasElement) {
            this.canvas.dataset.stars = "rendered";
          }
          draw.call(this, mode, first, count);
        };
      });
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
      const scene = page.locator(".login-scene");
      await expect(scene).toHaveAttribute("data-engine", "webgl");
      await expect(scene.locator("canvas")).toBeVisible();
      await expect(scene.locator("canvas")).toHaveAttribute("data-stars", "rendered");
      await expect(scene.locator("img")).toHaveCount(0);
      await expect(page.locator(".login-box .brand-mark")).toHaveCount(0);
      await expect(page.locator(".login-box")).toHaveCSS("backdrop-filter", "blur(24px) saturate(1.3)");
      await page.getByRole("button", { name: "Pause galaxy rotation" }).click();
      await expect(scene).toHaveAttribute("data-motion", "still");
      await page.screenshot({ path: info.outputPath("cosmos-login.png") });
      await page.getByRole("button", { name: "Resume galaxy rotation" }).click();
      await expect(scene).toHaveAttribute("data-motion", "running");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(scene).toHaveAttribute("data-motion", "still");
      await expect(page.getByRole("button", { name: "Pause galaxy rotation" })).toBeHidden();
    } finally {
      await browser.close();
    }
  });

  test("keeps login usable on mobile without WebGL", async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.addInitScript(() => {
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...args: unknown[]) {
        return type.startsWith("webgl") ? null : Reflect.apply(getContext, this, [type, ...args]);
      } as typeof getContext;
    });
    await page.goto("/");
    await expect(page.locator(".login-scene")).toHaveAttribute("data-engine", "static");
    await expect(page.locator(".login-canvas")).toBeHidden();
    await expect(page.getByRole("textbox", { name: "Username" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeInViewport();
    await page.screenshot({ path: info.outputPath("cosmos-login-mobile.png") });
  });
});

test("NOC workspace has shareable routes and a grouped sidebar", async ({ page }) => {
  const username = process.env.KOSMOS_ADMIN_USERNAME;
  const password = process.env.KOSMOS_ADMIN_PASSWORD;
  if (!username || !password) throw new Error("Set KOSMOS_ADMIN_USERNAME and KOSMOS_ADMIN_PASSWORD.");
  await page.goto("/");
  await page.getByRole("textbox", { name: "Username" }).fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("button", { name: "NOC", exact: true }).click();
  await expect(page).toHaveURL(/\/noc$/);
  await expect(page.getByRole("heading", { name: "NOC Overview" })).toBeVisible();
  const noc = page.getByRole("navigation", { name: "NOC navigation" });
  await expect(noc.locator("summary")).toHaveCount(17);
  await noc.getByText("Network", { exact: true }).click();
  await noc.getByRole("link", { name: "Network Devices", exact: true }).click();
  await expect(page).toHaveURL(/\/noc\/network\/network-devices$/);
  await expect(page.getByRole("heading", { name: "Network Devices", exact: true })).toBeVisible();
  await page.reload();
  await expect(noc.getByRole("link", { name: "Network Devices", exact: true })).toHaveAttribute("aria-current", "page");
  await noc.getByRole("link", { name: "Network Topology", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Network Topology", exact: true })).toBeVisible();
  await expect(page.getByText("Planned for a future release.")).toHaveCount(0);
  await noc.getByRole("link", { name: "Latency & Packet Loss", exact: true }).click();
  await expect(page).toHaveURL(/\/noc\/network\/latency-and-packet-loss$/);
  await expect(page.getByRole("heading", { name: "Latency & Packet Loss", exact: true })).toBeVisible();
  await page.reload();
  await expect(noc.getByRole("link", { name: "Latency & Packet Loss", exact: true })).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Network Topology" })).toBeVisible();
  await noc.getByText("Services", { exact: true }).click();
  const impactRequests: string[] = [];
  const trackImpact = (req: { url: () => string }) => {
    if (/\/api\/v1\/operations\/services\/[^/]+\/impact/.test(req.url())) impactRequests.push(req.url());
  };
  page.on("request", trackImpact);
  await noc.getByRole("link", { name: "Service Dependency Map", exact: true }).click();
  await expect(page).toHaveURL(/\/noc\/services\/service-dependency-map$/);
  await expect(page.getByRole("heading", { name: "Service Dependency Map", exact: true })).toBeVisible();
  await page.reload();
  await expect(noc.getByRole("link", { name: "Service Dependency Map", exact: true })).toHaveAttribute("aria-current", "page");
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Service Dependency Map", exact: true })).toBeVisible();
  expect(impactRequests).toHaveLength(0);
  page.off("request", trackImpact);
  await noc.getByRole("link", { name: "SSL Certificates", exact: true }).click();
  await expect(page).toHaveURL(/\/noc\/services\/ssl-certificates$/);
  await expect(page.getByRole("heading", { name: "Uptime & SSL certificates" })).toBeVisible();
  await page.reload();
  await expect(noc.getByRole("link", { name: "SSL Certificates", exact: true })).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Service Dependency Map", exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Network Topology" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Network Devices", exact: true })).toBeVisible();
  await page.goto("/?view=noc");
  await expect(page).toHaveURL(/\/noc\/network\/network-devices$/);
  await expect(page.getByRole("heading", { name: "Network Devices", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByRole("button", { name: "Open navigation", exact: true }).click();
  await noc.getByText("Incident Management", { exact: true }).click();
  await noc.getByRole("link", { name: "My Incidents", exact: true }).click();
  await expect(page.getByRole("heading", { name: "My Incidents", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/my-incidents$/);
  await noc.getByRole("button", { name: "Main menu", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
});

test.describe.serial("Operations dashboard and workflows", () => {
  test("signs in, persists theme, and customizes desktop overview layout", async ({ page }) => {
    const username = process.env.KOSMOS_ADMIN_USERNAME;
    const password = process.env.KOSMOS_ADMIN_PASSWORD;
    if (!username || !password) throw new Error("Set KOSMOS_ADMIN_USERNAME and KOSMOS_ADMIN_PASSWORD.");
    await page.goto("/");
    const login = page.getByRole("heading", { name: "Sign in", exact: true });
    await expect(login).toBeVisible();
    const iconUrl = await page.locator('link[rel="icon"]').getAttribute("href");
    expect(iconUrl).toBeTruthy();
    const icon = await page.request.get(iconUrl!);
    expect(icon.ok()).toBe(true);
    expect(icon.headers()["content-type"]).toContain("image/png");
    await page.getByRole("button", { name: "Use light theme" }).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.reload();
    await expect(login).toBeVisible();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.getByRole("button", { name: "Use dark theme" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await page.getByRole("textbox", { name: "Username" }).fill(username);
    await page.getByLabel("Password").fill(password);
    await page.getByLabel("Device name").fill("Playwright verification");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const overview = page.getByRole("heading", { name: "Operations overview" });
    await expect(overview).toBeVisible();
    adminCookies = await page.context().cookies();
    await expect(page.locator(".overview-heading").filter({ has: overview })).toHaveCSS("background-image", /galaxy[^/]*\.webp/);
    await expect(page.getByRole("button", { name: /Active alerts/ })).toBeVisible();
    await expect(page.getByText("Live updates", { exact: true })).toBeVisible();
    const map = page.getByRole("article", { name: "Connection origins" });
    await expect(map.getByRole("img", { name: "World map of connection origins by country" })).toBeVisible();
    if (process.env.KOSMOS_OPNSENSE_FIREWALL) {
      const opnsense = map.getByRole("button", { name: "OPNsense", exact: true });
      await opnsense.click();
      await expect(opnsense).toHaveAttribute("aria-pressed", "true");
      await expect(map.getByText(/inbound firewall records/)).toBeVisible();
    }
    await map.getByRole("button", { name: "Sign-ins" }).click();
    const thailand = map.getByRole("button", { name: /Thailand/ });
    await expect(thailand).toBeVisible();
    await thailand.click();
    await expect(thailand).toHaveAttribute("aria-pressed", "true");

    await page.getByRole("button", { name: "Customize dashboard" }).click();
    await page.getByRole("button", { name: "Remove AI usage today (UTC)", exact: true }).click();
    await expect(page.getByRole("article", { name: "AI usage today (UTC)", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: /^Add widget/ }).click();
    const pickerDialog = page.getByRole("dialog", { name: "Add dashboard widget" });
    await expect(pickerDialog).toBeVisible();
    await pickerDialog.getByRole("button", { name: "Add AI usage today (UTC)", exact: true }).click();
    await expect(page.getByRole("article", { name: "AI usage today (UTC)", exact: true })).toBeAttached();
    await pickerDialog.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Remove Asset health", exact: true }).click();
    if (process.env.KOSMOS_OPNSENSE_FIREWALL) {
      await page.getByRole("button", { name: /^Add widget/ }).click();
      await pickerDialog.getByRole("button", { name: "Add OPNsense firewall", exact: true }).click();
      await pickerDialog.getByRole("button", { name: "Add HAProxy traffic", exact: true }).click();
      await pickerDialog.getByRole("button", { name: "Done", exact: true }).click();
    }

    await map.scrollIntoViewIfNeeded();
    const resizeHandle = map.locator(".react-resizable-handle-se");
    const corner = await stableBox(resizeHandle);
    const original = (await map.boundingBox())!;
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.mouse.move(corner.x - original.width / 5, corner.y - 26, { steps: 10 });
    await page.mouse.up();
    await expect.poll(async () => (await map.boundingBox())!.width).toBeLessThan(original.width - 50);

    const handle = map.getByRole("button", { name: "Move or resize Connection origins", exact: true });
    const grip = await stableBox(handle);
    await page.mouse.move(grip.x + Math.min(12, grip.width / 2), grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + 115, grip.y + grip.height / 2, { steps: 9 });
    await page.mouse.up();
    await expect.poll(async () => (await map.boundingBox())!.x).toBeGreaterThan(original.x + 40);

    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByText("Dashboard layout saved.", { exact: true })).toBeVisible();
    const stored = await (await page.request.get("/api/v1/overview/layout")).json();
    expect(stored.desktop.find((item: { id: string }) => item.id === "map").x).toBeGreaterThan(0);
    expect(stored.desktop.find((item: { id: string }) => item.id === "map").w).toBeLessThan(24);
    expect(stored.mobile.find((item: { id: string }) => item.id === "map").w).toBe(12);
    await page.reload();
    await expect(map).toBeVisible();
    await expect(page.getByRole("article", { name: "Asset health", exact: true })).toHaveCount(0);
  });

  test("filters OPNsense and HAProxy widgets, investigates IPs, and attaches incident evidence", async ({ page }) => {
    test.skip(!process.env.KOSMOS_OPNSENSE_FIREWALL, "Requires OPNsense firewall fixture.");
    await openSignedInDashboard(page);
    const firewall = page.getByRole("article", { name: "OPNsense firewall", exact: true });
    await expect(firewall.getByRole("heading", { name: "Top blocked inbound sources" })).toBeVisible();
    await firewall.getByRole("button", { name: "Filter events by 192.0.2.3", exact: true }).first().click();
    await expect(firewall.getByRole("heading", { name: "Recent events · 192.0.2.3" })).toBeVisible();
    await expect(firewall.getByText(/Synthetic verification alert/)).toBeVisible();
    await firewall.getByRole("button", { name: "Clear IP filter" }).click();
    const proxy = page.getByRole("article", { name: "HAProxy traffic", exact: true });
    await proxy.getByRole("button", { name: /^shop / }).click();
    await expect(proxy.getByRole("heading", { name: "Recent HTTP requests · shop" })).toBeVisible();
    await expect(proxy.getByText(/shop\/app1/)).toBeVisible();
    await firewall.getByRole("button", { name: "192.0.2.3", exact: true }).first().click();
    await expect(page.getByRole("heading", { name: "IP Investigation" })).toBeVisible();
    const timeline = page.getByRole("heading", { name: "Timeline · 192.0.2.3" });
    await expect(timeline).toBeVisible();
    await page.getByRole("checkbox", { name: /Select Suricata event/ }).check();
    await page.getByLabel("Destination").selectOption("new");
    await page.getByRole("button", { name: "Create incident with evidence" }).click();
    await expect(page.getByRole("heading", { name: "Investigate 192.0.2.3" })).toBeVisible();
    await expect(page.getByText("Synthetic verification alert")).toBeVisible();
    await page.getByText("Find and attach events by IP", { exact: true }).click();
    await page.getByLabel("Source IP address", { exact: true }).fill("192.0.2.35");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByRole("checkbox", { name: /Select HAProxy event/ }).first().check();
    await page.getByRole("button", { name: "Show counts", exact: true }).click();
    await expect(page.getByRole("button", { name: "HAProxy 1", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Attach to incident", exact: true }).click();
    await expect(page.getByText("Attached", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Investigate 192.0.2.3" })).toBeVisible();
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await page.getByRole("button", { name: "Firewall", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Firewall", exact: true })).toBeVisible();
    await page.getByLabel("Source IP", { exact: true }).fill("192.0.2.3");
    await page.getByLabel("Firewall action").selectOption("Blocked");
    await page.getByRole("button", { name: "Apply event filters" }).click();
    await expect(page.getByRole("table").getByRole("row")).toHaveCount(2);
    await page.getByRole("button", { name: "View details" }).click();
    await expect(page.getByText("primary-rule", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Overview", exact: true }).click();
  });

  test("persists mobile layout, desktop drag-to-top, sidebar width, and default layout reset", async ({ page }) => {
    await openSignedInDashboard(page);
    const map = page.getByRole("article", { name: "Connection origins" });
    await expect(map).toBeVisible();
    const stored = await (await page.request.get("/api/v1/overview/layout")).json();

    await page.setViewportSize({ width: 390, height: 804 });
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
    await expect(page.getByRole("button", { name: "Close navigation menu" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main navigation" }).getByText("Operations desk")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "Open navigation", exact: true })).toHaveAttribute("aria-expanded", "false");
    await page.getByRole("button", { name: "Customize dashboard" }).click();
    await expect(page.getByText(/Editing mobile layout/)).toBeVisible();
    await map.getByRole("button", { name: "Move or resize Connection origins", exact: true }).press("Shift+ArrowUp");
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByText("Dashboard layout saved.", { exact: true })).toBeVisible();
    const mobile = await (await page.request.get("/api/v1/overview/layout")).json();
    expect(mobile.desktop).toEqual(stored.desktop);
    expect(mobile.mobile.find((item: { id: string }) => item.id === "map").h).toBeLessThan(19);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole("button", { name: "Customize dashboard" }).click();
    await page.getByRole("button", { name: /^Add widget/ }).click();
    const pickerDialog = page.getByRole("dialog", { name: "Add dashboard widget" });
    await pickerDialog.getByRole("button", { name: "Add Active Zabbix problems by site", exact: true }).click();
    await pickerDialog.getByRole("button", { name: "Done", exact: true }).click();
    const added = page.getByRole("button", { name: "Move or resize Active Zabbix problems by site" });
    const addedGrip = await stableBox(added);
    await page.mouse.move(addedGrip.x + 12, addedGrip.y + addedGrip.height / 2);
    await page.mouse.down();
    await page.mouse.move(addedGrip.x + 12, 3, { steps: 15 });
    await page.waitForFunction(() => window.scrollY === 0);
    const board = (await page.locator(".dashboard-board").boundingBox())!;
    await page.mouse.move(board.x + 30, board.y + 10);
    await page.mouse.up();
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByText("Dashboard layout saved.", { exact: true })).toBeVisible();
    const inserted = await (await page.request.get("/api/v1/overview/layout")).json();
    expect(inserted.desktop.find((item: { id: string }) => item.id === "zabbix-sites").y).toBe(0);
    expect(inserted.desktop.find((item: { id: string }) => item.id === "incidents").y).toBeGreaterThan(0);

    await page.setViewportSize({ width: 1280, height: 720 });
    const sidebar = page.getByRole("separator", { name: "Sidebar width" });
    await expect(sidebar).toHaveAttribute("aria-valuenow", "224");
    await sidebar.press("ArrowRight");
    await expect(sidebar).toHaveAttribute("aria-valuenow", "240");
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(sidebar).toHaveCount(0);
    await page.reload();
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(sidebar).toHaveAttribute("aria-valuenow", "240");

    await page.getByRole("button", { name: "Customize dashboard" }).click();
    await page.getByRole("button", { name: "Reset to default" }).click();
    await page.getByRole("button", { name: /^Add widget/ }).click();
    await pickerDialog.getByRole("button", { name: "Add Firewall pass and block trend", exact: true }).click();
    await pickerDialog.getByRole("button", { name: "Add Firewall blocks by day and hour", exact: true }).click();
    await pickerDialog.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("button", { name: "Save layout" }).click();
    await expect(page.getByRole("article", { name: "Asset health", exact: true })).toBeAttached();
    const flow = page.getByRole("article", { name: "Firewall pass and block trend", exact: true });
    if (process.env.KOSMOS_OPNSENSE_FIREWALL) {
      await expect(flow.getByRole("img", { name: /Firewall pass and block trend/ })).toBeVisible();
      await flow.getByRole("button", { name: /Show data/ }).click();
      await expect(flow.getByRole("table")).toBeVisible();
      await expect(page.getByRole("article", { name: "Firewall blocks by day and hour" }).getByRole("table")).toBeVisible();
    }
  });

  test("navigates SOC, Threat Intelligence, and Operations desk workflows", async ({ page }) => {
    await openSignedInDashboard(page);
    await page.getByRole("button", { name: "SOC", exact: true }).click();
    await expect(page.getByRole("heading", { name: "SOC Dashboard" })).toBeVisible();
    await page.getByRole("button", { name: "Event Search", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Event Search", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Repeated SSH authentication failures/ }).first()).toBeVisible();
    await page.goBack();
    await page.getByRole("button", { name: "Observed Detections", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Observed Detections", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Most frequent Wazuh rules", exact: true })).toBeVisible();
    await page.goBack();
    await page.getByRole("button", { name: "Wazuh alerts", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Security operations" })).toBeVisible();
    await page.getByRole("button", { name: /Repeated SSH authentication failures/ }).first().click();
    await expect(page.getByRole("heading", { name: "Alert details" })).toBeVisible();
    await expect(page.getByText("MITRE ATT&CK", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Threat Intelligence", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Threat Intelligence", exact: true })).toBeVisible();
    await expect(page.getByRole("img", { name: "World map of matched IPs by country" })).toBeVisible();
    await page.getByLabel("Origin country").selectOption("TH");
    await expect(page).toHaveURL(/country=TH/);
    await page.getByLabel("Origin country").selectOption("");
    await page.getByRole("button", { name: "Import indicators", exact: true }).click();
    await page.getByLabel("Label", { exact: true }).fill("Browser watchlist fixture");
    await page.getByLabel("Intelligence source").fill("Verification");
    await page.getByLabel("IPv4 or IPv6 addresses").fill("198.51.100.123");
    await page.getByRole("button", { name: "Add to watchlist" }).click();
    await expect(page.getByRole("button", { name: "198.51.100.123", exact: true })).toBeVisible();
    if (process.env.KOSMOS_OPNSENSE_FIREWALL) {
      await page.getByRole("button", { name: /^OPNsense: .* matches for 192\.0\.2\.3$/ }).click();
      const timelineSources = page.locator('[aria-label="Timeline sources"]');
      await expect(timelineSources.getByRole("button", { name: /^Firewall/ })).toHaveAttribute("aria-pressed", "true");
      await page.goBack();
      await page.getByRole("button", { name: "192.0.2.3", exact: true }).click();
      await expect(page.getByRole("heading", { name: "IP Investigation" })).toBeVisible();
      await expect(timelineSources.getByRole("button", { name: "All sources", exact: true })).toHaveAttribute("aria-pressed", "true");
    }
    await page.getByRole("button", { name: "Operations desk", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Suggested correlations" })).toBeVisible();
    if (process.env.KOSMOS_OPNSENSE_FIREWALL) {
      await page.getByRole("button", { name: /Service impact · Verification service/ }).click();
      await expect(page.getByRole("heading", { name: /Verification service .*Service impact/ })).toBeVisible();
      await expect(page.getByLabel("Impact window")).toHaveValue("fixed");
      await expect(page.getByRole("img", { name: /Service HTTP 5xx rate/ })).toBeVisible();
      await expect(page.getByText("66.67%", { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: "End-to-end uptime" })).toBeVisible();
      await page.getByRole("button", { name: /Multi-site fixture/ }).click();
      await page.getByRole("button", { name: /External west/ }).click();
      await expect(page.getByRole("heading", { name: "Uptime history · External west" })).toBeVisible();
      await page.getByRole("button", { name: "Add HTTP check" }).click();
      await expect(page.getByRole("checkbox", { name: "Headquarters" })).toBeChecked();
      await page.getByRole("checkbox", { name: /External east/ }).check();
      await page.getByLabel("Check name").fill("Browser check");
      await page.getByLabel("HTTP/HTTPS URL").fill("https://service.example.com/health");
      await page.getByRole("button", { name: "Save check" }).click();
      await expect(page.getByRole("button", { name: /Browser check.*Paused/ })).toBeVisible();
    }
    await page.getByRole("button", { name: "On call", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Daily on-call coverage" })).toBeVisible();
    await page.getByRole("button", { name: "Service health", exact: true }).click();
    await page.getByRole("button", { name: /Verification service/ }).click();
    await expect(page.getByText("30-day availability", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Pipeline health", exact: true }).click();
    await expect(page.getByText("Last verified restore", { exact: true })).toBeVisible();
  });

  test("verifies incident checklist, settings rules, OpenRouter routing, login audit, and sign out", async ({ page }) => {
    await openSignedInDashboard(page);
    const login = page.getByRole("heading", { name: "Sign in", exact: true });
    await page.getByRole("button", { name: "Incidents", exact: true }).click();
    await page.getByRole("button", { name: /Correlated alerts for/ }).click();
    await expect(page.getByRole("heading", { name: "Response checklist" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "Triage evidence" })).toBeChecked();
    await expect(page.getByRole("heading", { name: "Potentially affected services" })).toBeVisible();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Network rules", exact: true }).click();
    await page.getByRole("button", { name: "Add rule", exact: true }).click();
    await page.getByLabel("Rule name").fill("Browser preview test");
    await page.getByLabel("Minimum requests per backend").fill("3");
    await page.getByLabel("Evaluation window").selectOption("60");
    await page.getByLabel("Firewall name (optional)").fill("rule-fixture");
    await page.getByRole("button", { name: "Preview matches" }).click();
    await expect(page.getByRole("region", { name: "Rule preview" })).toBeVisible();
    await expect(page.getByText(/No notifications sent/)).toBeVisible();
    await page.getByRole("button", { name: "Save rule", exact: true }).click();
    await expect(page.getByRole("button", { name: "Edit Browser preview test" })).toContainText("Disabled");
    await page.route("**/api/v1/openrouter/models", route => route.fulfill({ json: [
      { id: "fixture/free:free", name: "Fixture Free", free: true, promptPerMillion: 0, completionPerMillion: 0, perRequest: 0 },
      { id: "fixture/paid", name: "Fixture Paid", free: false, promptPerMillion: 1, completionPerMillion: 2, perRequest: 0 },
    ] }));
    await page.getByRole("button", { name: "OpenRouter", exact: true }).click();
    await expect(page.getByRole("heading", { name: "OpenRouter model routing" })).toBeVisible();
    const primaryModel = page.getByLabel("Primary model");
    await primaryModel.selectOption("fixture/free:free");
    await expect(page.getByText("Catalog price: free")).toBeVisible();
    await expect(primaryModel.locator('option[value="fixture/paid"]')).toHaveCount(0);
    await page.getByRole("checkbox", { name: "Allow paid requests" }).check();
    await primaryModel.selectOption("fixture/paid");
    await expect(page.getByText("Output per million tokens", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Reserve per paid attempt")).toBeVisible();
    await expect(page.getByText("Open Kosmos over HTTPS to enter an API key.")).toBeVisible();
    await page.getByRole("button", { name: "Login audit", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Authentication events" })).toBeVisible();
    await expect(page.getByText("Playwright verification", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Use light theme" }).click();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(login).toBeVisible();
    await expect(page.locator("html")).not.toHaveClass(/dark/);
  });
});

test.describe("Asset metrics and console hardening", () => {
  test("renders AssetDetail metric charts, guards malformed AI analysis, scopes Time range, and preserves NOC sidebar groups", async ({ page }) => {
    await page.route("**/hubs/updates**", route => route.abort());
    await page.route("**/api/v1/**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/v1/auth/me") {
        await route.fulfill({ json: { username: "operator", role: "Operator" } });
        return;
      }
      if (path === "/api/v1/overview") {
        await route.fulfill({
          json: {
            now: "2026-12-26T16:00:00Z", freshness: "2026-12-26T15:45:00Z", hours: 24,
            active: 0, assets: 1, availability: 100, security: 0, openIncidents: 1, demo: false,
            severity: [], states: [], trend: [], top: [], recentIncidents: [], integrations: [], ai: { calls: 0, cost: 0 },
          },
        });
        return;
      }
      if (path === "/api/v1/overview/layout") { await route.fulfill({ json: null }); return; }
      if (path === "/api/v1/overview/connections") {
        await route.fulfill({ json: { countries: [], total: 0, unknown: 0, geoIpConfigured: false, maxMindAttribution: false, dbIpAttribution: false } });
        return;
      }
      if (path === "/api/v1/assets/asset-ci-1") {
        await route.fulfill({
          json: {
            asset: { id: "asset-ci-1", name: "core-sw-ci", site: "HQ", environment: "prod", group: "Network", tags: ["core"],
              status: "Healthy", statusAt: "2026-12-26T15:59:00Z", lastSeen: "2026-12-26T15:59:00Z", demo: false },
            status: "Healthy", identities: [], alerts: [], incidents: [],
            metrics: [
              { occurredAt: "2026-12-26T15:30:00Z", cpu: 44.2, ram: 68.5, disk: 51.0, networkBps: 125_000_000 },
              { occurredAt: "2026-12-26T15:15:00Z", cpu: 38.0, ram: 65.1, disk: 51.0, networkBps: 98_000_000 },
            ],
          },
        });
        return;
      }
      if (path === "/api/v1/incidents/inc-ci-1") {
        await route.fulfill({
          json: {
            incident: { id: "inc-ci-1", title: "Malformed AI CI check", status: "Open", priority: 3, openedAt: "2026-12-26T15:00:00Z", demo: false },
            alerts: [], assets: [], activity: [], services: [], checklistSteps: [],
            analysis: { id: "an-ci-1", state: "Completed", model: "test-model", result: "{broken-json" },
          },
        });
        return;
      }
      if (path === "/api/v1/incidents/inc-ci-1/evidence") { await route.fulfill({ json: [] }); return; }
      if (path === "/api/v1/ai") { await route.fulfill({ json: { state: "Disabled", available: false } }); return; }
      if (path === "/api/v1/assets" || path === "/api/v1/alerts" || path === "/api/v1/incidents") {
        await route.fulfill({ json: { items: [], total: 0, page: 1, pageSize: 25 } });
        return;
      }
      await route.fulfill({ json: [] });
    });

    await page.goto("/?view=asset&id=asset-ci-1");
    await expect(page.getByText("Up to 100 most recent metric samples returned for this asset.")).toBeVisible();
    await expect(page.getByRole("img", { name: /Asset CPU, RAM and disk utilization history/ })).toBeVisible();
    await expect(page.getByRole("img", { name: /Asset network throughput history/ })).toBeVisible();
    await page.getByRole("button", { name: "Table", exact: true }).click();
    await expect(page.getByRole("table").getByRole("row")).toHaveCount(3);

    await page.goto("/?view=incident&id=inc-ci-1");
    await expect(page.getByText("AI analysis output could not be formatted.")).toBeVisible();

    const toolbarRange = page.locator(".toolbar").getByLabel("Time range", { exact: true });
    await page.goto("/");
    await expect(toolbarRange).toBeVisible();
    await page.getByRole("button", { name: "Incidents", exact: true }).click();
    await expect(toolbarRange).toHaveCount(0);
    await page.getByRole("button", { name: "Alerts", exact: true }).click();
    await expect(toolbarRange).toBeVisible();

    await page.goto("/noc/network/network-devices");
    const nocNav = page.getByRole("navigation", { name: "NOC navigation" });
    const networkDetails = nocNav.locator("details", { has: page.locator("summary", { hasText: /^Network$/ }) });
    const servicesDetails = nocNav.locator("details", { has: page.locator("summary", { hasText: /^Services$/ }) });
    await expect(networkDetails).toHaveAttribute("open", "");
    await servicesDetails.locator("summary").click();
    await servicesDetails.getByRole("link", { name: "Service Overview", exact: true }).click();
    await expect(servicesDetails).toHaveAttribute("open", "");
    await expect(networkDetails).toHaveAttribute("open", "");
  });
});
