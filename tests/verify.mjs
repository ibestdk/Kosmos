import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { get } from "node:https";
import { execFileSync } from "node:child_process";
import { eventually } from "../scripts/client.mjs";
import { createSyslogFixture, verifySyslog } from "./opnsense.mjs";

const suffix = randomUUID().slice(0, 7);
const project = "kosmos-test-" + suffix;
const mock = process.argv.includes("--mock-ai");
const oidc = process.argv.includes("--oidc");
const firewall = process.argv.includes("--browser");
const proxyPort = process.env.KOSMOS_TEST_PORT || "18080";
const tlsPort = process.env.KOSMOS_TEST_TLS_PORT || "18443";
const origin = oidc ? "https://localhost:" + tlsPort : "http://localhost:" + proxyPort;
const files = ["compose.yaml", "compose.build.yaml", ...(mock ? ["tests/compose.mock.yaml"] : []),
  ...(oidc ? ["tests/compose.oidc.yaml"] : []), ...(firewall ? ["compose.opnsense.yaml"] : [])]
  .join(process.platform === "win32" ? ";" : ":");
const version = (await readFile(new URL("../VERSION", import.meta.url), "utf8")).trim();
const testImagePrefix = "kosmos-local/" + project;
const password = "Aa1_" + randomBytes(20).toString("hex");
const syslog = firewall ? await createSyslogFixture("artifacts/" + project + "-syslog") : null;
const env = { ...process.env, ALLOW_INSECURE_HTTP: oidc ? "false" : "true", KOSMOS_PORT: proxyPort, KOSMOS_TLS_PORT: tlsPort,
  KOSMOS_ADDRESS: oidc ? "https://localhost" : "http://:8080", PUBLIC_ORIGIN: oidc ? origin : "",
  KOSMOS_PROXY_IP: process.env.TEST_PROXY_IP || "172.29.89.2", KOSMOS_SUBNET: process.env.TEST_SUBNET || "172.29.89.0/24",
  KOSMOS_DYNAMIC_IP_RANGE: process.env.TEST_DYNAMIC_IP_RANGE || "172.29.89.128/25",
  KOSMOS_DB_PASSWORD: randomBytes(32).toString("hex"), KOSMOS_APP_DB_PASSWORD: randomBytes(32).toString("hex"), COMPOSE_FILE: files,
  KOSMOS_VERSION: version, KOSMOS_IMAGE_REPOSITORY: testImagePrefix, ADMIN_USERNAME: "test-admin", ADMIN_PASSWORD: password,
  KOSMOS_ADMIN_USERNAME: "test-admin", KOSMOS_ADMIN_PASSWORD: password, KOSMOS_URL: origin, KOSMOS_COMPOSE_PROJECT: project,
  KOSMOS_EXPECT_UPGRADE: "1", KOSMOS_MOCK_AI: mock ? "1" : "0", KOSMOS_MOCK_AUTO_TRIAGE: mock ? "1" : "0",
  KOSMOS_SETUP_TOKEN: oidc ? randomBytes(32).toString("hex") : "",
  OPENROUTER_API_KEY: "", OPENROUTER_MODEL: "", AUTHENTIK_AUTHORITY: "", DISABLE_LOCAL_LOGIN: "false",
  ...syslog?.env,
};
const run = (exe, args, input) => execFileSync(exe, args, { env, input, stdio: [input === undefined ? "ignore" : "pipe", "inherit", "inherit"] });
const compose = (...args) => run("docker", ["compose", "-p", project, ...args]);
try {
  await mkdir("artifacts", { recursive: true });
  run("dotnet", ["ef", "migrations", "script", "0", "OpenRouterGui", "--project", "backend", "--output", "artifacts/" + project + ".sql"]);
  compose("up", "-d", "--wait", "db");
  compose("cp", "artifacts/" + project + ".sql", "db:/tmp/kosmos-baseline.sql");
  compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-f", "/tmp/kosmos-baseline.sql");
  if (!oidc) run("docker", ["compose", "-p", project, "exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1"],
    'INSERT INTO "Sites" ("Name","Environment") VALUES (\'upgrade-baseline\',\'Verification\');\n');
  compose("up", "-d", "--build");
  let ca;
  if (oidc) {
    const cert = "artifacts/" + project + "-ca.crt";
    await eventually(async () => {
      try { compose("cp", "gateway:/data/caddy/pki/authorities/local/root.crt", cert); return true; }
      catch { return false; }
    });
    ca = await readFile(cert);
  }
  await eventually(async () => {
    if (ca) return new Promise(resolve => get(origin + "/health/ready", { ca }, response => {
      response.resume();
      resolve(response.statusCode === 200);
    }).on("error", () => resolve(false)));
    try { return (await fetch(origin + "/health/ready")).ok; } catch { return false; }
  }, 45_000);
  if (!oidc) compose("run", "--rm", "--no-deps", "-e", "ADMIN_USERNAME", "-e", "ADMIN_PASSWORD", "api", "bootstrap-admin");
  if (!oidc) {
    const loginFixture = `INSERT INTO "Activities" ("Entity", "EntityId", "Actor", "Action", "At", "Country", "IpAddress", "Outcome")
      VALUES ('Authentication', 'map-fixture', 'map-fixture', 'Login', CURRENT_TIMESTAMP, 'TH', '192.0.2.123', 'Success');`;
    compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", loginFixture);
    run(process.execPath, ["tests/smoke.mjs"]);
  }
  if (syslog) {
    const admin = await verifySyslog(syslog, origin, env.ADMIN_USERNAME, password);
    compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", `
      INSERT INTO "FirewallEvents" ("Id", "ReceivedAt", "Firewall", "Kind", "Action", "SourceIp",
        "DestinationIp", "DestinationPort", "Interface", "Direction", "Protocol", "Rule")
      SELECT gen_random_uuid(), date_bin('5 minutes', CURRENT_TIMESTAMP, TIMESTAMPTZ 'epoch') + period,
        'firewall-test', 'Firewall', 'Blocked', source, '203.0.113.4', port, iface, 'in', 'TCP', 'notice-test'
      FROM unnest(ARRAY[INTERVAL '-1 minute', INTERVAL '1 second']) period
      CROSS JOIN (VALUES ('192.0.2.77', 'wan-test'), ('fe80::77', 'wan-test'), ('192.0.2.88', 'lan-test')) v(source, iface)
      CROSS JOIN generate_series(8300, 8302) port;
      INSERT INTO "FirewallEvents" ("Id", "ReceivedAt", "Firewall", "Kind", "Action", "SourceIp",
        "DestinationIp", "DestinationPort", "Interface", "Direction", "Protocol", "Rule")
      SELECT gen_random_uuid(), CURRENT_TIMESTAMP, 'firewall-test', 'Firewall', 'Passed', '203.0.113.222',
        '203.0.113.4', 443, 'lan-test', 'out', 'TCP', 'paging-test' FROM generate_series(1, 51);
    `);
    const paging = "/firewall/events?kind=Firewall&sourceIp=203.0.113.222";
    const first = await admin.request(paging);
    assert.equal(first.items.length, 50);
    const next = await admin.request(paging + "&" + new URLSearchParams({ until: first.until, ...first.next }));
    assert.equal(next.items.length, 1);
    assert.equal(next.next, null);
    assert(!first.items.some(item => item.id === next.items[0].id));
    const notices = await eventually(async () => {
      const result = (await admin.request("/operations/notices")).filter(x => x.key.startsWith("firewall:"));
      return result.length >= 2 && result;
    });
    assert(notices.some(x => x.kind === "Firewall block burst" && x.message.includes("3 inbound blocks on wan-test")));
    assert(notices.some(x => x.kind === "Firewall multi-port blocks" && x.message.includes("192.0.2.77")));
    assert(notices.every(x => !x.message.includes("fe80::") && !x.message.includes("lan-test")));
    console.log("PASS firewall notices use five-minute thresholds and exclude link-local and unselected interfaces");
  }
  const grants = `DO $verify$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kosmos_app' AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb)
      OR has_table_privilege('kosmos_app', 'public."Activities"', 'UPDATE,DELETE,TRUNCATE')
      OR has_table_privilege('kosmos_app', 'public."__EFMigrationsHistory"', 'UPDATE') THEN
      RAISE EXCEPTION 'Application role has unsafe audit or migration privileges';
    END IF;
  END
  $verify$;`;
  compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", grants);
  console.log("PASS least-privilege PostgreSQL role");
  if (mock) {
    compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c",
      `DO $forwarded$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM "AuditReceipts") OR NOT EXISTS
          (SELECT 1 FROM "OperationsNotices" WHERE "ForwardedAt" IS NOT NULL AND "Kind" = 'Incident awaiting acknowledgement')
        THEN RAISE EXCEPTION 'HTTPS forwarding did not record successful delivery'; END IF;
      END $forwarded$;`);
    console.log("PASS HTTPS audit and notification delivery");
  }
  if (process.argv.includes("--browser")) {
    compose("exec", "-T", "db", "pg_dump", "-U", "kosmos", "-d", "kosmos", "-Fc", "-f", "/tmp/kosmos-test.dump");
    const dump = "artifacts/" + project + ".dump";
    compose("cp", "db:/tmp/kosmos-test.dump", dump);
    run(process.execPath, ["scripts/verify-restore.mjs", dump]);
  }
  if (oidc || process.argv.includes("--browser"))
    run(process.execPath, ["web/node_modules/@playwright/test/cli.js", "test",
      oidc ? "web/tests/oidc.spec.ts" : "web/tests/ui.spec.ts", "--output", "artifacts/playwright"]);
} catch (error) {
  compose("logs", "--tail", "60", "migrate", "api", "gateway");
  throw error;
} finally {
  if (process.argv.includes("--keep")) console.log("Retained the verification stack:", project, origin);
  else compose("down", "--volumes", "--remove-orphans");
}
