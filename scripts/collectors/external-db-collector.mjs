#!/usr/bin/env node
// Ready-to-deploy External Database TCP Reachability & Latency -> KOSMOS collector (Node 20+/24+).
// Env:
//   DB_TARGETS_JSON   JSON array e.g. [{"name":"Orders PG","engine":"PostgreSQL","host":"10.0.1.5","port":5432}]
//   KOSMOS_URL        e.g. https://kosmos.example.org
//   KOSMOS_INGEST_KEY 64-hex integration key
// Usage:
//   node scripts/collectors/external-db-collector.mjs [--dry-run]

import net from "node:net";

const dryRun = process.argv.includes("--dry-run");

function tcpProbe(host, port, timeoutMs = 4000) {
  return new Promise(resolve => {
    const start = performance.now();
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (ok, error = "") => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({ ok, latencyMs: Number((performance.now() - start).toFixed(1)), error });
    };
    socket.setTimeout(timeoutMs, () => finish(false, "TCP timeout"));
    socket.once("connect", () => finish(true));
    socket.once("error", err => finish(false, err.message));
  });
}

async function main() {
  if (dryRun) {
    const payload = {
      schemaVersion: 1,
      collector: "databases",
      observedAt: new Date().toISOString(),
      items: [
        {
          externalKey: "pg-orders-01:5432",
          title: "Orders PostgreSQL Primary",
          status: "Healthy",
          summary: "TCP reachable in 2.4ms",
          metadata: { engine: "PostgreSQL", latencyMs: 2.4, activeConnections: 48, maxConnections: 200, replicationLagSec: 0.2, diskUsedPct: 61 },
        },
      ],
    };
    console.log(JSON.stringify({ dryRun: true, payloads: [payload] }, null, 2));
    return;
  }

  const { DB_TARGETS_JSON, KOSMOS_URL, KOSMOS_INGEST_KEY } = process.env;
  if (!DB_TARGETS_JSON || !KOSMOS_URL || !KOSMOS_INGEST_KEY) {
    throw new Error("Missing required env vars: DB_TARGETS_JSON, KOSMOS_URL, KOSMOS_INGEST_KEY");
  }

  const targets = JSON.parse(DB_TARGETS_JSON);
  if (!Array.isArray(targets) || targets.length === 0) throw new Error("DB_TARGETS_JSON must be a non-empty JSON array.");

  const items = [];
  for (const t of targets.slice(0, 100)) {
    const probe = await tcpProbe(t.host, Number(t.port));
    items.push({
      externalKey: `${t.host}:${t.port}`,
      title: String(t.name || `${t.host}:${t.port}`),
      status: probe.ok ? "Healthy" : "Offline",
      summary: probe.ok ? `TCP reachable in ${probe.latencyMs}ms` : `Unreachable: ${probe.error}`,
      metadata: {
        engine: String(t.engine || "Database"),
        latencyMs: probe.latencyMs,
      },
    });
  }

  const payload = { schemaVersion: 1, collector: "databases", observedAt: new Date().toISOString(), items };
  const res = await fetch(`${KOSMOS_URL.replace(/\/$/, "")}/api/v1/ingest/noc-snapshot`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Ingestion-Key": KOSMOS_INGEST_KEY },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`KOSMOS ingest failed: HTTP ${res.status}`);
  console.log(`Pushed databases: ${JSON.stringify(await res.json())}`);
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
