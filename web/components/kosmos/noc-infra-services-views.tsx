"use client";

import { useState } from "react";
import { Play, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, request, useRead, type Asset, type Page } from "./api";
import { Fields, Panel, Pill, State } from "./shared";
import type { ViewProps } from "./views";
import { NocRecordsPanel, statusTone, type NocRecordItem } from "./noc-records-panel";
import { NocMarkdown } from "./noc-markdown";
import { NocConnectorCard } from "./noc-connector-card";
import { NocDiagnosticsWorkbench } from "./noc-diagnostics-workbench";
import { cubicPath, FlowCanvas, FlowCard, flowColor, FlowEdge } from "./noc-flow-kit";

type DbHealthResponse = {
  status: string;
  engine: string;
  pingMs: number;
  checkedAt: string;
  lastRestore?: string | null;
  tables: {
    assets: number;
    metrics: number;
    alerts: number;
    incidents: number;
    services: number;
    deliveriesQueued: number;
    deliveriesFailed: number;
    firewallEvents: number;
    trafficTraces: number;
    applicationTraces: number;
    nocRecords: number;
  };
};

type CapacityResponse = {
  hours: number;
  methodology: string;
  summary: { totalAssets: number; critical: number; watch: number; normal: number; noTelemetry: number };
  items: {
    id: string;
    name: string;
    site: string;
    environment: string;
    group?: string | null;
    status: string;
    pressure: string;
    sampleCount: number;
    avgCpu?: number | null;
    maxCpu?: number | null;
    avgRam?: number | null;
    maxRam?: number | null;
    avgDisk?: number | null;
    maxDisk?: number | null;
  }[];
};

type TrafficTraceList = {
  traces: { id: string; requestId: string; host: string; router: string; service: string; backendAddress: string; status: number; durationMs: number; receivedAt: string }[];
};

const pct = (v?: number | null) => (v == null ? "—" : `${v.toFixed(1)}%`);

