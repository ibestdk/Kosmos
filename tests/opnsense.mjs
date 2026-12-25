import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { connect } from "node:tls";
import { Client, eventually } from "../scripts/client.mjs";

export async function createSyslogFixture(path) {
  const dir = resolve(path);
  const server = join(dir, "server");
  const trusted = join(dir, "firewall-client");
  const unknown = join(dir, "unknown-client");
  await mkdir(server, { recursive: true });
  const make = async (prefix, cn, usage, san = []) => {
    execFileSync(process.env.KOSMOS_TEST_OPENSSL || "openssl", [
      "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=" + cn,
      "-addext", "extendedKeyUsage=" + usage, ...san, "-keyout", prefix + ".key", "-out", prefix + ".crt",
    ], { stdio: "ignore", env: { ...process.env, MSYS2_ARG_CONV_EXCL: "*" } });
    return { cert: await readFile(prefix + ".crt"), key: await readFile(prefix + ".key") };
  };
  const serverCert = await make(join(server, "server"), "localhost", "serverAuth", ["-addext", "subjectAltName=IP:127.0.0.1"]);
  // The one-day server key is a fixture for the non-root API container.
  if (process.platform !== "win32") {
    const { chmod } = await import("node:fs/promises");
    await chmod(join(server, "server.key"), 0o644);
  }
  const client = await make(trusted, "firewall", "clientAuth");
  const other = await make(unknown, "unknown", "clientAuth");
  const port = process.env.KOSMOS_TEST_SYSLOG_PORT || "16514";
  return { port: Number(port), ca: serverCert.cert, client, other, env: {
    KOSMOS_OPNSENSE_BIND: "127.0.0.1",
    KOSMOS_OPNSENSE_FIREWALL: "firewall-test",
    KOSMOS_OPNSENSE_PORT: port,
    KOSMOS_OPNSENSE_CERT_DIR: server,
    KOSMOS_OPNSENSE_CLIENT_SHA256: new X509Certificate(client.cert).fingerprint256,
    KOSMOS_OPNSENSE_BURST_ALERTS: "true",
    KOSMOS_OPNSENSE_SCAN_PORTS: "2",
    KOSMOS_OPNSENSE_BLOCK_THRESHOLD: "3",
    KOSMOS_OPNSENSE_ALERT_INTERFACES: "wan-test",
  } };
}

function send(fixture, credentials, chunks) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port: fixture.port, ca: fixture.ca, ...credentials });
    socket.setTimeout(5000, () => socket.destroy(new Error("Syslog test timed out")));
    socket.on("error", reject);
    socket.on("close", resolve);
    socket.on("secureConnect", async () => {
      for (const chunk of chunks) {
        socket.write(chunk);
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      socket.end();
    });
  });
}

