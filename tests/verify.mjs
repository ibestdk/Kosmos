import assert from "node:assert/strict";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { get, request as httpsRequest } from "node:https";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { eventually } from "../scripts/client.mjs";
import { createSyslogFixture, verifySyslog } from "./opnsense.mjs";

const suffix = randomUUID().slice(0, 7);
const project = "kosmos-test-" + suffix;
const mock = process.argv.includes("--mock-ai");
const oidc = process.argv.includes("--oidc");
const firewall = process.argv.includes("--browser");
const proxyPort = process.env.KOSMOS_TEST_PORT || "18080";
const tlsPort = process.env.KOSMOS_TEST_TLS_PORT || "18443";
const origin = oidc ? "https://localhost:" + tlsPort : "http://" + (firewall ? "127.0.0.1:" : "localhost:") + proxyPort;
const files = ["compose.yaml", "compose.build.yaml", ...(process.env.KOSMOS_TEST_VULNERABILITY_GRANTS === "1" ? ["tests/compose.vulnerability-grants.yaml"] : []),
  ...(mock ? ["tests/compose.mock.yaml"] : []),
  ...(oidc ? ["tests/compose.oidc.yaml"] : []), ...(firewall ? ["compose.opnsense.yaml", "tests/compose.uptime.yaml", "tests/compose.geoip.yaml"] : [])]
  .join(process.platform === "win32" ? ";" : ":");
