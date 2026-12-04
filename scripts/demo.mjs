import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "./client.mjs";

if (!process.argv.includes("--seed") && !process.argv.includes("--reset")) throw new Error("Use --seed or --reset");
const client = new Client(process.env.KOSMOS_URL || "http://localhost:8080");
const { KOSMOS_ADMIN_USERNAME: user, KOSMOS_ADMIN_PASSWORD: password } = process.env;
if (!user || !password) throw new Error("Set KOSMOS_ADMIN_USERNAME and KOSMOS_ADMIN_PASSWORD for this command.");
await client.login(user, password, "Kosmos demo simulator");
if (process.argv.includes("--reset")) {
  await client.request("/demo", { method: "DELETE", expected: 204 });
  console.log("Removed demo records.");
  process.exit(0);
}
const id = "demo-" + randomUUID().slice(0, 8);
await client.request("/sites", { method: "POST", body: { name: id, environment: "Demo" }, expected: 204 });
const entries = {};
for (const source of ["zabbix", "wazuh"]) {
  const instance = id + "-" + source;
  const result = await client.request("/integrations", { method: "POST",
    body: { name: "Demo " + source, source, instance, site: id, demo: true } });
  entries[source] = { instance, key: result.key };
}

async function send(route, source, file, suffix, time, changes = {}, duplicate = false) {
  const sample = JSON.parse(await readFile(new URL("../examples/" + file + ".json", import.meta.url), "utf8"));
  const body = { ...sample, ...changes, sourceInstance: entries[source].instance, externalEventId: id + "-" + suffix,
    occurredAt: new Date(Date.now() + time * 1000).toISOString() };
  const result = await client.request("/ingest/" + route, { method: "POST", body, key: entries[source].key, expected: 202 });
  if (duplicate) {
    const repeat = await client.request("/ingest/" + route, { method: "POST", body, key: entries[source].key });
    if (!repeat.duplicate || repeat.deliveryId !== result.deliveryId) throw new Error("Delivery deduplication failed.");
  }
}
const group = { id: "demo-pve-01", name: "pve-bkk-01", group: "Proxmox" };
await send("zabbix", "zabbix", "zabbix-problem", "problem", -240, {}, true);
await send("zabbix", "zabbix", "zabbix-problem", "repeat", -180);
await send("zabbix", "zabbix", "zabbix-recovery", "recovery", -90);
await send("zabbix", "zabbix", "zabbix-problem", "late", -210);
await send("zabbix", "zabbix", "zabbix-problem", "active", -45, { asset: { id: "demo-fw-01", name: "fw-bkk-01", group: "OPNsense" },
  title: "OPNsense WAN gateway packet loss", correlationKey: id + "-fw-gateway" });
const assets = [
  { asset: group, status: "Healthy", time: -45 },
  { asset: { id: "demo-fw-01", name: "fw-bkk-01", group: "OPNsense" }, status: "Problem", time: -41 },
  { asset: { id: "demo-sw-01", name: "sw-bkk-core-01", group: "Cisco" }, status: "Healthy", time: -3600 },
  { asset: { id: "demo-win-01", name: "win-srv-01", group: "Windows" }, status: "Unknown", time: -32 },
];
for (const [i, item] of assets.entries()) {
  await send("heartbeat", "zabbix", "heartbeat", "heartbeat-" + i, item.time, { asset: item.asset, status: item.status });
  await send("metrics", "zabbix", "metrics", "metrics-" + i, item.time, { asset: item.asset });
}
await send("wazuh", "wazuh", "wazuh-alert", "ssh1", -100);
await send("wazuh", "wazuh", "wazuh-alert", "ssh2", -50);
console.log(`Demo events accepted for site ${id}.`);