export function NocServicesExtraView({ query, navigate, revision, user, title }: ViewProps) {
  const section = query.section || "database";
  const canOperate = user.role !== "Viewer";
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [dnsNotice, setDnsNotice] = useState("");
  const [dnsRev, setDnsRev] = useState(0);
  const dbHealth = useRead<DbHealthResponse>(section === "database" && canOperate ? "/noc/database-health" : null, revision);
  const externalDbs = useRead<NocRecordItem[]>(section === "database" && canOperate ? "/noc/records/external-db" : null, revision);

  if (section === "database") {
    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "Database Monitoring"}</h1>
            <p>Live PostgreSQL connectivity, ping latency, table row volumes, delivery queue health, and restore posture.</p>
          </div>
          <div className="actions">
            {canOperate && (
              <Button type="button" size="sm" variant="outline" onClick={() => navigate("noc-backup", { section: "restore" })}>
                Restore Verification
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={dbHealth.refresh}>
              <RefreshCw size={14} aria-hidden="true" />
              Refresh
            </Button>
          </div>
        </div>

        {!canOperate ? (
          <State error="Operator access required for live database diagnostics." />
        ) : !dbHealth.value ? (
          <State error={dbHealth.error} retry={dbHealth.refresh}>Checking PostgreSQL health…</State>
        ) : (
          <>
            <div className="health-grid" aria-label="Database health summary">
              <div><span>Engine status</span><strong>{dbHealth.value.status}</strong><small>{dbHealth.value.engine}</small></div>
              <div><span>Ping latency</span><strong>{dbHealth.value.pingMs} ms</strong><small>{date(dbHealth.value.checkedAt)}</small></div>
              <div><span>Deliveries queued / failed</span><strong>{dbHealth.value.tables.deliveriesQueued} / {dbHealth.value.tables.deliveriesFailed}</strong></div>
              <div><span>Last verified restore</span><strong>{dbHealth.value.lastRestore ? date(dbHealth.value.lastRestore) : "None"}</strong></div>
            </div>
            <Panel title="Live Database & Ingestion Data Pipeline">
              {(() => {
                const ext = (externalDbs.value ?? []).slice(0, 4);
                const rightCount = Math.max(1, ext.length + 1);
                const dbH = Math.max(300, 48 + rightCount * 62 + Math.max(0, rightCount - 1) * 14 + 24);
                const inner = dbH - 72;
                const midY = 48 + inner / 2;
                const queueStatus = dbHealth.value.tables.deliveriesFailed > 0 ? "Degraded" : dbHealth.value.tables.deliveriesQueued > 20 ? "Warning" : "Healthy";
                const pgStatus = dbHealth.value.status === "Healthy" ? "Healthy" : "Degraded";
                const rightNodes = [
                  ...ext.map(e => ({
                    id: e.id,
                    title: e.title,
                    sub: `${String(e.metadata?.engine || "External DB")} · ${e.metadata?.latencyMs != null ? `${String(e.metadata.latencyMs)}ms` : e.status}`,
                    badge: "DB",
                    status: e.status,
                    accent: "#a78bfa",
                    onClick: undefined as (() => void) | undefined,
                  })),
                  {
                    id: "restore-drill",
                    title: "Restore Verification",
                    sub: dbHealth.value.lastRestore ? `Verified ${date(dbHealth.value.lastRestore)}` : "No drill recorded yet",
                    badge: "DR",
                    status: dbHealth.value.lastRestore ? "Healthy" : "Warning",
                    accent: "#34d399",
                    onClick: () => navigate("noc-backup", { section: "restore" }),
                  },
                ];
                return (
                  <FlowCanvas
                    ariaLabel="Animated database and ingestion pipeline flow"
                    width={980}
                    height={dbH}
                    idPrefix="noc-db"
                    stages={[
                      { x: 112, label: "INGESTION QUEUE" },
                      { x: 468, label: "POSTGRESQL CORE" },
                      { x: 830, label: "EXTERNAL DB & RECOVERY" },
                    ]}
                  >
                    <FlowEdge
                      d={cubicPath(214, midY, 354, midY)}
                      color={flowColor(queueStatus, "#38bdf8")}
                      glowId="noc-db-glow"
                      active
                      dur="1.8s"
                      label={`${dbHealth.value.pingMs} ms`}
                      midX={284}
                      midY={midY}
                    />
                    {rightNodes.map((rn, idx) => {
                      const total = rightNodes.length * 62 + Math.max(0, rightNodes.length - 1) * 14;
                      const y = 48 + (inner - total) / 2 + idx * 76;
                      const cy = y + 31;
                      const col = flowColor(rn.status, rn.accent);
                      return (
                        <g key={rn.id}>
                          <FlowEdge d={cubicPath(582, midY, 706, cy)} color={col} glowId="noc-db-glow" active={rn.status !== "Warning"} dur="2.3s" />
                          <FlowCard
                            x={706}
                            y={y}
                            w={250}
                            h={62}
                            title={rn.title}
                            subtitle={rn.sub}
                            badge={rn.badge}
                            accent={rn.accent}
                            statusColor={col}
                            glowId="noc-db-glow"
                            pulse={rn.status === "Degraded" || rn.status === "Offline"}
                            onClick={rn.onClick}
                          />
                        </g>
                      );
                    })}
                    <FlowCard
                      x={24}
                      y={midY - 46}
                      w={190}
                      h={92}
                      title="Delivery Queue"
                      subtitle={`${dbHealth.value.tables.deliveriesQueued} queued`}
                      metric={`${dbHealth.value.tables.deliveriesFailed} failed`}
                      badge="MQ"
                      accent="#38bdf8"
                      statusColor={flowColor(queueStatus, "#38bdf8")}
                      glowId="noc-db-glow"
                      pulse={queueStatus === "Degraded"}
                      onClick={() => navigate("noc-automation", { section: "history" })}
                    />
                    <FlowCard
                      x={354}
                      y={midY - 52}
                      w={228}
                      h={104}
                      title="PostgreSQL Core"
                      subtitle={`${dbHealth.value.pingMs} ms ping · ${dbHealth.value.status}`}
                      metric={`${dbHealth.value.tables.metrics.toLocaleString()} metrics · ${dbHealth.value.tables.alerts.toLocaleString()} alerts`}
                      badge="PG"
                      accent="#2dd4bf"
                      statusColor={flowColor(pgStatus, "#2dd4bf")}
                      glowId="noc-db-glow"
                      pulse
                    />
                  </FlowCanvas>
                );
              })()}
            </Panel>
            <Panel title="PostgreSQL table row counts">
              <Fields
                entries={[
                  ["Assets", dbHealth.value.tables.assets.toLocaleString()],
                  ["Metric samples", dbHealth.value.tables.metrics.toLocaleString()],
                  ["Alerts", dbHealth.value.tables.alerts.toLocaleString()],
                  ["Incidents", dbHealth.value.tables.incidents.toLocaleString()],
                  ["Monitored services", dbHealth.value.tables.services.toLocaleString()],
                  ["Firewall events", dbHealth.value.tables.firewallEvents.toLocaleString()],
                  ["Traffic traces", dbHealth.value.tables.trafficTraces.toLocaleString()],
                  ["Application traces", dbHealth.value.tables.applicationTraces.toLocaleString()],
                  ["NOC registry records", dbHealth.value.tables.nocRecords.toLocaleString()],
                ]}
              />
            </Panel>
            {externalDbs.value && externalDbs.value.length > 0 && (
              <Panel title={`External database health snapshots (${externalDbs.value.length})`}>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Database</th>
                        <th scope="col">Engine</th>
                        <th scope="col">Status</th>
                        <th scope="col">Latency</th>
                        <th scope="col">Connections</th>
                        <th scope="col">Replication Lag</th>
                        <th scope="col">Disk Used</th>
                      </tr>
                    </thead>
                    <tbody>
                      {externalDbs.value.map(db => {
                        const m = db.metadata ?? {};
                        const active = Number(m.activeConnections ?? 0);
                        const max = Number(m.maxConnections ?? 0);
                        const connPct = max > 0 ? Math.min(100, (active / max) * 100) : null;
                        return (
                          <tr key={db.id}>
                            <td><strong>{db.title}</strong><div className="muted">{db.site || "Global"}</div></td>
                            <td>{String(m.engine || "—")}</td>
                            <td><Pill tone={statusTone(db.status)}>{db.status}</Pill></td>
                            <td>{m.latencyMs != null ? `${String(m.latencyMs)} ms` : "—"}</td>
                            <td>
                              {max > 0 ? (
                                <div className="noc-meter-wrap">
                                  <span>{active}/{max}</span>
                                  <div className="noc-meter"><span style={{ width: `${connPct}%` }} data-tone={connPct != null && connPct >= 85 ? "high" : "healthy"} /></div>
                                </div>
                              ) : "—"}
                            </td>
                            <td>{m.replicationLagSec != null ? `${String(m.replicationLagSec)} s` : "—"}</td>
                            <td>{m.diskUsedPct != null ? `${String(m.diskUsedPct)}%` : "—"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Panel>
            )}
            <NocRecordsPanel
              domain="external-db"
              title="Managed external databases"
              description="Register external PostgreSQL, MySQL, Redis, or MongoDB instances or push live collector snapshots via POST /api/v1/ingest/noc-snapshot (collector: databases)."
              user={user}
              revision={revision}
              statusOptions={["Healthy", "Watch", "Degraded", "Offline"]}
              referenceLabel="Host / Instance Key"
              referencePlaceholder="e.g. pg-orders-01:5432"
              extraFields={[
                { key: "engine", label: "Engine", placeholder: "PostgreSQL / MySQL / Redis" },
                { key: "latencyMs", label: "Latency (ms)", placeholder: "e.g. 3.2", type: "number" },
                { key: "activeConnections", label: "Active Conns", placeholder: "e.g. 42", type: "number" },
                { key: "maxConnections", label: "Max Conns", placeholder: "e.g. 200", type: "number" },
                { key: "replicationLagSec", label: "Repl Lag (s)", placeholder: "e.g. 0.4", type: "number" },
                { key: "diskUsedPct", label: "Disk Used %", placeholder: "e.g. 64", type: "number" },
              ]}
              emptyMessage="No external databases registered yet."
            />
          </>
        )}
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || "DNS Monitoring"}</h1>
          <p>Track authoritative zones, resolvers, DNS record checks, and latency expectations across sites.</p>
        </div>
        {canOperate && (
          <div className="actions">
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("operations", { tab: "Service health", display: "uptime" })}>
              Uptime &amp; SSL Overview
            </Button>
          </div>
        )}
      </div>
      {dnsNotice && <p className="muted" role="status">{dnsNotice}</p>}
      <NocDiagnosticsWorkbench user={user} revision={revision} defaultMode="dns" />
      <NocRecordsPanel
        domain="dns-probe"
        title="DNS resolvers & zone checks"
        description="Register authoritative DNS zones and run live resolution checks measuring latency and expected IP compliance."
        user={user}
        revision={revision + dnsRev}
        statusOptions={["Healthy", "Degraded", "Paused"]}
        referenceLabel="Zone / Resolver"
        referencePlaceholder="e.g. api.example.org"
        extraFields={[
          { key: "hostname", label: "Hostname", placeholder: "e.g. api.example.org" },
          { key: "expectedIp", label: "Expected IP", placeholder: "Optional expected IPv4/IPv6" },
          { key: "latencyMs", label: "Last Latency (ms)", placeholder: "Auto-filled on check", type: "number" },
          { key: "resolvedIps", label: "Resolved IPs", placeholder: "Auto-filled on check" },
        ]}
        extraAction={canOperate ? (item => (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={checkingId === item.id}
            onClick={async () => {
              setCheckingId(item.id);
              setDnsNotice("");
              try {
                const res = await request<{ hostname: string; latencyMs: number; matched: boolean; resolvedIps: string[]; error?: string }>(`/noc/dns/${item.id}/check`, "POST");
                setDnsNotice(`${res.hostname}: ${res.matched ? "Healthy" : "Degraded"} (${res.latencyMs}ms · ${res.resolvedIps.join(", ") || res.error || "no records"})`);
                setDnsRev(x => x + 1);
              } catch (e) {
                setDnsNotice(e instanceof Error ? e.message : "DNS check failed.");
              } finally {
                setCheckingId(null);
              }
            }}
          >
            <Play size={11} aria-hidden="true" />
            {checkingId === item.id ? "Checking…" : "Check now"}
          </Button>
        )) : undefined}
        emptyMessage="No DNS monitoring checks registered yet."
      />
    </div>
  );
}

const INFRA_META: Record<string, { label: string; desc: string; refLabel: string; refPlaceholder: string }> = {
  physical: { label: "Physical Servers", desc: "Bare-metal hosts, BMC/iDRAC/iLO management, and real Zabbix hardware telemetry.", refLabel: "Serial / BMC IP", refPlaceholder: "e.g. SRV-01 · 10.0.10.21" },
  virtualization: { label: "Virtualization", desc: "Proxmox VE clusters, hypervisor hosts, quorum posture, and compute utilization.", refLabel: "Cluster / Hypervisor", refPlaceholder: "e.g. pve-cluster-01 · Proxmox 8.x" },
  vms: { label: "Virtual Machines", desc: "Guest VM inventory correlated with live CPU, RAM, and disk utilization.", refLabel: "VMID / Host", refPlaceholder: "e.g. VM 104 @ pve-node-02" },
  os: { label: "Operating Systems", desc: "OS distribution, kernel patch compliance, and managed host inventory.", refLabel: "OS / Kernel", refPlaceholder: "e.g. Ubuntu 24.04 LTS · 6.8" },
  storage: { label: "Storage & Ceph", desc: "Ceph pools, ZFS arrays, NAS volumes, and disk saturation telemetry.", refLabel: "Pool / Array", refPlaceholder: "e.g. ceph-rbd-prod · 72% used" },
  power: { label: "Power & Environment", desc: "UPS load, PDU circuits, rack temperature, and environmental sensors.", refLabel: "PDU / UPS ID", refPlaceholder: "e.g. UPS-A1 · Rack R04" },
};

export function NocInfrastructureView({ query, navigate, revision, user, title }: ViewProps) {
  const section = query.section || "physical";
  const meta = INFRA_META[section] ?? INFRA_META.physical;
  const capacity = useRead<CapacityResponse>("/noc/capacity?hours=24", revision);

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || meta.label}</h1>
          <p>{meta.desc}</p>
        </div>
        <div className="actions">
          <Button type="button" size="sm" variant="outline" onClick={() => navigate("noc")}>
            Asset Inventory
          </Button>
        </div>
      </div>

      {capacity.value && (
        <Panel title="Live host utilization telemetry (last 24h)">
          {!capacity.value.items.length ? (
            <State>No monitored host metrics received in the last 24 hours.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Host</th>
                    <th scope="col">Site</th>
                    <th scope="col">Pressure</th>
                    <th scope="col">Avg / Max CPU</th>
                    <th scope="col">Avg / Max RAM</th>
                    <th scope="col">Max Disk</th>
                  </tr>
                </thead>
                <tbody>
                  {capacity.value.items.slice(0, 20).map(item => (
                    <tr key={item.id}>
                      <td>
                        <button type="button" className="link-button" onClick={() => navigate("asset", { id: item.id })}>
                          {item.name}
                        </button>
                      </td>
                      <td>{item.site}</td>
                      <td><Pill tone={statusTone(item.pressure)}>{item.pressure}</Pill></td>
                      <td>{pct(item.avgCpu)} / {pct(item.maxCpu)}</td>
                      <td>{pct(item.avgRam)} / {pct(item.maxRam)}</td>
                      <td>{pct(item.maxDisk)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      <NocConnectorCard kind="proxmox" user={user} revision={revision} />

      <NocRecordsPanel
        domain="infra-item"
        categoryTag={section}
        title={`${meta.label} registry`}
        description="Structured infrastructure inventory persisted in PostgreSQL alongside live Zabbix host metrics and POST /api/v1/ingest/noc-snapshot (collector: infrastructure)."
        user={user}
        revision={revision}
        statusOptions={["Online", "Watch", "Degraded", "Maintenance", "Decommissioned"]}
        referenceLabel={meta.refLabel}
        referencePlaceholder={meta.refPlaceholder}
        extraFields={section === "storage" ? [
          { key: "poolHealth", label: "Pool Health", placeholder: "HEALTH_OK / HEALTH_WARN" },
          { key: "usedPct", label: "Used %", placeholder: "0-100", type: "number" },
          { key: "iops", label: "IOPS", placeholder: "e.g. 4200", type: "number" },
        ] : section === "power" ? [
          { key: "tempC", label: "Temp (°C)", placeholder: "e.g. 26", type: "number" },
          { key: "powerWatts", label: "Load (W)", placeholder: "e.g. 1450", type: "number" },
          { key: "batteryPct", label: "UPS Battery %", placeholder: "0-100", type: "number" },
        ] : [
          { key: "host", label: "Hypervisor / Host", placeholder: "e.g. pve-node-01" },
          { key: "cpuCores", label: "vCPU / Cores", placeholder: "e.g. 16", type: "number" },
          { key: "ramGb", label: "RAM (GB)", placeholder: "e.g. 64", type: "number" },
        ]}
        emptyMessage={`No ${meta.label.toLowerCase()} records registered yet.`}
      />
      <details>
        <summary>Collector push example (Proxmox / Ceph / IPMI → Kosmos)</summary>
        <NocMarkdown text={`\`\`\`bash\ncurl -X POST https://<kosmos>/api/v1/ingest/noc-snapshot \\\n  -H "X-Ingestion-Key: <64-hex-key>" -H "Content-Type: application/json" \\\n  -d '{"schemaVersion":1,"collector":"infrastructure","category":"${section}","items":[{"externalKey":"pve-node-01","title":"pve-node-01","status":"Online","metadata":{"host":"pve-cluster-01","cpuCores":32,"ramGb":128}}]}'\n\`\`\``} />
      </details>
    </div>
  );
}

const CONTAINER_META: Record<string, { label: string; desc: string; refLabel: string; refPlaceholder: string }> = {
  clusters: { label: "Cluster Overview", desc: "Kubernetes and Docker cluster inventory, API endpoints, and health posture.", refLabel: "Cluster / Version", refPlaceholder: "e.g. k8s-prod-bkk · v1.31" },
  nodes: { label: "Nodes", desc: "Container worker and control-plane nodes mapped to infrastructure assets.", refLabel: "Node / Role", refPlaceholder: "e.g. worker-01 · Ready" },
  namespaces: { label: "Namespaces", desc: "Namespace ownership, resource quotas, and environment isolation.", refLabel: "Cluster / Namespace", refPlaceholder: "e.g. k8s-prod / payments" },
  workloads: { label: "Workloads & Pods", desc: "Deployments, StatefulSets, DaemonSets, and replica health tracking.", refLabel: "Namespace / Workload", refPlaceholder: "e.g. prod/checkout-api (3/3)" },
  ingress: { label: "Ingress & Services", desc: "Live Traefik ingress routes correlated with backend container services.", refLabel: "Host / Router", refPlaceholder: "e.g. app.example.org -> web@docker" },
  volumes: { label: "Persistent Volumes", desc: "PVC/PV capacity, storage class, and backup policy coverage.", refLabel: "StorageClass / Size", refPlaceholder: "e.g. ceph-block · 500Gi" },
};

export function NocContainersView({ query, navigate, revision, user, title }: ViewProps) {
  const section = query.section || "clusters";
  const meta = CONTAINER_META[section] ?? CONTAINER_META.clusters;
  const canOperate = user.role !== "Viewer";
  const traces = useRead<TrafficTraceList>(section === "ingress" && canOperate ? "/traffic-trace" : null, revision);
  const assets = useRead<Page<Asset>>(section === "nodes" || section === "clusters" ? "/assets" : null, revision);
  const containerRecords = useRead<NocRecordItem[]>(
    section === "clusters" || section === "workloads" || section === "volumes" ? "/noc/records/container-item" : null,
    revision,
  );
  const crashWorkloads = (containerRecords.value ?? []).filter(r =>
    (r.metadata?.category === "workloads" || !r.metadata?.category)
    && (r.status === "Degraded" || Number(r.metadata?.restarts ?? 0) >= 3));
  const pvcItems = (containerRecords.value ?? []).filter(r => r.metadata?.category === "volumes" && r.metadata?.usedPct != null);
  const k8sNodes = (containerRecords.value ?? []).filter(r => r.metadata?.category === "nodes");
  const k8sWorkloads = (containerRecords.value ?? []).filter(r => r.metadata?.category === "workloads" || !r.metadata?.category);
  const k8sIngress = (containerRecords.value ?? []).filter(r => r.metadata?.category === "ingress");

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || meta.label}</h1>
          <p>{meta.desc}</p>
        </div>
        {canOperate && (
          <div className="actions">
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("traffic-trace")}>
              Traffic Trace
            </Button>
          </div>
        )}
      </div>

      {(section === "clusters" || section === "workloads") && (
        <Panel title="Animated K3s / Container Mesh Flow">
          {(() => {
            const topWorkloads = k8sWorkloads.slice(0, 4);
            const rowCount = Math.max(2, topWorkloads.length);
            const cH = Math.max(300, 48 + rowCount * 62 + Math.max(0, rowCount - 1) * 14 + 24);
            const inner = cH - 72;
            const midY = 48 + inner / 2;
            const nodeCount = k8sNodes.length || (assets.value?.items.length ?? 0);
            const pvcCount = pvcItems.length;
            return (
              <FlowCanvas
                ariaLabel="Animated Kubernetes and container mesh flow"
                width={980}
                height={cH}
                idPrefix="noc-k8s"
                stages={[
                  { x: 112, label: "INGRESS CONTROLLER" },
                  { x: 468, label: "CLUSTER NODES" },
                  { x: 830, label: "WORKLOADS & STORAGE" },
                ]}
              >
                <FlowEdge
                  d={cubicPath(214, midY, 354, midY)}
                  color="#22d3ee"
                  glowId="noc-k8s-glow"
                  active={k8sIngress.length > 0 || topWorkloads.length > 0}
                  dur="2.0s"
                  label={`${k8sIngress.length} ingress`}
                  midX={284}
                  midY={midY}
                />
                {topWorkloads.length === 0 ? (
                  <>
                    <FlowEdge d={cubicPath(582, midY, 706, midY)} color="#64748b" glowId="noc-k8s-glow" active={false} dur="3.8s" />
                    <FlowCard
                      x={706}
                      y={midY - 31}
                      w={250}
                      h={62}
                      title="Workloads & PVCs"
                      subtitle={`${pvcCount} volumes · push k8s-collector`}
                      badge="PD"
                      accent="#a78bfa"
                      statusColor="#64748b"
                      glowId="noc-k8s-glow"
                      onClick={() => navigate("noc-containers", { section: "workloads" })}
                    />
                  </>
                ) : (
                  topWorkloads.map((w, idx) => {
                    const total = topWorkloads.length * 62 + Math.max(0, topWorkloads.length - 1) * 14;
                    const y = 48 + (inner - total) / 2 + idx * 76;
                    const cy = y + 31;
                    const restarts = Number(w.metadata?.restarts ?? 0);
                    const bad = w.status === "Degraded" || restarts >= 3;
                    const col = flowColor(bad ? "Degraded" : w.status, "#a78bfa");
                    return (
                      <g key={w.id}>
                        <FlowEdge d={cubicPath(582, midY, 706, cy)} color={col} glowId="noc-k8s-glow" active dur={bad ? "1.5s" : "2.2s"} />
                        <FlowCard
                          x={706}
                          y={y}
                          w={250}
                          h={62}
                          title={w.title}
                          subtitle={`${String(w.metadata?.replicas || w.status)} · ${restarts} restarts`}
                          badge="PD"
                          accent="#a78bfa"
                          statusColor={col}
                          glowId="noc-k8s-glow"
                          pulse={bad}
                          onClick={() => navigate("noc-containers", { section: "workloads" })}
                        />
                      </g>
                    );
                  })
                )}
                <FlowCard
                  x={24}
                  y={midY - 46}
                  w={190}
                  h={92}
                  title="K3s Ingress"
                  subtitle="Traefik / Ingress"
                  metric={`${k8sIngress.length} routes tracked`}
                  badge="IN"
                  accent="#22d3ee"
                  statusColor={k8sIngress.length > 0 ? "#22d3ee" : "#64748b"}
                  glowId="noc-k8s-glow"
                  onClick={() => navigate("noc-containers", { section: "ingress" })}
                />
                <FlowCard
                  x={354}
                  y={midY - 52}
                  w={228}
                  h={104}
                  title="Cluster Nodes"
                  subtitle={`${nodeCount} nodes · ${pvcCount} PVCs`}
                  metric={crashWorkloads.length > 0 ? `${crashWorkloads.length} degraded workload(s)` : `${topWorkloads.length} active workloads`}
                  badge="K3"
                  accent="#a78bfa"
                  statusColor={crashWorkloads.length > 0 ? "#f43f5e" : "#2dd4bf"}
                  glowId="noc-k8s-glow"
                  pulse={crashWorkloads.length > 0}
                  onClick={() => navigate("noc-containers", { section: "nodes" })}
                />
              </FlowCanvas>
            );
          })()}
        </Panel>
      )}

      {section === "ingress" && canOperate && traces.value && (
        <Panel title="Observed Traefik ingress routes (last 24h)">
          {!traces.value.traces.length ? (
            <State>No Traefik ingress traffic received in the last 24 hours.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th scope="col">Host</th><th scope="col">Router</th><th scope="col">Backend</th><th scope="col">Status</th><th scope="col">Received</th></tr></thead>
                <tbody>
                  {traces.value.traces.slice(0, 15).map(t => (
                    <tr key={t.id}>
                      <td>{t.host}</td>
                      <td>{t.router}</td>
                      <td>{t.backendAddress}</td>
                      <td><Pill tone={t.status >= 500 ? "high" : t.status >= 400 ? "medium" : "healthy"}>{t.status}</Pill></td>
                      <td>{date(t.receivedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {section === "nodes" && assets.value && assets.value.items.length > 0 && (
        <Panel title="Discovered host assets">
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">Host</th><th scope="col">Site</th><th scope="col">Status</th><th scope="col">Last seen</th></tr></thead>
              <tbody>
                {assets.value.items.slice(0, 15).map(a => (
                  <tr key={a.id}>
                    <td><button type="button" className="link-button" onClick={() => navigate("asset", { id: a.id })}>{a.name}</button></td>
                    <td>{a.site}</td>
                    <td><Pill tone={statusTone(a.status)}>{a.status}</Pill></td>
                    <td>{date(a.lastSeen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {section === "workloads" && crashWorkloads.length > 0 && (
        <Panel title={`Degraded / high-restart workloads (${crashWorkloads.length})`}>
          <div className="table-wrap">
            <table>
              <thead><tr><th scope="col">Workload</th><th scope="col">Site</th><th scope="col">Status</th><th scope="col">Restarts</th><th scope="col">Replicas</th></tr></thead>
              <tbody>
                {crashWorkloads.map(w => (
                  <tr key={w.id}>
                    <td><strong>{w.title}</strong><div className="muted">{w.reference}</div></td>
                    <td>{w.site || "Global"}</td>
                    <td><Pill tone="high">{w.status}</Pill></td>
                    <td><Pill tone="high">{String(w.metadata?.restarts ?? 0)}</Pill></td>
                    <td>{String(w.metadata?.replicas ?? "—")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {section === "volumes" && pvcItems.length > 0 && (
        <Panel title="Persistent volume utilization">
          <div className="stack">
            {pvcItems.map(v => {
              const u = Math.max(0, Math.min(100, Number(v.metadata?.usedPct ?? 0)));
              return (
                <div key={v.id} className="noc-meter-wrap">
                  <span><strong>{v.title}</strong> ({v.reference || v.site}) — {u}%</span>
                  <div className="noc-meter"><span style={{ width: `${u}%` }} data-tone={u >= 85 ? "high" : u >= 70 ? "medium" : "healthy"} /></div>
                </div>
              );
            })}
          </div>
        </Panel>
      )}

      <NocConnectorCard kind="k8s" user={user} revision={revision} />

      <NocRecordsPanel
        domain="container-item"
        categoryTag={section}
        title={`${meta.label} inventory`}
        description="Track real cluster objects via POST /api/v1/ingest/noc-snapshot (collector: containers) or register resources manually."
        user={user}
        revision={revision}
        statusOptions={["Healthy", "Degraded", "Pending", "Paused"]}
        referenceLabel={meta.refLabel}
        referencePlaceholder={meta.refPlaceholder}
        extraFields={section === "workloads" ? [
          { key: "cluster", label: "Cluster", placeholder: "k8s-prod-bkk" },
          { key: "replicas", label: "Replicas", placeholder: "e.g. 3/3" },
          { key: "restarts", label: "Restarts", placeholder: "e.g. 0", type: "number" },
        ] : section === "volumes" ? [
          { key: "storageClass", label: "StorageClass", placeholder: "ceph-block" },
          { key: "usedPct", label: "Used %", placeholder: "0-100", type: "number" },
        ] : [
          { key: "cluster", label: "Cluster", placeholder: "k8s-prod-bkk" },
        ]}
        emptyMessage={`No ${meta.label.toLowerCase()} records registered yet.`}
      />
      <details>
        <summary>Collector push example (Kubernetes / Docker → Kosmos)</summary>
        <NocMarkdown text={`\`\`\`bash\ncurl -X POST https://<kosmos>/api/v1/ingest/noc-snapshot \\\n  -H "X-Ingestion-Key: <64-hex-key>" -H "Content-Type: application/json" \\\n  -d '{"schemaVersion":1,"collector":"containers","category":"${section}","items":[{"externalKey":"k8s-prod::default/api","title":"checkout-api","status":"Healthy","metadata":{"cluster":"k8s-prod","replicas":"3/3","restarts":0}}]}'\n\`\`\``} />
      </details>
    </div>
  );
}
