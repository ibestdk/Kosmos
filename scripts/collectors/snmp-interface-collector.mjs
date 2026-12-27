#!/usr/bin/env node
// Ready-to-deploy SNMP / Router Per-Interface -> KOSMOS collector (Node 20+/24+, zero external dependencies).
// Reads interface telemetry JSON from SNMP_INPUT_JSON (file path) or stdin and pushes to POST /api/v1/ingest/noc-snapshot.
// Usage:
//   node scripts/collectors/snmp-interface-collector.mjs [--dry-run]

import fs from "node:fs";

const dryRun = process.argv.includes("--dry-run");

function buildPayload(rows) {
  return {
    schemaVersion: 1,
    collector: "interfaces",
    observedAt: new Date().toISOString(),
    items: rows.slice(0, 100).map(r => {
      const errs = Number(r.errors ?? 0) + Number(r.drops ?? 0);
      const status = String(r.operStatus || "up").toLowerCase() !== "up"
        ? "Offline"
        : errs > 0
          ? "Degraded"
          : "Online";
      return {
        externalKey: `${r.device}::${r.ifName}`,
        title: `${r.device} ${r.ifName}`,
        status,
        summary: r.description || `${r.speedMbps ?? "?"} Mbps · VLAN ${r.vlan ?? "—"}`,
        metadata: {
          device: r.device,
          ifName: r.ifName,
          speedMbps: Number(r.speedMbps ?? 0),
          inMbps: Number(r.inMbps ?? 0),
          outMbps: Number(r.outMbps ?? 0),
          errors: errs,
          vlan: r.vlan != null ? String(r.vlan) : "",
        },
      };
    }),
  };
}

async function main() {
  if (dryRun) {
    const payload = buildPayload([
      { device: "core-sw-01", ifName: "xe-0/0/1", operStatus: "up", speedMbps: 10000, inMbps: 842.4, outMbps: 615.1, errors: 0, vlan: "100", description: "HQ Core Uplink" },
      { device: "core-sw-01", ifName: "xe-0/0/2", operStatus: "up", speedMbps: 10000, inMbps: 120.0, outMbps: 95.3, errors: 4, vlan: "200", description: "Branch Fiber" },
    ]);
    console.log(JSON.stringify({ dryRun: true, payloads: [payload] }, null, 2));
    return;
  }

  const { SNMP_INPUT_JSON, KOSMOS_URL, KOSMOS_INGEST_KEY } = process.env;
  if (!SNMP_INPUT_JSON || !KOSMOS_URL || !KOSMOS_INGEST_KEY) {
    throw new Error("Missing required env vars: SNMP_INPUT_JSON, KOSMOS_URL, KOSMOS_INGEST_KEY");
  }

  const rows = JSON.parse(fs.readFileSync(SNMP_INPUT_JSON, "utf8"));
  if (!Array.isArray(rows) || rows.length === 0) throw new Error("SNMP_INPUT_JSON must contain a non-empty JSON array.");

  const payload = buildPayload(rows);
  const res = await fetch(`${KOSMOS_URL.replace(/\/$/, "")}/api/v1/ingest/noc-snapshot`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Ingestion-Key": KOSMOS_INGEST_KEY },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`KOSMOS ingest failed: HTTP ${res.status}`);
  console.log(`Pushed interfaces: ${JSON.stringify(await res.json())}`);
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
