#!/usr/bin/env node
// Ready-to-deploy Proxmox VE -> KOSMOS collector (Node 20+/24+, zero external dependencies).
// Env:
//   PVE_URL          e.g. https://pve.internal:8006
//   PVE_TOKEN_ID     e.g. kosmos@pve!readonly
//   PVE_TOKEN_SECRET API token secret (never logged)
//   KOSMOS_URL       e.g. https://kosmos.example.org
//   KOSMOS_INGEST_KEY 64-hex integration key (X-Ingestion-Key)
// Usage:
//   node scripts/collectors/proxmox-collector.mjs [--dry-run]

const dryRun = process.argv.includes("--dry-run");

async function pveGet(base, tokenHeader, path) {
  const res = await fetch(`${base.replace(/\/$/, "")}/api2/json${path}`, {
    headers: { Authorization: tokenHeader },
  });
  if (!res.ok) throw new Error(`Proxmox ${path} returned HTTP ${res.status}`);
  const body = await res.json();
  return body.data ?? [];
}

function buildPayloads(nodes, vms, storages) {
  const observedAt = new Date().toISOString();
  const payloads = [];

  if (nodes.length) {
    payloads.push({
      schemaVersion: 1,
      collector: "infrastructure",
      category: "virtualization",
      observedAt,
      items: nodes.slice(0, 100).map(n => ({
        externalKey: `pve-node::${n.node}`,
        title: String(n.node),
        status: n.status === "online" ? "Online" : "Degraded",
        summary: `Proxmox node ${n.node} (CPU ${n.cpu != null ? (n.cpu * 100).toFixed(1) : "?"}%, RAM ${n.mem && n.maxmem ? ((n.mem / n.maxmem) * 100).toFixed(1) : "?"}%)`,
        metadata: {
          host: String(n.node),
          cpuCores: n.maxcpu ?? null,
          ramGb: n.maxmem ? Math.round(n.maxmem / 1073741824) : null,
          uptimeSec: n.uptime ?? null,
        },
      })),
    });
  }

  if (vms.length) {
    payloads.push({
      schemaVersion: 1,
      collector: "infrastructure",
      category: "vms",
      observedAt,
      items: vms.slice(0, 100).map(vm => ({
        externalKey: `pve-vm::${vm.node}/${vm.vmid}`,
        title: `${vm.name || `vm-${vm.vmid}`} (${vm.vmid})`,
        status: vm.status === "running" ? "Online" : "Maintenance",
        summary: `${vm.type || "qemu"} on ${vm.node} · ${vm.status}`,
        metadata: {
          host: String(vm.node),
          cpuCores: vm.maxcpu ?? null,
          ramGb: vm.maxmem ? Math.round(vm.maxmem / 1073741824) : null,
        },
      })),
    });
  }

  if (storages.length) {
    payloads.push({
      schemaVersion: 1,
      collector: "infrastructure",
      category: "storage",
      observedAt,
      items: storages.slice(0, 100).map(st => {
        const usedPct = st.total ? Math.round((st.used / st.total) * 100) : 0;
        return {
          externalKey: `pve-storage::${st.node}/${st.storage}`,
          title: `${st.storage} (${st.node})`,
          status: usedPct >= 90 ? "Degraded" : usedPct >= 75 ? "Watch" : "Online",
          summary: `${st.type || "storage"} pool ${usedPct}% used`,
          metadata: {
            poolHealth: st.active ? "HEALTH_OK" : "HEALTH_WARN",
            usedPct,
          },
        };
      }),
    });
  }

  return payloads;
}

async function main() {
  let payloads;
  if (dryRun) {
    payloads = buildPayloads(
      [{ node: "pve-node-01", status: "online", cpu: 0.24, mem: 42949672960, maxmem: 137438953472, maxcpu: 32, uptime: 864000 }],
      [{ node: "pve-node-01", vmid: 101, name: "app-prod-01", type: "qemu", status: "running", maxcpu: 8, maxmem: 17179869184 }],
      [{ node: "pve-node-01", storage: "ceph-rbd", type: "rbd", active: 1, used: 680000000000, total: 1000000000000 }],
    );
    console.log(JSON.stringify({ dryRun: true, payloads }, null, 2));
    return;
  }

  const { PVE_URL, PVE_TOKEN_ID, PVE_TOKEN_SECRET, KOSMOS_URL, KOSMOS_INGEST_KEY } = process.env;
  if (!PVE_URL || !PVE_TOKEN_ID || !PVE_TOKEN_SECRET || !KOSMOS_URL || !KOSMOS_INGEST_KEY) {
    throw new Error("Missing required env vars: PVE_URL, PVE_TOKEN_ID, PVE_TOKEN_SECRET, KOSMOS_URL, KOSMOS_INGEST_KEY");
  }

  const tokenHeader = `PVEAPIToken=${PVE_TOKEN_ID}=${PVE_TOKEN_SECRET}`;
  const nodes = await pveGet(PVE_URL, tokenHeader, "/nodes");
  const vms = [];
  const storages = [];
  for (const n of nodes) {
    if (n.status !== "online") continue;
    const [qemu, lxc, st] = await Promise.all([
      pveGet(PVE_URL, tokenHeader, `/nodes/${encodeURIComponent(n.node)}/qemu`).catch(() => []),
      pveGet(PVE_URL, tokenHeader, `/nodes/${encodeURIComponent(n.node)}/lxc`).catch(() => []),
      pveGet(PVE_URL, tokenHeader, `/nodes/${encodeURIComponent(n.node)}/storage`).catch(() => []),
    ]);
    for (const q of qemu) vms.push({ ...q, node: n.node, type: "qemu" });
    for (const l of lxc) vms.push({ ...l, node: n.node, type: "lxc" });
    for (const s of st) storages.push({ ...s, node: n.node });
  }

  payloads = buildPayloads(nodes, vms, storages);
  for (const payload of payloads) {
    const res = await fetch(`${KOSMOS_URL.replace(/\/$/, "")}/api/v1/ingest/noc-snapshot`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ingestion-Key": KOSMOS_INGEST_KEY },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`KOSMOS ingest failed (${payload.category}): HTTP ${res.status}`);
    console.log(`Pushed ${payload.category}: ${JSON.stringify(await res.json())}`);
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
