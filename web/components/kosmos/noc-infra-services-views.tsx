"use client";

import { useState } from "react";
import { Play, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, request, useRead, type Asset, type Page } from "./api";
import { Fields, Panel, Pill, State } from "./shared";
import type { ViewProps } from "./views";
import { NocRecordsPanel, statusTone } from "./noc-records-panel";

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

      <NocRecordsPanel
        domain="infra-item"
        categoryTag={section}
        title={`${meta.label} registry`}
        description="Structured infrastructure inventory persisted in PostgreSQL alongside live Zabbix host metrics."
        user={user}
        revision={revision}
        statusOptions={["Online", "Watch", "Degraded", "Maintenance", "Decommissioned"]}
        referenceLabel={meta.refLabel}
        referencePlaceholder={meta.refPlaceholder}
        emptyMessage={`No ${meta.label.toLowerCase()} records registered yet.`}
      />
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
  const assets = useRead<Page<Asset>>(section === "nodes" ? "/assets" : null, revision);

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

      <NocRecordsPanel
        domain="container-item"
        categoryTag={section}
        title={`${meta.label} inventory`}
        description="Track real cluster objects without synthetic placeholders; connect cluster sync or register resources here."
        user={user}
        revision={revision}
        statusOptions={["Healthy", "Degraded", "Pending", "Paused"]}
        referenceLabel={meta.refLabel}
        referencePlaceholder={meta.refPlaceholder}
        emptyMessage={`No ${meta.label.toLowerCase()} records registered yet.`}
      />
    </div>
  );
}
