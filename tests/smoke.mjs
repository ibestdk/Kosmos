import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { Client, eventually } from "../scripts/client.mjs";

const origin = process.env.KOSMOS_URL || "http://localhost:8080";
const user = process.env.KOSMOS_ADMIN_USERNAME, password = process.env.KOSMOS_ADMIN_PASSWORD;
if (!user || !password) throw new Error("Set smoke-test administrator credentials.");
const suffix = randomUUID().slice(0, 8);
const client = new Client(origin);
const guest = new Client(origin);
await guest.request("/alerts", { expected: 401 });
await guest.login(user, "invalid-password", "invalid-device-" + suffix, 401, {
  "X-Forwarded-For": "198.51.100.91", "User-Agent": "Kosmos verification runner",
});
await client.login(user, password, "verified-device-" + suffix);
assert.equal((await client.request("/auth/me")).role, "Admin");
const canary = (await client.request("/sites")).some(x => x.name === "upgrade-baseline");
if (process.env.KOSMOS_EXPECT_UPGRADE === "1") assert(canary, "Previous schema data survived migration");

const acctPassword = "Aa1_" + randomBytes(18).toString("hex");
const viewer = new Client(origin), operator = new Client(origin);
for (const [account, role] of [[viewer, "Viewer"], [operator, "Operator"]]) {
  const name = role.toLowerCase() + "-" + suffix;
  await client.request("/users", { method: "POST", body: { username: name, password: acctPassword, role }, expected: 204 });
  await account.login(name, acctPassword);
  assert.equal((await account.request("/auth/me")).role, role);
}
await viewer.request("/audit", { expected: 403 });
await viewer.request("/auth-audit", { expected: 403 });
await operator.request("/integrations", { expected: 403 });
await viewer.request("/threat-intelligence", { expected: 403 });
await operator.request("/threat-intelligence/indicators", { method: "POST", body: {}, expected: 403 });
await operator.request("/operations/network-rules", { expected: 403 });
await viewer.request("/operations/network-rules/preview", { method: "POST", body: {}, expected: 403 });
await client.request("/operations/network-rules", { method: "POST", body: {
  name: "Invalid window", kind: "proxy-5xx", windowMinutes: 14, cooldownMinutes: 30, threshold: 1, minRequests: 100, severity: 3,
}, expected: 400 });
await client.request("/sites", { method: "POST", csrf: false, body: { name: "csrf-denied", environment: "Test" }, expected: 400 });
const succeeded = await client.request("/auth-audit?outcome=Success");
assert(succeeded.items.some(x => x.deviceName === "verified-device-" + suffix && x.deviceSource === "User supplied" && x.ipAddress));
const failed = await client.request("/auth-audit?outcome=Failure");
assert(failed.items.some(x => x.deviceName === "invalid-device-" + suffix && x.ipAddress !== "198.51.100.91"));
const exported = await client.request("/auth-audit/export");
assert(exported.items.some(x => x.deviceName === "verified-device-" + suffix));
assert(!JSON.stringify(exported).includes(password));
console.log("PASS authentication, role enforcement, CSRF, forwarded-IP spoof rejection and audit export");

const dashboardPath = "/overview/layout";
const mapSettings = {
  desktop: [{ id: "map", x: 3, y: 4, w: 16, h: 13 }],
  mobile: [{ id: "map", x: 1, y: 2, w: 10, h: 17 }],
};
await guest.request(dashboardPath, { expected: 401 });
await client.request(dashboardPath, { method: "PUT", body: mapSettings, csrf: false, expected: 400 });
await client.request(dashboardPath, { method: "PUT", body: mapSettings, expected: 204 });
assert.deepEqual(await client.request(dashboardPath), mapSettings);
assert.equal(await viewer.request(dashboardPath), null);
await viewer.request(dashboardPath, { method: "PUT", body: { desktop: [], mobile: [] }, expected: 204 });
assert.deepEqual(await viewer.request(dashboardPath), { desktop: [], mobile: [] });
await viewer.request(dashboardPath, { method: "DELETE", expected: 204 });
assert.deepEqual(await client.request(dashboardPath), mapSettings);
await client.request(dashboardPath, { method: "PUT", body: {
  ...mapSettings, desktop: [...mapSettings.desktop, { id: "health", x: 4, y: 5, w: 6, h: 6 }],
}, expected: 400 });
await viewer.request("/overview/connections?source=sign-ins", { expected: 403 });
await viewer.request("/overview/connections?source=opnsense", { expected: 403 });
assert.equal(typeof (await operator.request("/overview/connections?source=opnsense")).total, "number");
await viewer.request("/overview/connections/country-ips?source=opnsense&country=US", { expected: 403 });
await viewer.request("/overview/connections/country-ips?source=sign-ins&country=US", { expected: 403 });
await operator.request("/overview/connections/country-ips?source=sign-ins&country=US", { expected: 403 });
await operator.request("/overview/connections/country-ips?source=wazuh&country=INVALID", { expected: 400 });
const countryIpsOp = await operator.request("/overview/connections/country-ips?source=opnsense&country=US&hours=24");
assert.equal(countryIpsOp.country, "US");
assert(Array.isArray(countryIpsOp.items));
const countryIpsWazuh = await viewer.request("/overview/connections/country-ips?source=wazuh&country=TH&hours=24");
assert.equal(countryIpsWazuh.country, "TH");
assert(Array.isArray(countryIpsWazuh.items));
await viewer.request("/overview/firewall", { expected: 403 });
await viewer.request("/overview/connections/opnsense", { expected: 403 });
await viewer.request("/overview/haproxy", { expected: 403 });
await viewer.request("/firewall/events", { expected: 403 });
await viewer.request("/overview/charts/fw-volume", { expected: 403 });
await operator.request("/overview/charts/sign-in-failures-chart", { expected: 403 });
await operator.request("/firewall/events?sourceIp=invalid", { expected: 400 });
await operator.request("/firewall/events?port=99999", { expected: 400 });
await viewer.request("/investigation/ip?ip=192.0.2.3", { expected: 403 });
await viewer.request("/overview/source-widgets/firewall-ports", { expected: 403 });
await operator.request("/overview/source-widgets/sign-in-outcomes", { expected: 403 });
await operator.request("/investigation/ip?ip=invalid-ip", { expected: 400 });
for (const widget of ["wazuh-rules", "zabbix-sites", "incident-queue", "sign-in-outcomes"])
  assert(Array.isArray(await client.request("/overview/source-widgets/" + widget)));
await guest.request("/overview/firewall", { expected: 401 });
assert.equal(typeof (await operator.request("/overview/firewall")).enabled, "boolean");
const signIns = await client.request("/overview/connections?source=sign-ins&hours=24");
if (process.env.KOSMOS_EXPECT_UPGRADE === "1") assert(signIns.countries.some(x => x.country === "TH" && x.count >= 1));
assert(!JSON.stringify(signIns).includes("192.0.2.123"));
assert.equal(signIns.total, signIns.unknown + signIns.countries.reduce((sum, row) => sum + row.count, 0));

const site = "test-" + suffix;
await client.request("/sites", { method: "POST", body: { name: site, environment: "Test" }, expected: 204 });
const grantPath = "/vulnerability-site-grants";
const secondSite = site + "-other";
await client.request("/sites", { method: "POST", body: { name: secondSite, environment: "Test" }, expected: 204 });
const { items: accounts } = await client.request("/users");
const operatorId = accounts.find(account => account.userName === "operator-" + suffix).id;
const adminId = accounts.find(account => account.userName === user).id;
const grant = { userId: operatorId, site, granted: true };
await guest.request(grantPath + "/mine", { expected: 401 });
await viewer.request(grantPath + "/mine", { expected: 403 });
await operator.request(grantPath, { method: "PUT", body: grant, expected: 403 });
assert.deepEqual(await operator.request(grantPath + "/mine"), []);
assert.deepEqual(await client.request(grantPath + "/mine"), []);
await client.request(grantPath, { method: "PUT", body: { ...grant, site: "missing-" + suffix }, expected: 404 });
await client.request(grantPath, { method: "PUT", body: grant, expected: 204 });
await client.request(grantPath, { method: "PUT", body: grant, expected: 204 });
await client.request(grantPath, { method: "PUT", body: { userId: adminId, site: secondSite, granted: true }, expected: 204 });
assert.deepEqual(await operator.request(grantPath + "/mine"), [site]);
assert.deepEqual(await client.request(grantPath + "/mine"), [secondSite]);
await client.request(grantPath, { method: "PUT", body: { ...grant, granted: false }, expected: 204 });
assert.deepEqual(await operator.request(grantPath + "/mine"), []);
const grantAudit = await client.request("/audit?entity=VulnerabilitySiteGrant");
assert(grantAudit.items.filter(row => row.action === "Site access granted").length >= 2);
assert(grantAudit.items.filter(row => row.action === "Site access revoked").length >= 1);
console.log("PASS vulnerability site grants default-deny, operator isolation, revocation and audit");
const integrations = {};
for (const source of ["zabbix", "wazuh", "traefik", "application"]) {
  const instance = source + "-" + suffix;
  integrations[source] = { instance, ...await client.request("/integrations", { method: "POST",
    body: { name: instance, source, instance, site, demo: false, sourceBaseUrl: "https://monitor.example.invalid" } }) };
}

await viewer.request("/traffic-trace", { expected: 403 });
const trace = { eventId: "trace-" + suffix, occurredAt: new Date().toISOString(), requestId: "request-" + suffix,
  clientIp: "192.0.2.5", host: "example.org", router: "web@docker", service: "web@docker",
  backendAddress: "10.0.0.2:8080", status: 200, durationMs: 12.5 };
await guest.request("/ingest/traefik", { method: "POST", key: integrations.traefik.key, body: trace, expected: 202 });
const retry = await guest.request("/ingest/traefik", { method: "POST", key: integrations.traefik.key, body: trace });
assert.equal(retry.duplicate, true);
const traceResult = await operator.request("/traffic-trace?q=" + trace.requestId);
assert.equal(traceResult.traces.length, 1);
assert.equal(traceResult.traces[0].backendAddress, "10.0.0.2:8080");
await guest.request("/ingest/traefik", { method: "POST", key: integrations.zabbix.key, body: trace, expected: 401 });
await guest.request("/ingest/traefik", { method: "POST", key: integrations.traefik.key,
  body: { ...trace, eventId: "bad-" + suffix, backendAddress: "user:password@example.org" }, expected: 400 });

const templates = {};
for (const file of ["zabbix-problem", "zabbix-recovery", "wazuh-alert", "heartbeat", "metrics"])
  templates[file] = JSON.parse(await readFile(new URL("../examples/" + file + ".json", import.meta.url), "utf8"));