const version = (await readFile(new URL("../VERSION", import.meta.url), "utf8")).trim();
const testImagePrefix = "kosmos-local/" + project;
const password = "Aa1_" + randomBytes(20).toString("hex");
const syslog = firewall ? await createSyslogFixture("artifacts/" + project + "-syslog") : null;
const env = { ...process.env, ALLOW_INSECURE_HTTP: oidc ? "false" : "true", KOSMOS_PORT: proxyPort, KOSMOS_TLS_PORT: tlsPort,
  KOSMOS_ADDRESS: oidc ? "https://localhost" : firewall ? "http://:8080, https://localhost, https://gateway" : "http://:8080",
  PUBLIC_ORIGIN: oidc ? origin : "",
  KOSMOS_PROXY_IP: process.env.TEST_PROXY_IP || "172.29.89.2", KOSMOS_SUBNET: process.env.TEST_SUBNET || "172.29.89.0/24",
  KOSMOS_DYNAMIC_IP_RANGE: process.env.TEST_DYNAMIC_IP_RANGE || "172.29.89.128/25",
  KOSMOS_DB_PASSWORD: randomBytes(32).toString("hex"), KOSMOS_APP_DB_PASSWORD: randomBytes(32).toString("hex"), COMPOSE_FILE: files,
  KOSMOS_VERSION: version, KOSMOS_IMAGE_REPOSITORY: testImagePrefix, ADMIN_USERNAME: "test-admin", ADMIN_PASSWORD: password,
  KOSMOS_POSTGRES_IMAGE: "postgres:17",
  KOSMOS_ADMIN_USERNAME: "test-admin", KOSMOS_ADMIN_PASSWORD: password, KOSMOS_URL: origin, KOSMOS_COMPOSE_PROJECT: project,
  KOSMOS_EXPECT_UPGRADE: "1", KOSMOS_MOCK_AI: mock ? "1" : "0", KOSMOS_MOCK_AUTO_TRIAGE: mock ? "1" : "0",
  KOSMOS_SETUP_TOKEN: oidc ? randomBytes(32).toString("hex") : "",
  OPENROUTER_API_KEY: "", OPENROUTER_MODEL: "", AUTHENTIK_AUTHORITY: "", DISABLE_LOCAL_LOGIN: "false",
  OPNSENSE_GEOIP_RULE_IDS: "primary-rule",
  ...syslog?.env,
};
const run = (exe, args, input) => execFileSync(exe, args, { env, input, stdio: [input === undefined ? "ignore" : "pipe", "inherit", "inherit"] });
const compose = (...args) => run("docker", ["compose", "-p", project, ...args]);
const caFile = "artifacts/" + project + "-ca.crt";
try {
  await mkdir("artifacts", { recursive: true });
  run("dotnet", ["ef", "migrations", "script", "0", "OpenRouterGui", "--project", "backend", "--output", "artifacts/" + project + ".sql"]);
  compose("up", "-d", "--wait", "--no-build", "--pull", "missing", "db");
  compose("cp", "artifacts/" + project + ".sql", "db:/tmp/kosmos-baseline.sql");
  compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-f", "/tmp/kosmos-baseline.sql");
  if (!oidc) run("docker", ["compose", "-p", project, "exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1"],
    'INSERT INTO "Sites" ("Name","Environment") VALUES (\'upgrade-baseline\',\'Verification\');\n');
  const inspectDatabase = () => execFileSync("docker", ["compose", "-p", project, "exec", "-T", "db", "psql", "-U", "kosmos",
    "-d", "kosmos", "-XAt", "-v", "ON_ERROR_STOP=1", "-c", "SELECT system_identifier FROM pg_control_system()"],
  { env, encoding: "utf8" }).trim();
  const originalCluster = inspectDatabase();
  delete env.KOSMOS_POSTGRES_IMAGE;
  compose("up", "-d", "--build", "--wait", "db");
  assert.equal(inspectDatabase(), originalCluster, "The PostgreSQL image must reuse the existing database cluster.");
  compose("exec", "-T", "db", "sh", "-ec", 'test "$(id -un "$(awk \'/^Uid:/ { print $2 }\' /proc/1/status)")" = postgres && ! command -v gosu');
  console.log("PASS PostgreSQL 17 image upgrade reuses the original cluster and runs as postgres");
  compose("up", "-d", "--build");
  let ca;
  if (oidc || firewall) {
    await eventually(async () => {
      try { compose("cp", "gateway:/data/caddy/pki/authorities/local/root.crt", caFile); return true; }
      catch { return false; }
    });
    await chmod(caFile, 0o644);
    ca = await readFile(caFile);
  }
  await eventually(async () => {
    if (oidc) return new Promise(resolve => get(origin + "/health/ready", { ca }, response => {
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
    const watchlist = "/threat-intelligence";
    const watched = await admin.request(watchlist + "/indicators", { method: "POST",
      body: { label: "Network indicator fixture", source: "Verification", addresses: "192.0.2.3,192.0.2.35,2001:0db8:0:0:0:0:0:35" } });
    assert.equal(watched.added, 3);
    const ioc = await admin.request("/overview/connections/opnsense?hours=1&category=ioc");
    assert.equal(ioc.total, 1);
    const watchedRows = (await admin.request(watchlist + "?hours=1")).indicators;
    const firewallIndicator = watchedRows.find(row => row.ip === "192.0.2.3");
    assert.equal(firewallIndicator.firewall, 2);
    assert.equal(firewallIndicator.suricata, 1);
    assert.equal(watchedRows.find(row => row.ip === "192.0.2.35").haProxy, 1);
    assert.equal(watchedRows.find(row => row.ip === "2001:db8::35").haProxy, 1);
    console.log("PASS threat watchlist correlates inbound firewall, Suricata and HAProxy telemetry including IPv6");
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
    compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", `
      INSERT INTO "NotificationChannels" ("Id","Name","Provider","ProtectedConfiguration","Enabled","MinSeverity","Events","CreatedAt")
      VALUES (gen_random_uuid(), 'network-rule-eligible', 'Email', 'local-fixture', TRUE, 2, ARRAY['Network'], CURRENT_TIMESTAMP),
             (gen_random_uuid(), 'network-rule-high-only', 'Email', 'local-fixture', TRUE, 4, ARRAY['Network'], CURRENT_TIMESTAMP);
      INSERT INTO "FirewallEvents" ("Id","ReceivedAt","Firewall","Kind","Action","SourceIp","DestinationIp","DestinationPort",
           "Interface","Direction","Protocol","Rule","Signature","Backend","HttpStatus")
      SELECT gen_random_uuid(), date_bin('1 hour', CURRENT_TIMESTAMP - INTERVAL '15 seconds', TIMESTAMPTZ 'epoch') + gap,
          'rule-fixture', kind, action, source, '203.0.113.10', port, 'wan-rules', 'in', 'TCP', 'network-fixture', signature, backend, status
      FROM (VALUES (INTERVAL '-5 minutes'), (INTERVAL '-65 minutes'), (INTERVAL '+55 minutes')) t(gap)
      CROSS JOIN (VALUES
        ('HAProxy', '', '192.0.2.10', 443, NULL, 'shop-fixture', 503),
        ('HAProxy', '', '192.0.2.11', 443, NULL, 'shop-fixture', 500),
        ('HAProxy', '', '192.0.2.12', 443, NULL, 'shop-fixture', 200),
        ('HAProxy', '', '192.0.2.13', 443, NULL, 'small-fixture', 503),
        ('Suricata', 'Detected', '192.0.2.14', 443, 'Synthetic alert rule', NULL, NULL),
        ('Suricata', 'Detected', '192.0.2.14', 443, 'Synthetic alert rule', NULL, NULL),
        ('Firewall', 'Blocked', '192.0.2.15', 443, NULL, NULL, NULL),
        ('Firewall', 'Blocked', '192.0.2.15', 8443, NULL, NULL, NULL),
        ('Firewall', 'Blocked', 'fe80::1', 8443, NULL, NULL, NULL)
      ) example(kind, action, source, port, signature, backend, status);
    `);
    const networkRules = ["proxy-5xx", "suricata-repeat", "firewall-blocks", "firewall-ports"].map(kind => ({
      kind, name: "Verify " + kind, enabled: true, threshold: kind === "proxy-5xx" ? 35 : 2, minRequests: 3,
      windowMinutes: 60, cooldownMinutes: 120, severity: 3, firewall: "rule-fixture",
    }));
    for (const rule of networkRules) {
      const preview = await admin.request("/operations/network-rules/preview", { method: "POST", body: { rule, hours: 6 } });
      assert(preview.qualifying >= 2 && preview.suppressed >= 1);
      assert(preview.items.every(row => row.path.includes("view=firewall")));
    }
    assert(!(await admin.request("/operations/notices")).some(x => x.key.startsWith("network-rule:")));
    for (const rule of networkRules) await admin.request("/operations/network-rules", { method: "POST", body: rule });
    const matches = await eventually(async () => {
      const response = (await admin.request("/operations/notices")).filter(x => x.key.startsWith("network-rule:"));
      return response.length >= networkRules.length && response;
    }, 45_000);
    assert.equal(matches.length, 4);
    assert(matches.every(x => x.severity === 3 && x.evidencePath.startsWith("/?view=firewall")));
    const proxy = matches.find(x => x.kind === "Verify proxy-5xx");
    assert(proxy.message.includes("2 HTTP 5xx responses out of 3 requests (66.67%)"));
    const query = new URL(proxy.evidencePath, origin).searchParams;
    query.delete("view");
    const evidence = await admin.request("/firewall/events?" + query);
    assert.equal(evidence.items.length, 2);
    assert(evidence.items.every(row => row.backend === "shop-fixture" && row.httpStatus >= 500));
    const service = (await admin.request("/operations/services")).find(x => x.service.name.startsWith("Verification service ")).service;
    const servicePath = "/operations/services/" + service.id;
    await admin.request(servicePath + "/bindings", { method: "PUT", expected: 204,
      body: { owner: env.ADMIN_USERNAME, backends: [{ firewall: "rule-fixture", backend: "shop-fixture" }] } });
    const notice = (await admin.request("/operations/notices")).find(x => x.key === proxy.key);
    const link = notice.services.find(x => x.id === service.id);
    assert(link?.from && link?.until);
    const impact = await admin.request(servicePath + "/impact?" + new URLSearchParams({ from: link.from, until: link.until }));
    assert.equal(impact.series.reduce((sum, point) => sum + point.requests, 0), 3);
    assert(impact.series.every(point => point.backend === "shop-fixture"));
    const errors = impact.events.filter(x => x.source === "HAProxy");
    assert(errors.some(x => x.detail.includes("66.67%")));
    const incident = await admin.request(servicePath + "/evidence", { method: "POST",
      body: { from: impact.start, until: impact.end, events: errors.map(x => x.id), title: "Service impact verification", priority: 2 } });
    const serviceIncident = await admin.request("/incidents/" + incident.incidentId);
    assert.equal(serviceIncident.incident.owner, env.ADMIN_USERNAME);
    assert(serviceIncident.services.some(x => x.id === service.id));
    assert((await admin.request("/incidents/" + incident.incidentId + "/evidence")).some(x => x.source === "Service · HAProxy"));
    compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", `
      DO $verify$ BEGIN
        IF (SELECT COUNT(*) FROM "NotificationDeliveries" d JOIN "NotificationChannels" c ON c."Id"=d."ChannelId"
             WHERE d."EventKey" LIKE 'network-rule:%' AND d."Kind"='Network' AND c."Name"='network-rule-eligible') <> 4 OR
           EXISTS (SELECT 1 FROM "NotificationDeliveries" d JOIN "NotificationChannels" c ON c."Id"=d."ChannelId"
             WHERE d."EventKey" LIKE 'network-rule:%' AND c."Name"='network-rule-high-only')
        THEN RAISE EXCEPTION 'Network rule delivery routing failed'; END IF;
      END $verify$;
    `);
    console.log("PASS network rules evaluate complete windows, preview cooldowns, link evidence and honor channel severity");
    const uptimePath = servicePath + "/uptime";
    const settings = { name: "Uptime HTTP fixture", enabled: true, intervalSeconds: 900, timeoutSeconds: 5,
      expectedStatus: 200, failuresToAlert: 2, successesToRecover: 2, severity: 3 };
    await admin.request(uptimePath, { method: "POST", body: { ...settings, url: "http://uptime-fixture:8080/?token=fixture" }, expected: 400 });
    const httpCheck = await admin.request(uptimePath, { method: "POST", body: { ...settings, url: "http://uptime-fixture:8080/" } });
    const httpsCheck = await admin.request(uptimePath, { method: "POST", body: {
      ...settings, name: "Uptime HTTPS fixture", url: "https://uptime-fixture/",
    } });
    const readCheck = async (id, predicate) => eventually(async () => {
      const check = (await admin.request(uptimePath)).find(x => x.id === id);
      return check && predicate(check) && check;
    }, 30_000);
    const original = await readCheck(httpCheck.id, x => x.state === "Up");
    const tlsCheck = await readCheck(httpsCheck.id, x => x.state === "Up");
    assert(tlsCheck.latest.certificateUntil && tlsCheck.latest.statusCode === 200);
    const rerun = id => compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c",
      `UPDATE "UptimeChecks" SET "NextAt" = CURRENT_TIMESTAMP WHERE "Id" = '${id}';`);
    compose("exec", "-T", "uptime-fixture", "touch", "/tmp/uptime-down");
    rerun(httpCheck.id);
    const firstFailure = await readCheck(httpCheck.id, x => x.lastCheckedAt !== original.lastCheckedAt && x.latest?.statusCode === 503);
    assert.equal(firstFailure.state, "Up");
    rerun(httpCheck.id);
    const down = await readCheck(httpCheck.id, x => x.state === "Down");
    compose("exec", "-T", "uptime-fixture", "rm", "/tmp/uptime-down");
    rerun(httpCheck.id);
    const firstPass = await readCheck(httpCheck.id, x => x.lastCheckedAt !== down.lastCheckedAt && x.latest?.statusCode === 200);
    assert.equal(firstPass.state, "Down");
    rerun(httpCheck.id);
    await readCheck(httpCheck.id, x => x.state === "Up");
    const got = (await admin.request("/operations/notices")).filter(x => x.key.startsWith("uptime:"));
    assert.equal(got.length, 2);
    assert(got.some(x => x.kind.includes("Uptime down")) && got.some(x => x.kind.includes("Uptime recovered")));
    assert(got.every(x => x.evidencePath.includes(httpCheck.id) && x.severity === 3));
    const uptimeHistory = await admin.request(uptimePath + "/" + httpCheck.id + "/history");
    assert.equal(uptimeHistory.recent.length, 5);
    assert.equal(uptimeHistory.buckets.reduce((sum, row) => sum + row.failed, 0), 2);
    compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", `
      DO $verify$ BEGIN
        IF (SELECT COUNT(*) FROM "NotificationDeliveries" d JOIN "NotificationChannels" c ON c."Id"=d."ChannelId"
             WHERE d."EventKey" LIKE 'uptime:%' AND d."Kind"='Network' AND c."Name"='network-rule-eligible') <> 2 OR
           EXISTS (SELECT 1 FROM "NotificationDeliveries" d JOIN "NotificationChannels" c ON c."Id"=d."ChannelId"
             WHERE d."EventKey" LIKE 'uptime:%' AND c."Name"='network-rule-high-only')
        THEN RAISE EXCEPTION 'Uptime delivery routing failed'; END IF;
      END $verify$;
    `);
    console.log("PASS HTTP and validated HTTPS uptime checks, down and recovery thresholds, history and existing Network delivery");
    const probePath = "/uptime-probes";
    const enroll = name => admin.request(probePath, { method: "POST", body: { name } });
    const east = await enroll("External east");
    const west = await enroll("External west");
    const multi = await admin.request(uptimePath, { method: "POST", body: {
      ...settings, name: "Multi-site fixture", url: "http://uptime-fixture:8080/", headquarters: false,
      probes: [east.id, west.id], intervalSeconds: 900, failuresToAlert: 1, successesToRecover: 1,
    } });
    const ingress = "/api/v1/ingest/uptime-probe/";
    const insecure = await fetch(origin + ingress + "poll", { method: "POST", headers: { Authorization: "Bearer " + east.token } });
    assert.equal(insecure.status, 401);
    const send = (probe, path, body, expected) => new Promise((resolve, reject) => {
      const payload = body && JSON.stringify(body);
      const headers = { Authorization: "Bearer " + probe.token };
      if (payload) Object.assign(headers, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
      const req = httpsRequest("https://localhost:" + tlsPort + ingress + path, { method: "POST", ca, headers }, res => {
        res.setEncoding("utf8");
        let json = "";
        res.on("data", chunk => { json += chunk; });
        res.on("end", () => {
          try {
            assert.equal(res.statusCode, expected, path + " " + json);
            resolve(json ? JSON.parse(json) : undefined);
          } catch (err) { reject(err); }
        });
      });
      req.on("error", reject);
      req.end(payload);
    });
    const poll = probe => send(probe, "poll", undefined, 200);
    const result = (probe, job, statusCode, expected = 204) => send(probe, "result", {
      job, statusCode, durationMs: 12, outcome: statusCode === 200 ? "Passed" : "Failed",
    }, expected);
    const sql = query => compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", query);
    const due = probe => sql(`UPDATE "UptimeAgentChecks" SET "NextAt"=CURRENT_TIMESTAMP
      WHERE "CheckId"='${multi.id}' AND "ProbeId"='${probe.id}'`);
    const check = async () => (await admin.request(uptimePath)).find(x => x.id === multi.id);
    const noticeKind = (kind, subject) => eventually(async () => (await admin.request("/operations/notices"))
      .find(x => x.kind.startsWith(kind) && x.kind.includes(subject)));
    const firstJob = await poll(east);
    assert.equal(firstJob.checkId, multi.id);
    await result(west, firstJob, 200, 409);
    await result(east, firstJob, 200);
    await result(east, firstJob, 200, 409);
    await result(west, await poll(west), 200);
    assert.deepEqual((await check()).locations.map(p => p.name), ["External east", "External west"]);
    assert.equal((await check()).overall, "Up");
    due(east);
    await result(east, await poll(east), 503);
    assert.equal((await check()).overall, "One site down");
    await noticeKind("Uptime down at one site", "Multi-site fixture");
    due(west);
    await result(west, await poll(west), 503);
    assert.equal((await check()).overall, "Multiple sites down");
    await noticeKind("Uptime down at multiple sites", "Multi-site fixture");
    sql(`UPDATE "UptimeAgents" SET "LastSeen"=CURRENT_TIMESTAMP-INTERVAL '2 minutes' WHERE "Id"='${west.id}'`);
    await noticeKind("Probe disconnected", "External west");
    assert.equal((await check()).locations.find(p => p.id === west.id).state, "Unknown");
    await result(west, await poll(west), 200);
    await noticeKind("Probe reconnected", "External west");
    due(east);
    await result(east, await poll(east), 200);
    const recovered = (await admin.request("/operations/notices")).find(x => x.kind.startsWith("Uptime recovered") && x.kind.includes("Multi-site fixture"));
    assert(recovered?.evidencePath.includes(multi.id));
    for (const probe of [east, west]) {
      const history = await admin.request(uptimePath + "/" + multi.id + "/history?probe=" + probe.id);
      assert.equal(history.recent.length, 3);
    }
    const registry = await admin.request(probePath);
    assert(registry.every(p => !Object.hasOwn(p, "token") && !Object.hasOwn(p, "keyHash")));
    console.log("PASS HTTPS probe authentication, lease isolation, outage scope, disconnects, recovery and per-location history");

    const dockerProbe = await enroll("Docker fixture");
    const runnerChecks = [];
    for (const [name, url] of [["Allowed origin", "http://uptime-fixture:8080/"], ["Unapproved origin", "http://uptime-fixture/"]]) {
      runnerChecks.push(await admin.request(uptimePath, { method: "POST", body: {
        ...settings, name, url, headquarters: false, probes: [dockerProbe.id], intervalSeconds: 900,
      } }));
    }
    const runner = project + "-external-probe";
    Object.assign(env, {
      KOSMOS_PROBE_SERVER: "https://gateway", KOSMOS_PROBE_TOKEN: dockerProbe.token,
      KOSMOS_PROBE_TARGET_ORIGINS: "http://uptime-fixture:8080",
      KOSMOS_UPTIME_INTERNAL_TARGETS: "http://uptime-fixture:8080=" + (env.KOSMOS_TEST_UPTIME_IP || "172.29.89.4"),
    });
    run("docker", ["run", "-d", "--rm", "--name", runner, "--network", project + "_core", "--read-only",
      "--cap-drop", "ALL", "--mount", "type=bind,source=" + resolve(caFile) + ",target=/tmp/kosmos-ca.crt,readonly",
      "-e", "SSL_CERT_FILE=/tmp/kosmos-ca.crt", "-e", "KOSMOS_PROBE_SERVER", "-e", "KOSMOS_PROBE_TOKEN",
      "-e", "KOSMOS_PROBE_TARGET_ORIGINS", "-e", "KOSMOS_UPTIME_INTERNAL_TARGETS", testImagePrefix + "-api:" + version, "uptime-probe"]);
    try {
      for (const [index, outcome] of ["Passed", "Blocked"].entries()) {
        const historyPath = uptimePath + "/" + runnerChecks[index].id + "/history?probe=" + dockerProbe.id;
        const sample = await eventually(async () => (await admin.request(historyPath)).recent[0], 30_000);
        assert.equal(sample.outcome, outcome);
      }
    } catch (error) {
      run("docker", ["logs", runner]);
      throw error;
    } finally {
      run("docker", ["stop", runner]);
      delete env.KOSMOS_PROBE_TOKEN;
    }
    console.log("PASS outbound Docker probe runs HTTP checks and rejects unapproved origins");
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
