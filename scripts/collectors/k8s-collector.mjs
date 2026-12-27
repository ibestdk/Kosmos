#!/usr/bin/env node
// Ready-to-deploy Kubernetes -> KOSMOS read-only collector (Node 20+/24+, zero external dependencies).
// Env:
//   K8S_API_URL       e.g. https://kubernetes.default.svc
//   K8S_TOKEN         Bearer token (read-only ServiceAccount; never logged)
//   K8S_CLUSTER       Cluster label e.g. k8s-prod-bkk
//   KOSMOS_URL        e.g. https://kosmos.example.org
//   KOSMOS_INGEST_KEY 64-hex integration key
// Usage:
//   node scripts/collectors/k8s-collector.mjs [--dry-run]

const dryRun = process.argv.includes("--dry-run");

async function k8sGet(base, token, path) {
  const res = await fetch(`${base.replace(/\/$/, "")}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Kubernetes ${path} returned HTTP ${res.status}`);
  const body = await res.json();
  return body.items ?? [];
}

function buildPayloads(cluster, nodes, pods, pvcs) {
  const observedAt = new Date().toISOString();
  const payloads = [];

  if (nodes.length) {
    payloads.push({
      schemaVersion: 1,
      collector: "containers",
      category: "nodes",
      observedAt,
      items: nodes.slice(0, 100).map(n => {
        const ready = (n.status?.conditions ?? []).some(c => c.type === "Ready" && c.status === "True");
        return {
          externalKey: `${cluster}::node/${n.metadata?.name}`,
          title: String(n.metadata?.name ?? "node"),
          status: ready ? "Healthy" : "Degraded",
          summary: `Kubelet ${n.status?.nodeInfo?.kubeletVersion ?? "unknown"} · ${ready ? "Ready" : "NotReady"}`,
          metadata: { cluster },
        };
      }),
    });
  }

  if (pods.length) {
    payloads.push({
      schemaVersion: 1,
      collector: "containers",
      category: "workloads",
      observedAt,
      items: pods.slice(0, 100).map(p => {
        const ns = p.metadata?.namespace ?? "default";
        const name = p.metadata?.name ?? "pod";
        const statuses = p.status?.containerStatuses ?? [];
        const restarts = statuses.reduce((s, c) => s + (c.restartCount ?? 0), 0);
        const readyCount = statuses.filter(c => c.ready).length;
        const waitingReason = statuses.map(c => c.state?.waiting?.reason).find(Boolean);
        const degraded = p.status?.phase !== "Running" || readyCount < statuses.length || Boolean(waitingReason) || restarts >= 3;
        return {
          externalKey: `${cluster}::pod/${ns}/${name}`,
          title: `${ns}/${name}`,
          status: degraded ? "Degraded" : "Healthy",
          summary: waitingReason ? `${p.status?.phase} (${waitingReason})` : `${p.status?.phase} · ${readyCount}/${statuses.length} ready`,
          metadata: { cluster, replicas: `${readyCount}/${statuses.length}`, restarts },
        };
      }),
    });
  }

  if (pvcs.length) {
    payloads.push({
      schemaVersion: 1,
      collector: "containers",
      category: "volumes",
      observedAt,
      items: pvcs.slice(0, 100).map(v => {
        const ns = v.metadata?.namespace ?? "default";
        const name = v.metadata?.name ?? "pvc";
        const bound = v.status?.phase === "Bound";
        return {
          externalKey: `${cluster}::pvc/${ns}/${name}`,
          title: `${ns}/${name}`,
          status: bound ? "Healthy" : "Degraded",
          summary: `${v.spec?.storageClassName ?? "default"} · ${v.status?.capacity?.storage ?? "unknown"} (${v.status?.phase})`,
          metadata: { storageClass: v.spec?.storageClassName ?? "default", usedPct: v.status?.usedPct ?? null },
        };
      }),
    });
  }

  return payloads;
}

async function main() {
  const cluster = process.env.K8S_CLUSTER || "k8s-fixture";
  let payloads;
  if (dryRun) {
    payloads = buildPayloads(
      cluster,
      [{ metadata: { name: "worker-01" }, status: { conditions: [{ type: "Ready", status: "True" }], nodeInfo: { kubeletVersion: "v1.31.2" } } }],
      [{ metadata: { namespace: "prod", name: "checkout-api-0" }, status: { phase: "Running", containerStatuses: [{ ready: true, restartCount: 0 }] } }],
      [{ metadata: { namespace: "prod", name: "pg-data-0" }, spec: { storageClassName: "ceph-block" }, status: { phase: "Bound", capacity: { storage: "200Gi" }, usedPct: 62 } }],
    );
    console.log(JSON.stringify({ dryRun: true, payloads }, null, 2));
    return;
  }

  const { K8S_API_URL, K8S_TOKEN, KOSMOS_URL, KOSMOS_INGEST_KEY } = process.env;
  if (!K8S_API_URL || !K8S_TOKEN || !KOSMOS_URL || !KOSMOS_INGEST_KEY) {
    throw new Error("Missing required env vars: K8S_API_URL, K8S_TOKEN, KOSMOS_URL, KOSMOS_INGEST_KEY");
  }

  const [nodes, pods, pvcs] = await Promise.all([
    k8sGet(K8S_API_URL, K8S_TOKEN, "/api/v1/nodes"),
    k8sGet(K8S_API_URL, K8S_TOKEN, "/api/v1/pods?limit=100"),
    k8sGet(K8S_API_URL, K8S_TOKEN, "/api/v1/persistentvolumeclaims?limit=100"),
  ]);

  payloads = buildPayloads(cluster, nodes, pods, pvcs);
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