const clock = Date.now();
async function send(route, source, template, id, seconds, overrides = {}, expected = 202) {
  const integration = integrations[source];
  const body = { ...templates[template], ...overrides, sourceInstance: integration.instance,
    externalEventId: id + "-" + suffix, occurredAt: new Date(clock + seconds * 1000).toISOString() };
  return guest.request("/ingest/" + route, { method: "POST", key: integration.key, body, expected });
}

const initial = await send("zabbix", "zabbix", "zabbix-problem", "initial", -180, { sourceUrl: "https://monitor.example.invalid/problem/1" });
const duplicate = await send("zabbix", "zabbix", "zabbix-problem", "initial", -180, {}, 200);
assert.equal(duplicate.duplicate, true);
assert.equal(duplicate.deliveryId, initial.deliveryId);
await send("zabbix", "zabbix", "zabbix-problem", "repeat", -150);
await send("zabbix", "zabbix", "zabbix-recovery", "recover", -100);
await send("zabbix", "zabbix", "zabbix-problem", "late", -160);
await send("wazuh", "wazuh", "wazuh-alert", "sec", -80, { rawPayload: { password: "test-sensitive-value", nested: { token: "other" } } });
await send("wazuh", "wazuh", "wazuh-alert", "sec2", -70);
await send("heartbeat", "zabbix", "heartbeat", "heart", -60);
await send("metrics", "zabbix", "metrics", "metrics", -50);
await send("heartbeat", "zabbix", "heartbeat", "older-status", -130, { status: "Problem" });
await send("heartbeat", "zabbix", "heartbeat", "stale", -3600, { asset: { id: "stale", name: "Stale asset" } });
await send("zabbix", "zabbix", "zabbix-recovery", "first-recovery", -45, { correlationKey: "recovery-first" });
await send("zabbix", "zabbix", "zabbix-problem", "after-recovery", -110, { correlationKey: "recovery-first", title: "Recovery delivered first" });

if (process.env.KOSMOS_COMPOSE_PROJECT)
  execFileSync("docker", ["compose", "-p", process.env.KOSMOS_COMPOSE_PROJECT, "restart", "api"], { stdio: "inherit" });
await eventually(async () => {
  try { return (await fetch(origin + "/health/ready")).ok; } catch { return false; }
});
assert.deepEqual(await client.request(dashboardPath), mapSettings);
await client.request(dashboardPath, { method: "DELETE", expected: 204 });
assert.equal(await client.request(dashboardPath), null);

const alerts = await eventually(async () => {
  const page = await viewer.request("/alerts?site=" + site);
  return page.total === 3 && page.items.some(x => x.occurrences === 3 && x.sourceStatus === "Recovered") &&
    page.items.some(x => x.occurrences === 2 && x.source === "wazuh") &&
    page.items.some(x => x.title === "Recovery delivered first") ? page.items : null;
});
const wazuhOrigins = await viewer.request("/overview/connections?source=wazuh&hours=24");
assert(wazuhOrigins.total >= 1);
assert.equal(wazuhOrigins.total, wazuhOrigins.unknown + wazuhOrigins.countries.reduce((sum, row) => sum + row.count, 0));
assert(!JSON.stringify(wazuhOrigins).includes("192.0.2.24"));
console.log("PASS dashboard isolation, layout validation and restart persistence, map aggregation and audit authorization");

const zabbix = alerts.find(x => x.occurrences === 3), wazuh = alerts.find(x => x.source === "wazuh");
await operator.request("/traffic-bindings", { expected: 403 });
const binding = await client.request("/traffic-bindings", { method: "POST", body: {
  integrationId: integrations.traefik.id, assetId: zabbix.assetId, backendAddress: trace.backendAddress } });
await client.request("/traffic-bindings", { method: "POST", body: {
  integrationId: integrations.traefik.id, assetId: zabbix.assetId, backendAddress: trace.backendAddress }, expected: 409 });
const applicationEvent = { eventId: "app-" + suffix, requestId: trace.requestId, assetId: zabbix.assetId,
  occurredAt: trace.occurredAt, status: 200 };
await guest.request("/ingest/application-trace", { method: "POST", key: integrations.application.key, body: applicationEvent, expected: 202 });
assert.equal((await guest.request("/ingest/application-trace", { method: "POST", key: integrations.application.key, body: applicationEvent })).duplicate, true);
await guest.request("/ingest/application-trace", { method: "POST", key: integrations.traefik.key, body: applicationEvent, expected: 401 });
const matchedTrace = await operator.request("/traffic-trace?q=" + trace.requestId);
assert(matchedTrace.bindings.some(item => item.id === binding.id));
assert(matchedTrace.applications.some(item => item.assetId === zabbix.assetId && item.requestId === trace.requestId));
await client.request("/traffic-bindings/" + binding.id, { method: "DELETE", expected: 204 });
await viewer.request("/traffic-countries", { expected: 403 });
await viewer.request("/traffic-countries/export?country=TH", { expected: 403 });
await operator.request("/traffic-countries?country=invalid", { expected: 400 });
await operator.request("/traffic-countries/export?country=unknown", { expected: 400 });
await operator.request("/traffic-countries?page=0", { expected: 400 });
const threatPath = "/threat-intelligence";
const fixtureIndicator = { label: "Watchlist fixture", source: "Verification", addresses: wazuh.sourceIp };
await client.request(threatPath + "/indicators", {
  method: "POST", body: { ...fixtureIndicator, addresses: wazuh.sourceIp + ",192.0.2.0/24" }, expected: 400,
});
assert(!(await operator.request(threatPath)).indicators.some(x => x.ip === wazuh.sourceIp));
assert.deepEqual(await client.request(threatPath + "/indicators", { method: "POST", body: fixtureIndicator }), { added: 1, duplicates: 0 });
assert.deepEqual(await client.request(threatPath + "/indicators", { method: "POST", body: fixtureIndicator }), { added: 0, duplicates: 1 });
const indicator = (await operator.request(threatPath)).indicators.find(x => x.ip === wazuh.sourceIp);
assert(indicator?.lastSeen && indicator.wazuh === 1);
await client.request(threatPath + "/indicators/" + indicator.id, { method: "DELETE", expected: 204 });
assert(!(await operator.request(threatPath)).indicators.some(x => x.id === indicator.id));
console.log("PASS audited IP watchlist persistence, validation, duplicate handling and Wazuh correlation");
const wazuhTimeline = await operator.request("/investigation/ip?" + new URLSearchParams({ ip: wazuh.sourceIp, site }));
const wazuhMatch = wazuhTimeline.items.find(item => item.source === "Wazuh");
assert(wazuhMatch?.at);
assert.deepEqual(wazuhMatch.reference, { id: wazuhMatch.id, source: "Wazuh" });
assert.equal(wazuhMatch.occurredAt, null);
assert.equal(wazuhMatch.receivedAt, null);
assert(wazuhTimeline.items.some(x => x.source === "Wazuh" && x.id === wazuh.id));
assert(!(await operator.request("/investigation/ip?" + new URLSearchParams({ ip: wazuh.sourceIp, site: "other-site" })))
  .items.some(x => x.source === "Wazuh"));
assert.equal(alerts.find(x => x.title === "Recovery delivered first")?.sourceStatus, "Recovered");
assert.equal(wazuh.sourceStatus, "Active");
const observedRules = await viewer.request("/overview/source-widgets/wazuh-rules?hours=24");
const observedRule = observedRules.find(row => row.key === wazuh.ruleId);
assert(observedRule?.value >= 1 && Date.parse(observedRule.lastSeen) >= Date.parse(wazuh.lastSeen));
// #110 Wazuh 4.12 Vulnerability Inventory runtime intake, ordering, replay, and site-grant isolation
const wazuhIdentity = (await client.request("/assets/" + wazuh.assetId)).identities.find(i => i.source === "wazuh");
const vulnCluster = "cluster-" + suffix;
await operator.request("/vulnerabilities/streams", { method: "POST", expected: 403, body: { integrationId: integrations.wazuh.id, clusterName: vulnCluster } });
const vulnStream = await client.request("/vulnerabilities/streams", { method: "POST", expected: 201,
  body: { integrationId: integrations.wazuh.id, clusterName: vulnCluster } });