export async function verifySyslog(fixture, origin, username, password) {
  const stamp = new Date().toISOString();
  const filter = "<134>1 " + stamp + ' untrusted-name filterlog 101 - [meta sequenceId="2"] ';
  const inboundBlock = "90,,,primary-rule,igb1,match,block,in,4,0x0,,63,55562,0,DF,6,tcp,60,192.0.2.3,203.0.113.4,40423,443,0";
  const passed6 = "<134>Dec 11 10:11:12 untrusted-name filterlog[101]: " +
    "12,,,0,igb0,match,pass,in,6,0x00,0x00000,64,UDP,17,80,2001:db8::3,2001:db8::4,48443,53,20";
  const eve = "<134>1 " + stamp + " untrusted-name suricata 101 - - " + JSON.stringify({
    event_type: "alert", src_ip: "192.0.2.3", dest_ip: "203.0.113.4", dest_port: 443, proto: "TCP",
    alert: { signature_id: 987654, signature: "Synthetic verification alert", action: "allowed" },
    payload: "sensitive-test-payload",
  });
  const framed = Buffer.byteLength(eve) + " " + eve;
  const proxy = "<134>1 " + stamp + " opnsense haproxy 101 - - ";
  const proxyBody = '[13/Dec/2026:08:00:00.101] web~ shop/app1 0/0/1/6/17 503 123 - - ---- 1/1/0/0/0 0/0 "GET /orders?token=proxy-test-secret HTTP/1.1"';
  // The TLS 1.3 client can see secureConnect before the server rejects its certificate.
  const rejected = filter + inboundBlock.replace("192.0.2.3", "192.0.2.254") + "\n";
  await send(fixture, {}, [rejected]).catch(() => {});
  await send(fixture, fixture.other, [rejected]).catch(() => {});
  await send(fixture, fixture.client, [filter.slice(0, 12), filter.slice(12) + inboundBlock + "\n" +
    filter + inboundBlock.replace(",block,", ",pass,") + "\n" + passed6 + "\n",
    filter + "malformed\n" + framed.slice(0, 1), framed.slice(1)]);
  await send(fixture, fixture.client, [
    proxy + "192.0.2.35:62001 " + proxyBody + " kosmos_request_id=trace-test-123\n",
    proxy + "2001:db8::35:62001 " + proxyBody.replace("shop/app1", "api/app2").replace("/17 503", "/+17 404") + "\n",
    proxy + "malformed\n",
  ]);

  const admin = new Client(origin);
  await admin.login(username, password);
  const stats = await eventually(async () => {
    const value = await admin.request("/overview/firewall?hours=1");
    return value.recent.length >= 4 && value;
  });
  const countries = await admin.request("/traffic-countries");
  assert(countries.items.some(item => item.ip === "192.0.2.3" && item.blocked === 1 && item.total === 2));
  const originsAll = await admin.request("/overview/connections/opnsense?hours=1");
  const originsPassed = await admin.request("/overview/connections/opnsense?hours=1&action=Passed");
  const originsBlocked = await admin.request("/overview/connections/opnsense?hours=1&action=Blocked");
  const geoBlocked = await admin.request("/overview/connections/opnsense?hours=1&category=geoip");
  assert.equal(originsAll.total, 3);
  assert.equal(originsAll.unique, 2);
  assert.equal(originsPassed.total, 2);
  assert.equal(originsBlocked.total, 1);
  assert.equal(geoBlocked.total, 1);
  assert.equal(geoBlocked.geoRulesConfigured, true);
  assert(originsAll.ports.some(item => item.port === 443 && item.count === 2));
  assert(originsAll.hosts.some(item => item.key === "203.0.113.4" && item.count === 2));
  const midpoint = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const comparison = await admin.request("/overview/connections/opnsense?hours=1&policyAt=" + encodeURIComponent(midpoint));
  assert.equal(comparison.comparison.before.reduce((sum, item) => sum + item.count, 0), 0);
  assert.equal(comparison.comparison.after.reduce((sum, item) => sum + item.count, 0), 3);
  await admin.request("/overview/connections/opnsense?action=invalid", { expected: 400 });
  assert.equal(stats.recent.length, 4);
  assert.equal(stats.enabled, true);
  assert.equal(stats.blockedCount, 1);
  assert.equal(stats.idsCount, 1);
  assert.deepEqual(stats.blocked[0], { ip: "192.0.2.3", count: 2, blocked: 1, country: null });
  assert.deepEqual(stats.repeated, stats.blocked);
  assert(stats.recent.every(event => event.firewall === "firewall-test"));
  assert(stats.recent.some(event => event.sourceIp === "2001:db8::3" && event.destinationPort === 53));
  assert(stats.recent.some(event => event.rule === "primary-rule" && event.destinationPort === 443 && event.action === "Blocked"));
  assert(stats.recent.some(event => event.signature === "Synthetic verification alert" && event.action === "Detected"));
  assert(!JSON.stringify(stats).includes("sensitive-test-payload"));
  assert.equal((await admin.request("/overview/firewall?hours=1&ip=192.0.2.3")).recent.length, 3);
  const traffic = await eventually(async () => {
    const result = await admin.request("/overview/haproxy?hours=1");
    return result.summary.requests === 2 && result;
  });
  assert.deepEqual(traffic.summary, { requests: 2, clientErrors: 1, serverErrors: 1, p95Ms: 17 });
  assert.deepEqual(traffic.backends.find(x => x.backend === "api"),
    { backend: "api", requests: 1, serverErrors: 0, p95Ms: null });
  assert(traffic.recent.some(event => event.sourceIp === "2001:db8::35" && event.httpStatus === 404));
  assert.equal(traffic.recent.find(event => event.sourceIp === "192.0.2.35").requestId, "trace-test-123");
  assert(!JSON.stringify(traffic).includes("proxy-test-secret"));
  const filtered = await admin.request("/overview/haproxy?hours=1&backend=shop");
  assert.deepEqual(filtered.recent.map(x => x.backendServer), ["app1"]);
  const origins = await admin.request("/overview/connections?source=opnsense&hours=1");
  assert.equal(origins.total, 3, "Only inbound filterlog records count on the OPNsense map");
  assert.equal(origins.total, origins.unknown + origins.countries.reduce((sum, row) => sum + row.count, 0));
  assert(!JSON.stringify(origins).includes("192.0.2.3"), "The origin API exposes aggregate counts only");
  const timeline = await admin.request("/investigation/ip?ip=192.0.2.3&hours=1&firewall=firewall-test");
  assert.deepEqual(timeline.items.map(x => x.source).sort(), ["Firewall", "Firewall", "Suricata"]);
  const networkTimeline = await admin.request("/investigation/ip?ip=192.0.2.3&hours=1&networkOnly=true");
  assert.deepEqual(networkTimeline.items, timeline.items);
  assert.deepEqual(networkTimeline.counts, timeline.counts.filter(x => x.source !== "Wazuh"));
  const recentOnly = await admin.request("/investigation/ip?ip=192.0.2.3&hours=1&networkOnly=true&includeCounts=false");
  assert.deepEqual(recentOnly.items, networkTimeline.items);
  assert.deepEqual(recentOnly.counts, []);
  assert.deepEqual(await admin.request("/investigation/ip/network-counts?ip=192.0.2.3&hours=1"), networkTimeline.counts);
  assert.equal((await admin.request("/investigation/ip?ip=192.0.2.3&firewall=other-firewall")).items.length, 0);
  const proxyIp = await admin.request("/investigation/ip?ip=2001%3Adb8%3A%3A35&source=HAProxy");
  assert.equal(proxyIp.items[0].source, "HAProxy");
  assert(!JSON.stringify(proxyIp).includes("proxy-test-secret"));
  const chosen = { ip: timeline.ip, events: timeline.items.map(({ id, source }) => ({ id, source })) };
  const { incidentId } = await admin.request("/investigation/evidence", {
    method: "POST", body: { ...chosen, events: chosen.events.slice(0, 1), title: "OPNsense evidence verification", priority: 2 },
  });
  await admin.request("/investigation/evidence", { method: "POST", body: { ...chosen, incidentId } });
  await admin.request("/investigation/evidence", { method: "POST", body: { ...chosen, incidentId } });
  await admin.request("/investigation/evidence", {
    method: "POST", body: { ip: "192.0.2.3", incidentId, events: [{ id: proxyIp.items[0].id, source: "HAProxy" }] }, expected: 409,
  });
  const attached = await admin.request("/incidents/" + incidentId + "/evidence");
  assert.equal(attached.length, 3, "Retry must not duplicate evidence");
  assert(attached.some(row => row.summary === "Synthetic verification alert"));
  const widget = id => admin.request("/overview/source-widgets/" + id + "?hours=1");
  assert.equal((await widget("firewall-ports"))[0].label, "TCP 443");
  assert.equal((await widget("ids-signatures"))[0].value, 1);
  assert.equal((await widget("proxy-errors")).find(x => x.label === "shop").detail, "1 HTTP 5xx");
  assert.equal((await widget("proxy-latency")).find(x => x.label === "shop").value, 17);
  const events = await admin.request("/firewall/events?kind=Firewall&action=Blocked&sourceIp=192.0.2.3&port=443&protocol=tcp");
  assert.equal(events.items.length, 1);
  assert.equal(events.items[0].rule, "primary-rule");
  assert.equal(events.totals[0].count, 1);
  const proxyEvents = await admin.request("/firewall/events?kind=HAProxy&backend=shop&status=503");
  assert.equal(proxyEvents.items[0].backendServer, "app1");
  assert(!JSON.stringify(proxyEvents).includes("proxy-test-secret"));
  const chart = id => admin.request("/overview/charts/" + id + "?hours=1");
  for (const id of ["fw-volume", "fw-actions", "fw-protocols", "fw-interfaces", "fw-directions", "fw-block-heatmap",
    "ids-volume", "ids-protocols", "proxy-volume", "proxy-status", "proxy-p95-trend", "proxy-frontends"]) {
    const result = await chart(id);
    assert(result.rows.length > 0, id + " must contain fixture telemetry");
  }
  assert.deepEqual((await chart("proxy-status")).rows.map(row => [row.label, row.value]), [["4xx", 1], ["5xx", 1]]);
  assert.equal((await chart("proxy-p95-trend")).rows[0].value, 17);
  if (process.env.KOSMOS_COMPOSE_PROJECT) {
    const sql = statement => execFileSync("docker", ["compose", "-p", process.env.KOSMOS_COMPOSE_PROJECT,
      "exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", statement], { stdio: "ignore" });
    sql(`INSERT INTO "FirewallEvents" ("Id", "ReceivedAt", "Firewall", "Kind", "Action", "SourceIp", "DestinationIp", "Interface", "Direction", "Protocol", "Rule")
      SELECT gen_random_uuid(), now(), 'geo-fixture', 'Firewall', 'Blocked', '2001:218::' || to_hex(n), '', '', 'in', 'TCP', 'geo-pagination-test'
      FROM generate_series(1, 501) n`);
    try {
      const first = await admin.request("/traffic-countries?country=JP&page=1");
      const second = await admin.request("/traffic-countries?country=JP&page=2");
      assert.equal(first.totalAddresses, 501);
      assert.equal(first.items.length, 500);
      assert.equal(second.items.length, 1);
      assert(first.items.every(row => row.country === "JP" && row.countrySources.secondarySource));
      const exported = await admin.request("/traffic-countries/export?country=JP", { text: true });
      const addresses = exported.trim().split(/\r?\n/);
      assert.equal(addresses.length, 501);
      assert.equal(new Set(addresses).size, 501);
    } finally {
      sql(`DELETE FROM "FirewallEvents" WHERE "Rule" = 'geo-pagination-test'`);
    }
  }
  console.log("PASS direct OPNsense mutual TLS, IPv4/IPv6 filterlog, EVE framing, source rankings and IP filter");
  console.log("PASS HAProxy status, IPv6 peer, p95, backend filter and request redaction");
  return admin;
}