assert.equal(vulnStream.generation, 1);
assert(vulnStream.key);
async function vulnPost(path, body, expected = 200, key = vulnStream.key) {
  const res = await fetch(origin + "/api/v1/ingest/vulnerabilities" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Vulnerability-Key": key },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, expected, `Expected ${expected} on ${path}, got ${res.status}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}
const snapId1 = randomUUID();
const sampleHit = {
  _id: "doc-1-" + suffix,
  _source: {
    agent: { id: wazuhIdentity.externalId },
    wazuh: { cluster: { name: vulnCluster } },
    package: { name: "openssl", version: "3.0.13", architecture: "amd64", type: "deb" },
    vulnerability: { enumeration: "CVE", id: "CVE-2099-900001", severity: "High", score: { base: 7.5 }, under_evaluation: false, detected_at: "2026-12-27T10:00:00Z" },
  },
};
// Unknown agent and foreign cluster return non-disclosing 404
await vulnPost("/pages", { snapshotId: snapId1, agentId: "unknown-agent", pageNumber: 1, hits: [sampleHit] }, 404);
await vulnPost("/pages", { snapshotId: snapId1, agentId: wazuhIdentity.externalId, pageNumber: 1,
  hits: [{ ...sampleHit, _source: { ...sampleHit._source, wazuh: { cluster: { name: "foreign-cluster" } } } }] }, 404);
await vulnPost("/pages", { snapshotId: snapId1, agentId: wazuhIdentity.externalId, pageNumber: 1, hits: [sampleHit] }, 202);
const obs1 = new Date().toISOString();
const fin1 = await vulnPost("/finalize", { snapshotId: snapId1, agentId: wazuhIdentity.externalId, generation: 1, sequence: 1, observedAt: obs1, complete: true, coverageConfirmed: true, expectedPages: 1 }, 200);
assert.equal(fin1.outcome, "Replace");
assert.equal(fin1.findingCount, 1);
// Idempotent replay on same snapshot returns Replay (200) even after staged pages were cleaned up
const replay1 = await vulnPost("/finalize", { snapshotId: snapId1, agentId: wazuhIdentity.externalId, generation: 1, sequence: 1, observedAt: obs1, complete: true, coverageConfirmed: true, expectedPages: 1 }, 200);
assert.equal(replay1.outcome, "Replay");
// Out-of-order lower sequence returns Conflict (409)
await vulnPost("/finalize", { snapshotId: randomUUID(), agentId: wazuhIdentity.externalId, generation: 1, sequence: 1, observedAt: obs1, complete: true, coverageConfirmed: true, expectedPages: 0 }, 409);
// Partial/failed attempt preserves existing finding count (202 RecordHealth)
const partialRes = await vulnPost("/finalize", { snapshotId: randomUUID(), agentId: wazuhIdentity.externalId, generation: 1, sequence: 2, observedAt: new Date(Date.now() + 1000).toISOString(), complete: false, coverageConfirmed: false, expectedPages: 0 }, 202);
assert.equal(partialRes.outcome, "RecordHealth");
assert.equal(partialRes.preservedFindings, 1);
// Default-deny: ungranted operator sees hasAccess=false and 404 for foreign site
await viewer.request("/vulnerabilities/summary", { expected: 403 });
const ungrantedSummary = await operator.request("/vulnerabilities/summary");
assert.equal(ungrantedSummary.hasAccess, false);
await operator.request("/vulnerabilities/findings?site=" + encodeURIComponent(site), { expected: 404 });
// Grant site to operator and verify findings & coverage
await client.request(grantPath, { method: "PUT", body: { userId: operatorId, site, granted: true }, expected: 204 });
const grantedSummary = await operator.request("/vulnerabilities/summary?site=" + encodeURIComponent(site));
assert.equal(grantedSummary.hasAccess, true);
assert.equal(grantedSummary.totals.high, 1);
const grantedFindings = await operator.request("/vulnerabilities/findings?site=" + encodeURIComponent(site) + "&q=openssl");
assert.equal(grantedFindings.total, 1);
assert.equal(grantedFindings.items[0].vulnerabilityId, "CVE-2099-900001");
// Revoke stream blocks further intake (401)
await client.request(`/vulnerabilities/streams/${vulnStream.id}/revoke`, { method: "POST", expected: 204 });
await vulnPost("/pages", { snapshotId: randomUUID(), agentId: wazuhIdentity.externalId, pageNumber: 1, hits: [] }, 401);
console.log("PASS Wazuh 4.12 vulnerability inventory enrollment, staging, replay/conflict, and site-grant isolation");
const detail = await viewer.request("/alerts/" + wazuh.id);
assert(detail.deliveries.some(d => d.rawPayload?.password === "[REDACTED]"));
assert(!JSON.stringify(detail).includes("test-sensitive-value"));
const summary = await viewer.request("/overview?hours=24");
for (const chart of ["wazuh-severity-chart", "wazuh-mitre", "wazuh-trend-chart", "zabbix-trend-chart",
  "zabbix-severity-chart", "assets-resource-chart", "incident-lifecycle", "sign-in-failures-chart"]) {
  const response = await client.request("/overview/charts/" + chart + "?hours=24");
  assert.equal(response.step, 60);
  assert(response.rows.every(row => typeof row.label === "string" && Number.isFinite(row.value)));
}
const usageSeries = await viewer.request("/overview/charts/assets-resource-chart");
assert(usageSeries.rows.some(row => row.label === "CPU" && row.bucket && row.value > 0));
const graphsViewer = await viewer.request("/overview/graphs/summary?hours=24");
assert.equal(graphsViewer.operate, false);
assert.equal(graphsViewer.areaTraffic.length, 0);
assert(Array.isArray(graphsViewer.timeline) && Array.isArray(graphsViewer.siteBars) && Array.isArray(graphsViewer.postureRadar));
assert.equal(graphsViewer.postureRadar.length, 6);
assert(Array.isArray(graphsViewer.neuralTopology?.layers) && graphsViewer.neuralTopology.layers.length === 4);
const graphsOperator = await operator.request("/overview/graphs/summary?hours=24");
assert.equal(graphsOperator.operate, true);
assert(Array.isArray(graphsOperator.areaTraffic));
assert(graphsOperator.usageTimeline.length > 0);
const graphLayout = {
  desktop: [
    { id: "graph-neural-topology", x: 0, y: 0, w: 24, h: 14 },
    { id: "graph-pie-severity", x: 0, y: 14, w: 12, h: 12 },
  ],
  mobile: [
    { id: "graph-neural-topology", x: 0, y: 0, w: 12, h: 14 },
    { id: "graph-pie-severity", x: 0, y: 14, w: 12, h: 12 },
  ],
};
await operator.request(dashboardPath, { method: "PUT", body: graphLayout, expected: 204 });
await operator.request(dashboardPath, { method: "DELETE", expected: 204 });
for (const status of ["Healthy", "Unknown", "Stale"]) assert(summary.states.some(x => x.status === status), status + " should be present");
const assets = await viewer.request("/assets?site=" + site);
assert(assets.items.some(x => x.status === "Healthy" && x.metrics?.cpu === 38.6));
console.log("PASS durable delivery across restart, dedup, Zabbix recovery, out-of-order events, Wazuh grouping, redaction and freshness");

await viewer.request("/alerts/edit", { method: "POST", body: { ids: [zabbix.id], status: "Acknowledged" }, expected: 403 });
await operator.request("/alerts/edit", { method: "POST", body: { ids: [zabbix.id], status: "Acknowledged", owner: "operator-" + suffix,
  comment: "Investigation recorded" }, expected: 204 });
assert((await viewer.request("/alerts/" + zabbix.id)).activity.some(x => x.action === "Owner changed"));
const correlation = { zabbixId: zabbix.id, wazuhId: wazuh.id };
await operator.request("/operations/correlations", { method: "POST", body: correlation, expected: 409 });
const sourceIdentity = (await client.request("/assets/" + wazuh.assetId)).identities[0];
const serviceInput = { name: "Verification service " + suffix, site, target: 99.9, assetIds: [wazuh.assetId] };
await viewer.request("/operations/services", { method: "POST", body: serviceInput, expected: 403 });
const service = await client.request("/operations/services", { method: "POST", body: serviceInput });
await client.request("/identities/" + sourceIdentity.id + "/link", { method: "POST", body: { targetAssetId: zabbix.assetId }, expected: 204 });
assert((await viewer.request("/operations/correlations")).some(x => x.id === zabbix.id && x.wazuhId === wazuh.id));
await viewer.request("/operations/correlations", { method: "POST", body: correlation, expected: 403 });
const duty = { fromUtc: 0, untilUtc: 0, primary: "operator-" + suffix, escalation: user, escalateAfter: 1 };
await operator.request("/operations/duty", { method: "PUT", body: duty, expected: 403 });
await client.request("/operations/duty", { method: "PUT", body: duty, expected: 204 });
assert.equal((await operator.request("/operations/duty")).length, 24);
const incident = await operator.request("/operations/correlations", { method: "POST", body: correlation, expected: 201 });
const major = (await operator.request("/incidents?minPriority=3")).items;
assert(major.some(x => x.id === incident.id) && major.every(x => x.priority >= 3));
await operator.request("/incidents?minPriority=5", { expected: 400 });
await operator.request("/operations/correlations", { method: "POST", body: correlation, expected: 409 });
assert((await viewer.request("/operations/correlations")).every(x => x.wazuhId !== wazuh.id));
await eventually(async () => (await operator.request("/operations/notices")).some(x => x.incidentId === incident.id), 40_000);
const mine = (await operator.request("/incidents?mine=true")).items;
assert(mine.some(x => x.id === incident.id) && mine.every(x => x.owner === "operator-" + suffix));
assert(!(await client.request("/incidents?mine=true")).items.some(x => x.id === incident.id));
if (process.env.KOSMOS_COMPOSE_PROJECT) {
  const expire = `UPDATE "Incidents" SET "DutyDueAt" = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE "Id" = '${incident.id}';`;
  execFileSync("docker", ["compose", "-p", process.env.KOSMOS_COMPOSE_PROJECT,
    "exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", expire], { stdio: "inherit" });
  await eventually(async () => (await client.request("/operations/notices"))
    .some(x => x.incidentId === incident.id && x.kind === "Incident acknowledgement overdue" && x.recipient === user), 40_000);
}
await viewer.request("/operations/health", { expected: 403 });
const restoreDrillsPath = "/operations/restore-drills";
await guest.request(restoreDrillsPath, { expected: 401 });
await viewer.request(restoreDrillsPath, { expected: 403 });
assert.deepEqual(await operator.request(restoreDrillsPath), []);
await operator.request(restoreDrillsPath, { method: "POST", body: { reference: "Denied" }, expected: 403 });
const drillNotes = Array.from({ length: 51 }, (_, index) => `CI restore evidence ${index + 1}`);
for (const reference of drillNotes)
  await client.request(restoreDrillsPath, { method: "POST", body: { reference }, expected: 204 });
const restoreHistory = await operator.request(restoreDrillsPath);
assert.deepEqual(await client.request(restoreDrillsPath), restoreHistory);
assert.deepEqual(restoreHistory.map(drill => drill.notes), drillNotes.slice(1).reverse());
assert.equal(new Set(restoreHistory.map(drill => drill.id)).size, 50);
assert(restoreHistory.every(drill => drill.actor === user && drill.outcome === "Restore verified"));
assert(restoreHistory.every((drill, index) => index === 0 ||
  drill.verifiedAt < restoreHistory[index - 1].verifiedAt ||
  (drill.verifiedAt === restoreHistory[index - 1].verifiedAt && drill.id < restoreHistory[index - 1].id)));
assert.equal((await operator.request("/operations/health")).lastRestore, restoreHistory[0].verifiedAt);
console.log("PASS restore-drill history authorization, empty state, ordering and 50-record cap");
const workflow = "/incidents/" + incident.id + "/workflow";
await viewer.request(workflow, { method: "POST", body: { acknowledge: true }, expected: 403 });
await operator.request(workflow, { method: "POST", body: { acknowledge: true, checklist: ["Triage evidence"] }, expected: 204 });
const status = await eventually(async () => {
  const listed = (await viewer.request("/operations/services")).find(x => x.service.id === service.id);
  return listed?.service.status === "Healthy" ? listed : null;
}, 80_000);
assert(status.dependencies.some(x => x.id === zabbix.assetId));
console.log("PASS correlation validation and deduplication, on-call routing, escalation, restore evidence and service sampling");
if (process.env.KOSMOS_MOCK_AUTO_TRIAGE === "1") {
  await eventually(async () => (await viewer.request("/incidents/" + incident.id)).analysis?.state === "Completed", 40_000);
  assert((await viewer.request("/incidents/" + incident.id)).activity.some(x => x.action === "Automatic AI triage queued"));
}
await operator.request("/incidents/" + incident.id, { method: "POST", body: { status: "Resolved", resolution: "Verified outcome",
  comment: "Evidence reviewed" }, expected: 204 });
const incidentDetail = await viewer.request("/incidents/" + incident.id);
assert.equal(incidentDetail.alerts.length, 2);
assert(incidentDetail.incident.acknowledgedAt && incidentDetail.incident.checklist.includes("Triage evidence"));
assert(incidentDetail.services.some(x => x.id === service.id));
assert(incidentDetail.incident.closedAt && incidentDetail.activity.some(x => x.action === "Resolution updated"));
const auditResolution = incidentDetail.activity.find(x => x.action === "Resolution updated");
const activityFilters = new URLSearchParams({
  entity: "Incident", actor: auditResolution.actor, action: auditResolution.action,
  after: new Date(Date.parse(auditResolution.at) - 1000).toISOString(),
  before: new Date(Date.parse(auditResolution.at) + 1000).toISOString(),
});
const activityPath = "/audit?" + activityFilters;
await viewer.request(activityPath, { expected: 403 });
await operator.request(activityPath, { expected: 403 });
const filteredActivity = await client.request(activityPath);
assert(filteredActivity.items.some(row => row.entityId === incident.id));
assert(filteredActivity.items.every(row => row.actor === auditResolution.actor && row.action === auditResolution.action));
await client.request("/audit?after=" + encodeURIComponent(activityFilters.get("after")), { expected: 400 });
const completed = incidentDetail.incident;
const until = new Date().toISOString();
const metricQuery = (from, title = completed.title) =>
  "/incidents/metrics?" + new URLSearchParams({ from, until, q: title });
const from = new Date(Date.parse(completed.openedAt) - 1000).toISOString();
const metricsPath = metricQuery(from);
await guest.request(metricsPath, { expected: 401 });
const { summary: incidentMetrics } = await operator.request(metricsPath);
assert.equal(incidentMetrics.total, 1);
assert.equal(incidentMetrics.acknowledgedSampleCount, 1);
assert.equal(incidentMetrics.resolvedSampleCount, 1);
assert(incidentMetrics.meanAcknowledgeSeconds >= 0 && incidentMetrics.meanResolveSeconds >= 0);
assert.deepEqual((await viewer.request(metricsPath)).summary, incidentMetrics);
assert.equal((await viewer.request(metricsPath.replace("/incidents/metrics?", "/incidents?"))).total, incidentMetrics.total);
assert.equal((await operator.request(metricQuery(new Date(Date.parse(completed.openedAt) + 1).toISOString()))).summary.total, 0);
assert.deepEqual((await operator.request(metricQuery(from, "absent-" + suffix))).summary, {
  total: 0, acknowledgedSampleCount: 0, resolvedSampleCount: 0, meanAcknowledgeSeconds: null, meanResolveSeconds: null,
});
await operator.request(metricQuery(new Date(Date.parse(until) - 91 * 86_400_000).toISOString()), { expected: 400 });
const openTitle = "Metrics open sample " + suffix;
const pendingSample = await operator.request("/incidents", { method: "POST", expected: 201,
  body: { title: openTitle, priority: 1, alertIds: [incidentDetail.alerts[0].id] } });
const pendingMetrics = await operator.request("/incidents/metrics?" + new URLSearchParams({
  from, until: new Date().toISOString(), q: pendingSample.title,
}));
assert.deepEqual(pendingMetrics.summary, { total: 1, acknowledgedSampleCount: 0, resolvedSampleCount: 0,
  meanAcknowledgeSeconds: null, meanResolveSeconds: null });
// #192 Incident follow-ups & explicit review-ready lifecycle
await viewer.request(`/incidents/${completed.id}/follow-ups`, { method: "POST", expected: 403, body: { title: "Viewer denied" } });
await viewer.request(`/incidents/${completed.id}/review-state`, { method: "POST", expected: 403, body: { state: "ReadyForReview" } });
await operator.request(`/incidents/${pendingSample.id}/review-state`, { method: "POST", expected: 400, body: { state: "ReadyForReview" } });
await operator.request(`/incidents/${completed.id}/review-state`, { method: "POST", expected: 400, body: { state: "Reviewed" } });
const readyRes = await operator.request(`/incidents/${completed.id}/review-state`, { method: "POST", expected: 200, body: { state: "ReadyForReview" } });
assert.equal(readyRes.reviewState, "ReadyForReview");
const reviewedRes = await operator.request(`/incidents/${completed.id}/review-state`, { method: "POST", expected: 200, body: { state: "Reviewed", comment: "PIR signed off" } });
assert.equal(reviewedRes.reviewState, "Reviewed");
await operator.request(`/incidents/${completed.id}/follow-ups`, { method: "POST", expected: 400,
  body: { title: "Invalid owner", ownerUsername: "nonexistent-user-" + suffix } });
const followUp = await operator.request(`/incidents/${completed.id}/follow-ups`, { method: "POST", expected: 201,
  body: { title: "Tighten firewall rule", ownerUsername: "operator-" + suffix, dueAt: new Date(Date.now() + 86_400_000).toISOString() } });
assert.equal(followUp.status, "Open");
const updatedFu = await operator.request(`/incidents/${completed.id}/follow-ups/${followUp.id}`, { method: "PATCH", expected: 200,
  body: { status: "Completed", clearOwner: false, clearDueAt: false } });
assert.equal(updatedFu.status, "Completed");
assert(updatedFu.completedAt);
const fuList = await viewer.request(`/incidents/${completed.id}/follow-ups`);
assert.equal(fuList.reviewState, "Reviewed");
assert(fuList.items.some(x => x.id === followUp.id && x.status === "Completed"));
await operator.request(`/incidents/${completed.id}/follow-ups/${followUp.id}`, { method: "DELETE", expected: 204 });
const fuAudit = await client.request(`/audit?entity=Incident&action=${encodeURIComponent("Review state changed")}`);
assert(fuAudit.items.some(row => row.entityId === completed.id));
const servicePath = "/operations/services/" + service.id;
const bindingsPath = servicePath + "/bindings";
await guest.request(bindingsPath, { expected: 401 });
await viewer.request(bindingsPath, { expected: 403 });
await operator.request("/operations/services/" + randomUUID() + "/bindings", { expected: 404 });
assert.deepEqual(await operator.request(bindingsPath), { serviceId: service.id, bindings: [] });
const bindings = [
  { firewall: "edge-a", backend: "api" },
  { firewall: "edge-a", backend: "web" },
  { firewall: "edge-z", backend: "api" },
];
await client.request(bindingsPath, { method: "PUT", body: { backends: bindings.toReversed() }, expected: 204 });
assert.deepEqual(await operator.request(bindingsPath), { serviceId: service.id, bindings });
assert.deepEqual(await client.request(bindingsPath), { serviceId: service.id, bindings });
console.log("PASS bindings-only service read authorization, not found, empty response and ordering");
await viewer.request(servicePath + "/impact", { expected: 403 });
await viewer.request(servicePath + "/uptime", { expected: 403 });
await operator.request(servicePath + "/uptime", { method: "POST", body: {}, expected: 403 });
await operator.request(servicePath + "/bindings", { method: "PUT", body: { owner: user, backends: [] }, expected: 403 });
const impact = await operator.request(servicePath + "/impact");
assert.equal(impact.site, site);
assert(impact.assets.some(x => x.id === zabbix.assetId));
assert(impact.events.some(x => x.alertId === wazuh.id));
assert(impact.health.some(x => x.healthy > 0));
const evidenceInput = { from: impact.start, until: impact.end, events: [impact.events.find(x => x.alertId === wazuh.id).id],
  incidentId: incident.id };
await operator.request(servicePath + "/evidence", { method: "POST", body: evidenceInput });
await operator.request(servicePath + "/evidence", { method: "POST", body: evidenceInput });
assert.equal((await operator.request("/incidents/" + incident.id + "/evidence")).filter(x => x.serviceId === service.id).length, 1);

const ai = await client.request("/ai");
const analysisPath = "/incidents/" + incident.id + "/analysis";
if (process.env.KOSMOS_MOCK_AI === "1") {
  if (process.env.KOSMOS_MOCK_AUTO_TRIAGE !== "1") await operator.request(analysisPath, { method: "POST", expected: 202 });
  const result = await eventually(async () => {
    const { analysis } = await viewer.request("/incidents/" + incident.id);
    return analysis?.state === "Completed" ? analysis : null;
  });
  assert(JSON.parse(result.result).alertIds.length);
  await viewer.request("/incidents/" + incident.id + "/analysis-review",
    { method: "POST", body: { analysisId: result.id, decision: "Approved" }, expected: 403 });
  await operator.request("/incidents/" + incident.id + "/analysis-review",
    { method: "POST", body: { analysisId: result.id, decision: "Approved" }, expected: 204 });
  assert.equal((await viewer.request("/incidents/" + incident.id)).incident.analysisDecision, "Approved");
  await operator.request("/incidents/" + incident.id + "/analysis-review",
    { method: "POST", body: { analysisId: result.id, decision: "Edited", correction: "Analyst verified the source timeline." }, expected: 204 });
  const reviewed = await viewer.request("/incidents/" + incident.id);
  assert.equal(reviewed.incident.analysisDecision, "Edited");
  assert(reviewed.activity.some(item => item.detail?.includes("Analyst verified the source timeline.")));
  const cached = await operator.request(analysisPath, { method: "POST" });
  assert.equal(cached.state, "Completed");
  await client.request("/settings", { method: "POST", body: { key: "AiDailyBudget", value: 0 }, expected: 204 });
  await operator.request("/alerts/edit", { method: "POST", body: { ids: [wazuh.id], comment: "Worker remained operational" }, expected: 204 });
  const other = await operator.request("/incidents", { method: "POST", body: { title: "Budget verification",
    priority: 1, alertIds: [wazuh.id] }, expected: 201 });
  await operator.request("/incidents/" + other.id + "/analysis", { method: "POST", expected: 202 });
  await eventually(async () => (await viewer.request("/incidents/" + other.id)).analysis?.state === "Failed");
  console.log("PASS mocked provider retry, validated analysis, caching, budget enforcement and independent operations");

  const settingsPath = "/openrouter";
  const credentialPath = settingsPath + "/credential";
  const fixtureKey = "sk-or-v1-test-only-kosmos-gui-token";
  await viewer.request(settingsPath, { expected: 403 });
  await operator.request(settingsPath + "/models", { expected: 403 });
  const catalog = await client.request(settingsPath + "/models");
  assert.deepEqual(catalog.map(x => [x.id, x.free]), [["fixture/free:free", true], ["fixture/paid", false]]);
  const mainPolicy = { enabled: true, primary: "fixture/free:free", fallback: null, allowPaid: false,
    requireZdr: true, autoTriage: false, maxPerRequest: 0, dailyBudget: 0, monthlyBudget: 0 };
  await operator.request(settingsPath, { method: "PUT", body: mainPolicy, expected: 403 });
  await client.request(settingsPath, { method: "PUT", body: mainPolicy, csrf: false, expected: 400 });
  await operator.request(credentialPath, { method: "PUT", body: { mode: "Store", apiKey: fixtureKey }, expected: 403 });
  await client.request(credentialPath, { method: "PUT", body: { mode: "Store", apiKey: "sk-or-v1-fixture-management-key" }, expected: 400 });
  await client.request(credentialPath, { method: "PUT", body: { mode: "Store", apiKey: fixtureKey }, csrf: false, expected: 400 });
  await client.request(credentialPath, { method: "PUT", body: { mode: "Store", apiKey: fixtureKey }, expected: 204 });
  assert.equal((await client.request(settingsPath)).keySource, "Stored");
  for (const path of ["/ai", settingsPath, "/settings", "/audit?entity=OpenRouter"])
    assert(!JSON.stringify(await client.request(path)).includes(fixtureKey), path + " exposed a credential");
  if (process.env.KOSMOS_COMPOSE_PROJECT) {
    const audit = `SELECT COUNT(*) = 1 FROM "OpenRouterPolicies"
      WHERE "ProtectedKey" IS NOT NULL AND "ProtectedKey" NOT LIKE '%test-only-kosmos-gui-token%';`;
    const encrypted = execFileSync("docker", ["compose", "-p", process.env.KOSMOS_COMPOSE_PROJECT, "exec", "-T",
      "db", "psql", "-U", "kosmos", "-d", "kosmos", "-XAt", "-v", "ON_ERROR_STOP=1", "-c", audit], { encoding: "utf8" });
    assert.equal(encrypted.trim(), "t");
    execFileSync("docker", ["compose", "-p", process.env.KOSMOS_COMPOSE_PROJECT, "restart", "api"], { stdio: "inherit" });
    await eventually(async () => {
      try { return (await fetch(origin + "/health/ready")).ok; } catch { return false; }
    });
    assert.equal((await client.request(settingsPath)).keySource, "Stored");
  }
  await client.request(settingsPath, { method: "PUT", body: { ...mainPolicy, fallback: "fixture/paid" }, expected: 400 });
  await client.request(settingsPath, { method: "PUT", body: { ...mainPolicy, primary: "fixture/unknown" }, expected: 400 });
  await client.request(settingsPath, { method: "PUT", body: mainPolicy, expected: 204 });
  assert.equal((await viewer.request("/ai")).available, true);
  const guiPath = "/incidents/" + other.id + "/analysis";
  const runAndWait = async () => {
    const queued = await operator.request(guiPath, { method: "POST", expected: 202 });
    return eventually(async () => {
      const { analysis } = await viewer.request("/incidents/" + other.id);
      return analysis?.id === queued.id && analysis?.state === "Completed" ? analysis : null;
    });
  };
  await runAndWait();
  const paidPolicy = { ...mainPolicy, primary: "fixture/paid", fallback: "fixture/free:free", allowPaid: true,
    maxPerRequest: 0.03, dailyBudget: 1, monthlyBudget: 1 };
  await client.request(settingsPath, { method: "PUT", body: { ...paidPolicy, dailyBudget: 0.01 }, expected: 400 });
  await client.request(settingsPath, { method: "PUT", body: paidPolicy, expected: 204 });
  await runAndWait();
  await client.request(credentialPath, { method: "PUT", body: { mode: "Clear" }, expected: 204 });
  assert.equal((await client.request(settingsPath)).keySource, "None");
  await operator.request(guiPath, { method: "POST", expected: 409 });
  console.log("PASS catalog pricing and filtering, Admin and CSRF protections, encrypted write-only credentials and free/paid routing");
} else {
  assert.equal(ai.state, "Disabled");
  await operator.request(analysisPath, { method: "POST", expected: 409 });
  console.log("PASS incidents, comments, assignments and core operations with AI disabled");
}

const readExample = async name => JSON.parse(await readFile(new URL("../examples/" + name + ".json", import.meta.url), "utf8"));
const zabbixWorkflow = await readExample("n8n-zabbix-7.0");
const wazuhWorkflow = await readExample("n8n-wazuh-4.12");
function normalize(workflow, body) {
  const { jsCode } = workflow.nodes.find(node => node.type === "n8n-nodes-base.code").parameters;
  const $input = { first: () => ({ json: { body } }) };
  return runInNewContext(`(() => { ${jsCode} })()`, { $input }, { timeout: 1000 })[0].json;
}
const problemInput = await readExample("zabbix-7.0-problem-input");
const recoveryInput = await readExample("zabbix-7.0-recovery-input");
const wazuhInput = await readExample("wazuh-4.12-alert-input");
assert.throws(() => normalize(zabbixWorkflow, { ...problemInput, eventType: "update" }), /Unsupported Zabbix event/);
assert.throws(() => normalize(wazuhWorkflow, { ...wazuhInput, rule: undefined }), /Unsupported Wazuh alert/);
const exampleProblem = normalize(zabbixWorkflow, problemInput);
const exampleRecovery = normalize(zabbixWorkflow, recoveryInput);
const exampleWazuh = normalize(wazuhWorkflow, wazuhInput);
assert.equal(exampleProblem.externalEventId, problemInput.problemId);
assert.equal(exampleRecovery.externalEventId, recoveryInput.recoveryId);
assert.equal(exampleRecovery.correlationKey, exampleProblem.correlationKey);
assert.equal(exampleWazuh.externalEventId, wazuhInput.id);
assert.equal(exampleWazuh.occurredAt, "2026-12-20T10:03:01.250Z");

function postExample(source, envelope, seconds, expected) {
  const { instance, key } = integrations[source];
  return guest.request("/ingest/" + source, { method: "POST", key, expected,
    body: { ...envelope, sourceInstance: instance, occurredAt: new Date(clock + seconds * 1000).toISOString() } });
}
const importedProblem = await postExample("zabbix", exampleProblem, -60, 202);
await postExample("zabbix", exampleRecovery, -55, 202);
const replayedProblem = await postExample("zabbix", exampleProblem, -60, 200);
assert.equal(replayedProblem.duplicate, true);
assert.equal(replayedProblem.deliveryId, importedProblem.deliveryId);
const importedWazuh = await postExample("wazuh", exampleWazuh, -50, 202);
const replayedWazuh = await postExample("wazuh", exampleWazuh, -50, 200);
assert.equal(replayedWazuh.duplicate, true);
assert.equal(replayedWazuh.deliveryId, importedWazuh.deliveryId);
await eventually(async () => {
  const { items } = await viewer.request("/alerts?site=" + site);
  return items.some(item => item.title === exampleProblem.title && item.sourceStatus === "Recovered") &&
    items.some(item => item.title === exampleWazuh.title && item.source === "wazuh");
});
console.log("PASS source workflow output, unsupported input rejection, recovery, Wazuh delivery and duplicate replay");

// K2 latency & packet-loss ingestion and bounded per-asset history replay (#60)
const icmpFixture = await readExample("zabbix-7.0-icmp-mapping");
const k2SiteA = "k2-bkk-" + suffix;
const k2SiteB = "k2-cnx-" + suffix;
for (const name of [k2SiteA, k2SiteB])
  await client.request("/sites", { method: "POST", body: { name, environment: "Test" }, expected: 204 });
const k2Integrations = {
  "fixture-bangkok": {
    site: k2SiteA,
    instance: "zabbix-bkk-" + suffix,
    ...await client.request("/integrations", { method: "POST", body: {
      name: "zabbix-bkk-" + suffix, source: "zabbix", instance: "zabbix-bkk-" + suffix,
      site: k2SiteA, demo: false, sourceBaseUrl: "https://monitor.example.invalid",
    } }),
  },
  "fixture-chiang-mai": {
    site: k2SiteB,
    instance: "zabbix-cnx-" + suffix,
    ...await client.request("/integrations", { method: "POST", body: {
      name: "zabbix-cnx-" + suffix, source: "zabbix", instance: "zabbix-cnx-" + suffix,
      site: k2SiteB, demo: false, sourceBaseUrl: "https://monitor.example.invalid",
    } }),
  },
};
const k2BaseMs = Math.floor((clock - 15 * 60_000) / 300_000) * 300_000;
const k2FirstFixtureAt = Date.parse(icmpFixture.cases[0].observedAt);
const postK2Metric = (targetSiteKey, externalEventId, occurredAt, hostId, metrics, expected = 202) => {
  const integ = k2Integrations[targetSiteKey];
  return guest.request("/ingest/metrics", {
    method: "POST",
    key: integ.key,
    expected,
    body: {
      schemaVersion: 1,
      externalEventId,
      sourceInstance: integ.instance,
      eventType: "metrics",
      occurredAt,
      asset: { id: hostId, name: "icmp-router-" + targetSiteKey },
      metrics,
    },
  });
};

// Old v1 payload (CPU only) remains accepted and keeps latency/loss null
await postK2Metric("fixture-bangkok", "k2-v1-cpu-" + suffix, new Date(k2BaseMs - 120_000).toISOString(), "10201", { cpu: 31.5 }, 202);
// Validation rejects out-of-range and empty metrics
await postK2Metric("fixture-bangkok", "k2-bad-lat-" + suffix, new Date(k2BaseMs).toISOString(), "10201", { latencyMs: 600001 }, 400);
await postK2Metric("fixture-bangkok", "k2-bad-loss-" + suffix, new Date(k2BaseMs).toISOString(), "10201", { packetLossPct: 101 }, 400);

// Replay all 5 fixture cases across both sites (preserving offset relative to k2BaseMs)
let firstDelivery = null;
for (let i = 0; i < icmpFixture.cases.length; i++) {
  const row = icmpFixture.cases[i];
  const offsetMs = Date.parse(row.observedAt) - k2FirstFixtureAt;
  const occurredAt = new Date(k2BaseMs + offsetMs).toISOString();
  const hasMetric = Object.keys(row.expectedMetrics).length > 0;
  const eventId = `k2-${row.itemId}-${i}-${suffix}`;
  const payload = { ...row.expectedMetrics, probe: row.probe, target: row.itemKey.match(/\[([^,\]]+)/)?.[1], sourceKey: row.itemKey };
  if (!hasMetric) {
    // Zabbix timeout 0 -> omitted -> empty metrics must be rejected (400), never stored as 0ms
    await postK2Metric(row.site, eventId, occurredAt, row.hostId, payload, 400);
  } else {
    const res = await postK2Metric(row.site, eventId, occurredAt, row.hostId, payload, 202);
    if (i === 0) {
      firstDelivery = res;
      const dup = await postK2Metric(row.site, eventId, occurredAt, row.hostId, payload, 200);
      assert.equal(dup.duplicate, true);
      assert.equal(dup.deliveryId, firstDelivery.deliveryId);
    }
  }
}
// Second loss observation in a 5-minute bucket to verify loss unavailability (never averaged without counts)
await postK2Metric("fixture-bangkok", "k2-multi-loss-" + suffix, new Date(k2BaseMs + 120_000).toISOString(), "10201",
  { packetLossPct: 50, probe: "proxy-bkk", target: "192.0.2.10", sourceKey: "icmppingloss[192.0.2.10,4,1000,56,500]" }, 202);

const k2Assets = await eventually(async () => {
  const a = (await viewer.request("/assets?site=" + k2SiteA)).items.find(x => x.name === "icmp-router-fixture-bangkok");
  const b = (await viewer.request("/assets?site=" + k2SiteB)).items.find(x => x.name === "icmp-router-fixture-chiang-mai");
  if (!a || !b) return null;
  const fromIso = new Date(k2BaseMs - 60_000).toISOString();
  const untilIso = new Date(k2BaseMs + 5 * 60_000).toISOString();
  const histA = await viewer.request(`/assets/${a.id}/telemetry?site=${k2SiteA}&from=${encodeURIComponent(fromIso)}&until=${encodeURIComponent(untilIso)}&bucketMinutes=1`);
  const histB = await viewer.request(`/assets/${b.id}/telemetry?site=${k2SiteB}&from=${encodeURIComponent(fromIso)}&until=${encodeURIComponent(untilIso)}&bucketMinutes=1`);
  if (histA.series[0]?.totalPacketLossSamples === 3 && histB.series[0]?.totalPacketLossSamples === 1) return { a, b, histA, histB };
  return null;
});
assert.notEqual(k2Assets.a.id, k2Assets.b.id, "Reused hostId across two sites must produce distinct assets");
await guest.request(`/assets/${k2Assets.a.id}/telemetry`, { expected: 401 });
await viewer.request(`/assets/${k2Assets.a.id}/telemetry?site=${k2SiteB}`, { expected: 404 });
await viewer.request(`/assets/${k2Assets.a.id}/telemetry?from=${encodeURIComponent(new Date(k2BaseMs).toISOString())}&until=${encodeURIComponent(new Date(k2BaseMs - 60_000).toISOString())}`, { expected: 400 });
await viewer.request(`/assets/${k2Assets.a.id}/telemetry?from=${encodeURIComponent(new Date(k2BaseMs - 8 * 86400_000).toISOString())}&until=${encodeURIComponent(new Date(k2BaseMs).toISOString())}`, { expected: 400 });
await viewer.request(`/assets/${k2Assets.a.id}/telemetry?from=${encodeURIComponent(new Date(k2BaseMs - 10 * 3600_000).toISOString())}&until=${encodeURIComponent(new Date(k2BaseMs).toISOString())}&bucketMinutes=1`, { expected: 400 });

assert.equal(k2Assets.histA.latencyAggregation, "mean-of-window-averages");
assert.equal(k2Assets.histA.packetLossAggregation, "raw-single-sample-only");
const bkkSeries = k2Assets.histA.series[0];
assert.equal(bkkSeries.probe, "proxy-bkk");
assert.equal(bkkSeries.target, "192.0.2.10");
const b0 = bkkSeries.buckets.find(x => Date.parse(x.start) === k2BaseMs);
const b1 = bkkSeries.buckets.find(x => Date.parse(x.start) === k2BaseMs + 60_000);
const bGap = bkkSeries.buckets.find(x => Date.parse(x.start) === k2BaseMs + 180_000);
assert.equal(b0.latencyMs, 12.5);
assert.equal(b0.latencySamples, 1);
assert.equal(b0.packetLossPct, 0);
assert.equal(b0.packetLossSamples, 1);
assert.equal(b0.packetLossUnavailable, false);
assert.equal(b1.latencyMs, null);
assert.equal(b1.latencySamples, 0);
assert.equal(b1.packetLossPct, 100);
assert.equal(b1.packetLossSamples, 1);
assert.equal(bGap.latencyMs, null);
assert.equal(bGap.packetLossPct, null);
assert.equal(bGap.latencySamples, 0);
assert.equal(bGap.packetLossSamples, 0);

// 5-minute bucket combining 0%, 100%, and 50% loss must report packetLossUnavailable=true and packetLossPct=null
const wideFrom = new Date(Math.floor(k2BaseMs / 300_000) * 300_000).toISOString();
const wideUntil = new Date(Math.floor(k2BaseMs / 300_000) * 300_000 + 600_000).toISOString();
const wideHist = await viewer.request(`/assets/${k2Assets.a.id}/telemetry?site=${k2SiteA}&from=${encodeURIComponent(wideFrom)}&until=${encodeURIComponent(wideUntil)}&bucketMinutes=5`);
const multiLossBucket = wideHist.series[0].buckets.find(x => x.packetLossSamples > 1);
assert(multiLossBucket, "Expected a 5-minute bucket with multiple loss samples");
assert.equal(multiLossBucket.packetLossPct, null);
assert.equal(multiLossBucket.packetLossUnavailable, true);
assert.equal(k2Assets.histB.series[0].latestPacketLossPct, 25);
const k2DetailA = await viewer.request("/assets/" + k2Assets.a.id);
const cpuOnlyRow = k2DetailA.metrics.find(x => x.cpu === 31.5);
assert(cpuOnlyRow, "Old v1 CPU-only metric row must remain present in Asset Detail");
assert.equal(cpuOnlyRow.latencyMs, null);
assert.equal(cpuOnlyRow.packetLossPct, null);
console.log("PASS K2 latency/packet-loss ingestion, zero vs absent, bounded history, multi-loss unavailability, and cross-site isolation");

// NOC Platform backend APIs (#101): records CRUD/RBAC, topology, unified logs, database health, capacity, AI insights
await guest.request("/noc/records/knowledge", { expected: 401 });
await viewer.request("/noc/records/invalid-domain", { expected: 400 });
await viewer.request("/noc/records/backup-job", { expected: 403 });
await viewer.request("/noc/records/knowledge", { method: "POST", body: { title: "Denied" }, expected: 403 });
const kbCreated = await operator.request("/noc/records/knowledge", { method: "POST", expected: 201,
  body: { title: "Core switch SOP", site, status: "Published", reference: "SOP-001", summary: "Verify uplink optics", metadata: { category: "sop" } } });
assert.equal(kbCreated.domain, "knowledge");
assert((await viewer.request("/noc/records/knowledge?q=Core")).some(x => x.id === kbCreated.id));
await operator.request("/noc/records/knowledge/" + kbCreated.id, { method: "DELETE", expected: 403 });
const appr = await operator.request("/noc/records/approval", { method: "POST", expected: 201,
  body: { title: "Restart BGP peer", site, status: "Pending" } });
await operator.request("/noc/records/approval/" + appr.id, { method: "PUT", expected: 403,
  body: { title: "Restart BGP peer", site, status: "Approved" } });
const approved = await client.request("/noc/records/approval/" + appr.id, { method: "PUT", expected: 200,
  body: { title: "Restart BGP peer", site, status: "Approved" } });
assert.equal(approved.status, "Approved");
await client.request("/noc/records/knowledge/" + kbCreated.id, { method: "DELETE", expected: 204 });
await client.request("/noc/records/approval/" + appr.id, { method: "DELETE", expected: 204 });
const topoViewer = await viewer.request("/noc/topology?site=" + k2SiteA);
assert.equal(topoViewer.proxyBindings.length, 0);
assert(topoViewer.assets.length >= 1);
await viewer.request("/noc/logs", { expected: 403 });
await operator.request("/noc/logs?source=invalid", { expected: 400 });
assert(Array.isArray((await operator.request("/noc/logs?source=all&limit=20")).items));
await viewer.request("/noc/database-health", { expected: 403 });
assert.equal((await operator.request("/noc/database-health")).status, "Healthy");
assert.equal((await viewer.request("/noc/capacity?hours=24")).methodology, "deterministic-window-statistics");
assert(Array.isArray((await viewer.request("/noc/ai-insights")).analyses));
const navViewer = await viewer.request("/noc/nav-counts");
assert(typeof navViewer.activeAlerts === "number" && navViewer.pendingApprovals === null);
const navOp = await operator.request("/noc/nav-counts");
assert(typeof navOp.openIncidents === "number" && typeof navOp.pendingApprovals === "number");
const activeMw = await viewer.request("/noc/maintenance/active");
assert(typeof activeMw.count === "number" && Array.isArray(activeMw.items));
const dnsRec = await operator.request("/noc/records/dns-probe", { method: "POST", expected: 201,
  body: { title: "Localhost probe", site: "HQ", status: "Healthy", reference: "localhost", metadata: { hostname: "localhost" } } });
const dnsCheck = await operator.request("/noc/dns/" + dnsRec.id + "/check", { method: "POST", expected: 200 });
assert.equal(dnsCheck.hostname, "localhost");
assert(dnsCheck.latencyMs >= 0);
await client.request("/noc/records/dns-probe/" + dnsRec.id, { method: "DELETE", expected: 204 });
const unifiedLogs = await operator.request("/noc/logs?source=all&hours=24&limit=20");
assert(Array.isArray(unifiedLogs.buckets) && unifiedLogs.buckets.length === 12);
await guest.request("/ingest/noc-snapshot", { method: "POST", expected: 401,
  body: { schemaVersion: 1, collector: "interfaces", items: [{ externalKey: "eth0", title: "eth0" }] } });
const k2SnapInt = k2Integrations["fixture-bangkok"];
const snapBody = await guest.request("/ingest/noc-snapshot", {
  method: "POST",
  key: k2SnapInt.key,
  expected: 200,
  body: {
    schemaVersion: 1,
    collector: "interfaces",
    items: [{ externalKey: "core-sw-01::eth0", title: "core-sw-01 eth0", status: "Online", summary: "Uplink 10G", metadata: { device: "core-sw-01", ifName: "eth0", speedMbps: 10000, inMbps: 420.5, outMbps: 310.2, errors: 0, vlan: "100" } }],
  },
});
assert.equal(snapBody.upserted, 1);
assert.equal(snapBody.site, k2SiteA);
const snapRes2 = await guest.request("/ingest/noc-snapshot", {
  method: "POST",
  key: k2SnapInt.key,
  expected: 200,
  body: {
    schemaVersion: 1,
    collector: "interfaces",
    items: [{ externalKey: "core-sw-01::eth0", title: "core-sw-01 eth0", status: "Degraded", summary: "CRC errors observed", metadata: { device: "core-sw-01", ifName: "eth0", speedMbps: 10000, inMbps: 450.0, outMbps: 320.0, errors: 12, vlan: "100" } }],
  },
});
assert.equal(snapRes2.upserted, 1);
const ifaces = await viewer.request("/noc/records/net-interface?site=" + encodeURIComponent(k2SiteA));
assert.equal(ifaces.filter(x => x.reference === "core-sw-01::eth0").length, 1);
assert.equal(ifaces.find(x => x.reference === "core-sw-01::eth0").status, "Degraded");
const colSummary = await viewer.request("/noc/collectors/summary");
assert(Array.isArray(colSummary.collectors) && colSummary.collectors.some(c => c.domain === "net-interface" && c.total >= 1));
const wfRec = await operator.request("/noc/records/workflow", { method: "POST", expected: 201,
  body: { title: "Shift Diagnostic Snapshot", site: k2SiteA, status: "Active", reference: "kosmos-builtin", metadata: { category: "workflow", actionType: "diagnostic-snapshot" } } });
const wfRun = await operator.request("/noc/workflows/" + wfRec.id + "/run", { method: "POST", expected: 200 });
assert(wfRun.outputSummary.includes("Diagnostic snapshot:"));
const repRec = await operator.request("/noc/records/scheduled-report", { method: "POST", expected: 201,
  body: { title: "Daily Executive Digest", site: k2SiteA, status: "Active", reference: "Daily 08:00" } });
const repRun = await operator.request("/noc/reports/scheduled/" + repRec.id + "/run", { method: "POST", expected: 200 });
assert(repRun.metrics.totalAssets >= 0);
const hookRec = await client.request("/noc/records/webhook-endpoint", { method: "POST", expected: 201,
  body: { title: "Loopback SSRF test", site: "", status: "Testing", reference: "http://127.0.0.1:8080/hook", metadata: { url: "http://127.0.0.1:8080/hook" } } });
await client.request("/noc/webhooks/" + hookRec.id + "/test", { method: "POST", expected: 400 });
await client.request("/noc/records/webhook-endpoint/" + hookRec.id, { method: "DELETE", expected: 204 });
await client.request("/noc/records/workflow/" + wfRec.id, { method: "DELETE", expected: 204 });
await client.request("/noc/records/scheduled-report/" + repRec.id, { method: "DELETE", expected: 204 });
await viewer.request("/noc/workers/status", { expected: 403 });
const workerStatus = await operator.request("/noc/workers/status");
assert(typeof workerStatus.enabled === "boolean" && typeof workerStatus.activeDnsProbes === "number");
await viewer.request("/noc/netbird/peers", { expected: 403 });
await operator.request("/noc/netbird/config", { expected: 403 });
const nbPeers = await operator.request("/noc/netbird/peers");
assert.equal(nbPeers.configured, false);
await client.request("/noc/netbird/config", { method: "PUT", expected: 400,
  body: { enabled: true, baseUrl: "http://127.0.0.1:8080", site: "HQ", sourceInstance: "nb-test", apiToken: "nbp_test_token_123456" } });
const nbSaved = await client.request("/noc/netbird/config", { method: "PUT", expected: 200,
  body: { enabled: false, baseUrl: "", site: "HQ", sourceInstance: "nb-test", apiToken: "nbp_secret_never_echo" } });
assert.equal(nbSaved.hasToken, true);
assert(!JSON.stringify(nbSaved).includes("nbp_secret_never_echo"));
const nbCleared = await client.request("/noc/netbird/config", { method: "PUT", expected: 200,
  body: { enabled: false, baseUrl: "", site: "HQ", sourceInstance: "nb-test", clearToken: true } });
assert.equal(nbCleared.hasToken, false);
for (const kind of ["proxmox", "k8s"]) {
  await viewer.request(`/noc/connectors/${kind}/status`, { expected: 403 });
  await operator.request(`/noc/connectors/${kind}/config`, { expected: 403 });
  const st = await operator.request(`/noc/connectors/${kind}/status`);
  assert.equal(st.configured, false);
  await client.request(`/noc/connectors/${kind}/config`, { method: "PUT", expected: 400,
    body: { enabled: true, baseUrl: "https://127.0.0.1:8006", site: "HQ", clusterName: `${kind}-test`, apiToken: "tok_ssrf" } });
  await client.request(`/noc/connectors/${kind}/config`, { method: "PUT", expected: 400,
    body: { enabled: true, baseUrl: "http://pve.example.test:8006", site: "HQ", clusterName: `${kind}-test`, apiToken: "tok_http" } });
  const saved = await client.request(`/noc/connectors/${kind}/config`, { method: "PUT", expected: 200,
    body: { enabled: false, baseUrl: "", site: "HQ", clusterName: `${kind}-test`, apiToken: "secret_never_echo_123" } });
  assert.equal(saved.hasToken, true);
  assert(!JSON.stringify(saved).includes("secret_never_echo_123"));
  const cleared = await client.request(`/noc/connectors/${kind}/config`, { method: "PUT", expected: 200,
    body: { enabled: false, baseUrl: "", site: "HQ", clusterName: `${kind}-test`, clearToken: true } });
  assert.equal(cleared.hasToken, false);
}
const flowViewer = await viewer.request("/noc/ingress-flow?hours=24");
assert.equal(flowViewer.sources.length, 5);
assert(flowViewer.sources.some(s => s.id === "traefik") && flowViewer.sources.some(s => s.id === "npm") && flowViewer.sources.some(s => s.id === "k3s"));
const flowOp = await operator.request("/noc/ingress-flow?hours=24");
assert(Array.isArray(flowOp.firewalls) && flowOp.firewalls.length >= 1);
const execViewer = await viewer.request("/noc/reports/executive?days=30");
assert.equal(execViewer.days, 30);
assert.equal(execViewer.traffic, null);
const execOp = await operator.request("/noc/reports/executive?days=30");
assert.equal(execOp.days, 30);
assert(execOp.traffic !== null && typeof execOp.traffic.firewallObservations === "number");
assert(Array.isArray(execOp.topCountries));
const wanHm = await viewer.request("/noc/wan/heatmap?hours=24");
assert.equal(wanHm.hours, 24);
assert(Array.isArray(wanHm.buckets) && wanHm.buckets.length === 24);
assert(Array.isArray(wanHm.links));
const ipamBad = await viewer.request("/noc/ipam/subnet-map?cidr=invalid", { expected: 400 });
assert(ipamBad.error);
const ipamMap = await operator.request("/noc/ipam/subnet-map?cidr=10.20.100.0/24");
assert.equal(ipamMap.cidr, "10.20.100.0/24");
assert.equal(ipamMap.usableCount, 254);
assert.equal(ipamMap.slots.length, 256);
const wrViewer = await viewer.request("/noc/war-room");
assert(Array.isArray(wrViewer.checklist) && wrViewer.checklist.length >= 5);
if (wrViewer.correlated) assert.equal(wrViewer.correlated.firewallBlocks, null);
const wrOp = await operator.request("/noc/war-room");
assert(Array.isArray(wrOp.queue));
const statusPageRes = await viewer.request("/noc/status-page");
assert(typeof statusPageRes.overallState === "string" && Array.isArray(statusPageRes.groups));
assert.equal(statusPageRes.groups.length, 5);
await viewer.request("/noc/synthetic", { method: "POST", expected: 403, body: { title: "Viewer Denied", target: "https://example.com" } });
await operator.request("/noc/synthetic", { method: "POST", expected: 400, body: { title: "Loopback SSRF", target: "https://127.0.0.1:443" } });
const synthCreated = await operator.request("/noc/synthetic", { method: "POST", expected: 201,
  body: { title: "Edge Health Smoke", target: "https://example.com", kind: "https", site: "HQ", expectedStatus: 200, intervalSeconds: 300 } });
assert.equal(synthCreated.title, "Edge Health Smoke");
const synthList = await viewer.request("/noc/synthetic");
assert(synthList.some(p => p.id === synthCreated.id));
await operator.request("/noc/synthetic/" + synthCreated.id, { method: "DELETE", expected: 204 });
await viewer.request("/noc/diagnostics/history", { expected: 403 });
await viewer.request("/noc/diagnostics/run", { method: "POST", expected: 403, body: { mode: "dns", target: "example.com" } });
await operator.request("/noc/diagnostics/run", { method: "POST", expected: 400, body: { mode: "invalid", target: "example.com" } });
await operator.request("/noc/diagnostics/run", { method: "POST", expected: 400, body: { mode: "latency", target: "127.0.0.1", port: 80 } });
await operator.request("/noc/diagnostics/run", { method: "POST", expected: 400, body: { mode: "tls", target: "169.254.169.254", port: 443 } });
const diagHist = await operator.request("/noc/diagnostics/history");
assert(Array.isArray(diagHist.items));
const capForecast = await viewer.request("/noc/capacity/forecast?days=14");
assert.equal(capForecast.days, 14);
assert(capForecast.summary && typeof capForecast.summary.totalAssets === "number");
assert(Array.isArray(capForecast.items));
await viewer.request("/noc/config-backups", { expected: 403 });
const cfg1 = await operator.request("/noc/config-backups", { method: "POST", expected: 201,
  body: { device: "smoke-sw-01", site: "HQ", content: "hostname smoke-sw-01\nvlan 100\n", notes: "initial baseline", setAsBaseline: true } });
assert.equal(cfg1.isBaseline, true);
assert.equal(cfg1.version, 1);
const cfg2 = await operator.request("/noc/config-backups", { method: "POST", expected: 201,
  body: { device: "smoke-sw-01", site: "HQ", content: "hostname smoke-sw-01\nvlan 100\nvlan 200\n", notes: "added vlan 200" } });
assert.equal(cfg2.driftDetected, true);
assert.equal(cfg2.version, 2);
const cfgDiff = await operator.request(`/noc/config-backups/diff?fromId=${cfg1.id}&toId=${cfg2.id}`);
assert.equal(cfgDiff.identical, false);
await operator.request(`/noc/config-backups/${cfg2.id}/baseline`, { method: "POST", expected: 200 });
await operator.request(`/noc/config-backups/${cfg1.id}`, { method: "DELETE", expected: 204 });
await operator.request(`/noc/config-backups/${cfg2.id}`, { method: "DELETE", expected: 204 });
const shBrief = await viewer.request("/noc/shift-handover/brief");
assert(shBrief.kpis && typeof shBrief.kpis.openIncidents === "number");
assert(Array.isArray(shBrief.recentSignoffs));
await viewer.request("/noc/shift-handover/signoff", { method: "POST", expected: 403,
  body: { shiftName: "Denied Shift", incomingEngineer: "bob" } });
const shSigned = await operator.request("/noc/shift-handover/signoff", { method: "POST", expected: 201,
  body: { shiftName: "Smoke Night->Day", incomingEngineer: "incoming-op", site, notes: "All links nominal", checklistVerified: true } });
assert.equal(shSigned.shiftName, "Smoke Night->Day");
assert.equal(shSigned.incomingEngineer, "incoming-op");
console.log("PASS NOC Platform APIs (records RBAC/CRUD, topology, unified logs, database health, capacity, AI insights)");

// ==================== V0250 Unified Ingress, NetBird Forensics, Host VM Health & ISO 27001 ====================
const trInt = await client.request("/integrations", { method: "POST", body: {
  name: "Traefik Fleet " + suffix, source: "traefik", instance: "traefik-fleet-" + suffix, site, demo: false } });
const nbInt = await client.request("/integrations", { method: "POST", body: {
  name: "NetBird Router " + suffix, source: "netbird-router", instance: "nb-router-" + suffix, site, demo: false } });

async function postGzipIngest(path, key, body, expected = 200) {
  const gz = gzipSync(Buffer.from(JSON.stringify(body), "utf8"));
  const res = await fetch(origin + "/api/v1" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", "X-Ingestion-Key": key },
    body: gz,
  });
  assert.equal(res.status, expected, `${path} expected ${expected} got ${res.status}`);
  return res.json();
}

// 1. Gzip Ingress Batch with Attack Pattern Tagging + Redaction
const batchOut = await postGzipIngest("/ingest/ingress/batch", trInt.key, {
  provider: "traefik",
  nodeName: "traefik-1-" + suffix,
  clusterGroup: "traefik-edge-" + suffix,
  agentVersion: "0.25.0",
  events: [
    {
      eventId: "ev-ok-" + suffix,
      occurredAt: new Date().toISOString(),
      requestId: "req-" + suffix,
      clientIp: "198.51.100.77",
      host: "app.builk.test",
      method: "GET",
      path: "/api/orders?token=supersecret123",
      userAgent: "Mozilla/5.0",
      router: "orders@file",
      service: "orders-svc",
      backendAddress: "172.16.210.50:8080",
      status: 200,
      durationMs: 14.5,
      originDurationMs: 12.1,
      overheadMs: 2.4,
    },
    {
      eventId: "ev-atk-" + suffix,
      occurredAt: new Date().toISOString(),
      requestId: "req-atk-" + suffix,
      clientIp: "198.51.100.77",
      host: "app.builk.test",
      method: "GET",
      path: "/.env",
      userAgent: "sqlmap/1.8",
      router: "orders@file",
      service: "orders-svc",
      backendAddress: "172.16.210.50:8080",
      status: 403,
      durationMs: 3.2,
    },
  ],
});
assert.equal(batchOut.accepted, 2);
assert.equal(batchOut.suspicious, 1);

// 2. Two-Node Traefik Snapshot (ActiveActive Mirror with native error, stray .bak, and file-tree drift)
const snap1 = await postGzipIngest("/ingest/ingress/snapshot", trInt.key, {
  provider: "traefik",
  nodeName: "traefik-1-" + suffix,
  clusterGroup: "traefik-edge-" + suffix,
  version: "3.2.5",
  agentVersion: "0.25.0",
  serviceCount: 2,
  middlewareCount: 1,
  routes: [
    { routeKey: "http:akaney@file", name: "akaney@file", projectGroup: "PJM-PD-001", sourceFile: "PJM-PD-001/akaney.yml",
      protocol: "http", domains: ["akaney.builk.test"], rule: "Host(`akaney.builk.test`)", entryPoints: ["websecure"],
      serviceName: "akaney-svc", backendTargets: ["http://172.16.208.10:80"], middlewares: [], tlsEnabled: true, status: "Enabled", errors: [], warnings: [] },
    { routeKey: "http:broken@file", name: "broken@file", projectGroup: "PJM-PD-001", sourceFile: "PJM-PD-001/broken.yml",
      protocol: "http", domains: ["broken.builk.test"], rule: "Host(`broken.builk.test`)", entryPoints: ["websecure"],
      serviceName: "missing-svc", backendTargets: [], middlewares: [], tlsEnabled: false, status: "Error", errors: ["service missing-svc does not exist"], warnings: [] },
  ],
  files: [
    { relativePath: "PJM-PD-001/akaney.yml", projectGroup: "PJM-PD-001", sha256: "aaaa1111", sizeBytes: 512, isBackupStray: false, syntaxValid: true },
    { relativePath: "PJM-PD-001/site-template.yml.bak", projectGroup: "PJM-PD-001", sha256: "bbbb2222", sizeBytes: 120, isBackupStray: true, syntaxValid: true },
  ],
});
assert.equal(snap1.routes, 2);
assert.equal(snap1.errors, 1);

const snap2 = await postGzipIngest("/ingest/ingress/snapshot", trInt.key, {
  provider: "traefik",
  nodeName: "traefik-2-" + suffix,
  clusterGroup: "traefik-edge-" + suffix,
  version: "3.2.5",
  agentVersion: "0.25.0",
  serviceCount: 1,
  middlewareCount: 1,
  routes: [
    { routeKey: "http:akaney@file", name: "akaney@file", projectGroup: "PJM-PD-001", sourceFile: "PJM-PD-001/akaney.yml",
      protocol: "http", domains: ["akaney.builk.test"], rule: "Host(`akaney.builk.test`)", entryPoints: ["websecure"],
      serviceName: "akaney-svc", backendTargets: ["http://172.16.208.99:80"], middlewares: [], tlsEnabled: true, status: "Enabled", errors: [], warnings: [] },
  ],
  files: [
    { relativePath: "PJM-PD-001/akaney.yml", projectGroup: "PJM-PD-001", sha256: "cccc3333", sizeBytes: 540, isBackupStray: false, syntaxValid: true },
  ],
});
assert.equal(snap2.routes, 1);

await viewer.request("/ingress/fleet", { expected: 403 });
const fleetRes = await operator.request("/ingress/fleet?hours=24");
assert(fleetRes.nodes.some(n => n.nodeName === "traefik-1-" + suffix));
const routesRes = await operator.request("/ingress/routes?q=akaney.builk.test");
assert(routesRes.items.length >= 2);
const auditRes = await operator.request("/ingress/audit");
assert(auditRes.items.some(f => f.ruleCode === "NATIVE_ROUTE_ERROR"));
assert(auditRes.items.some(f => f.ruleCode === "STRAY_BACKUP_FILE"));
const driftRes = await operator.request(`/ingress/drift?nodeAId=${snap1.nodeId}&nodeBId=${snap2.nodeId}`);
assert.equal(driftRes.comparable, true);
assert.equal(driftRes.comparison.routeSummary.mismatch, 1);
assert.equal(driftRes.comparison.routeSummary.onlyNodeA, 1);
assert.equal(driftRes.comparison.fileSummary.hashMismatch, 1);
assert(driftRes.comparison.syncHelper.dryRunCommand.includes("rsync -avzn"));
const ingressLogsRes = await operator.request("/ingress/logs?attackOnly=true&clientIp=198.51.100.77");
assert(ingressLogsRes.items.some(l => l.attackTag === "Scanner UA"));

// 3. NetBird Directory Sync + Pre-NAT Flow Ingestion + Anomaly Detection + Suspect Dossier + Posture Hygiene
await operator.request("/netbird/forensics/directory-sync", { method: "POST", expected: 403, body: { site } });
await client.request("/netbird/forensics/directory-sync", {
  method: "POST",
  body: {
    site,
    peers: [
      { peerId: "nb-p1-" + suffix, name: "DESKTOP-SUSPECT-" + suffix, overlayIp: "100.72.84.191", userEmail: "suspect@builk.test",
        userName: "Suspect User", role: "Endpoint", os: "Windows 11", version: "0.85.2", connected: true, groups: ["Infra-Team", "AWS-RDS-ACCESS"] },
      { peerId: "nb-p2-" + suffix, name: "DESKTOP-SUSPECT-" + suffix, overlayIp: "100.72.84.192", userEmail: "suspect@builk.test",
        userName: "Suspect User", role: "Endpoint", os: "Windows 11", version: "0.77.1", connected: false, groups: ["SoftSquare"],
        lastSeenAt: new Date(Date.now() - 90 * 86400 * 1000).toISOString() },
    ],
    resources: [
      { networkName: "Main Network", resourceName: "VLAN208", address: "172.16.208.0/24", scope: "Internal", enabled: true },
      { networkName: "AWS RDS PostgreSQL", resourceName: "boonbuddy-prod", address: "175.41.165.30/32", scope: "External", enabled: true },
    ],
  },
});

const nbFlowOut = await postGzipIngest("/ingest/netbird/flows", nbInt.key, {
  routerName: "netbird-router-ready-01-" + suffix,
  agentVersion: "0.25.0",
  flows: [
    {
      eventId: "nb-fl-1-" + suffix,
      occurredAt: new Date().toISOString(),
      sourcePeerIp: "100.72.84.191",
      sourcePort: 54321,
      natSourceIp: "172.16.204.21",
      natSourcePort: 54321,
      destinationIp: "175.41.165.30",
      destinationPort: 5432,
      protocol: "tcp",
      bytesSent: 15000,
      bytesReceived: 150 * 1024 * 1024, // triggers Data Exfiltration Spike
      durationMs: 3000,
      action: "Allowed",
    },
  ],
});
assert.equal(nbFlowOut.accepted, 1);
assert.equal(nbFlowOut.anomalies, 1);

const nbFlows = await operator.request("/netbird/forensics/flows?anomalyOnly=true&query=suspect@builk.test");
assert(nbFlows.items.some(f => f.anomalyTag === "Data Exfiltration Spike" && f.matchedResource.includes("boonbuddy-prod")));
const dossier = await operator.request("/netbird/forensics/user-profile?query=suspect@builk.test");
assert.equal(dossier.integritySha256.length, 64);
assert.equal(dossier.dossier.summary.externalFlows >= 1, true);
const nbPosture = await operator.request("/netbird/forensics/posture");
assert(nbPosture.duplicatePeers.some(d => d.name === "DESKTOP-SUSPECT-" + suffix));
assert(nbPosture.dormantPeers.some(d => d.peerId === "nb-p2-" + suffix));

// 4. Unified 30-day IP Investigation includes Ingress + NetBird
const invIngress = await operator.request("/investigation/ip?ip=198.51.100.77&hours=720");
assert(invIngress.items.some(x => x.source === "Ingress"));
const invNb = await operator.request("/investigation/ip?ip=100.72.84.191&hours=720");
assert(invNb.items.some(x => x.source === "NetBird"));

// 5. KOSMOS Host VM Health Widget API (RBAC + metrics)
await viewer.request("/overview/host-health", { expected: 403 });
const hostHealth = await operator.request("/overview/host-health");
assert(typeof hostHealth.cpuPct === "number" && typeof hostHealth.memory?.pct === "number" && typeof hostHealth.disk?.pct === "number");
assert(Array.isArray(hostHealth.history) && hostHealth.history.length >= 1);

// 6. ISO/IEC 27001:2022 Compliance Scorecard, Attestation & Admin-only Evidence Pack
await viewer.request("/compliance/iso27001/summary", { expected: 403 });
const isoSummary = await operator.request("/compliance/iso27001/summary");
assert.equal(isoSummary.standard, "ISO/IEC 27001:2022");
assert.equal(isoSummary.controls.length, 8);
await operator.request("/compliance/iso27001/evidence-pack", { expected: 403 });
await client.request("/compliance/iso27001/attestations", {
  method: "POST",
  expected: 201,
  body: { controlFamily: "A.8.13-8.14", title: "Q4 Backup & Restore Drill Verified", status: "Verified", notes: "Smoke verified" },
});
const isoPack = await client.request("/compliance/iso27001/evidence-pack");
assert.equal(isoPack.manifestSha256.length, 64);
assert(isoPack.markdownReport.includes("ISO/IEC 27001:2022"));
console.log("PASS V0250 Unified Ingress, NetBird Forensics, Host VM Health & ISO 27001 APIs");

await client.request("/integrations/" + integrations.zabbix.id + "/credential/revoke", { method: "POST", expected: 204 });
await send("zabbix", "zabbix", "zabbix-problem", "revoked", -30, {}, 401);
console.log("PASS credential revocation");
