"use client";

import { useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, request, searchString, useRead, type Activity, type Asset, type Page } from "./api";
import { Fields, Panel, Pill, State } from "./shared";
import type { ViewProps } from "./views";
import { formatLatencyMs, formatPacketLossPct } from "./latency-loss-model";
import { NocRecordsPanel, statusTone, type NocRecordItem } from "./noc-records-panel";
import { NocMarkdown } from "./noc-markdown";

type TopologyResponse = {
  site: string | null;
  sites: string[];
  assets: {
    id: string;
    name: string;
    site: string;
    environment: string;
    group?: string | null;
    tags: string[];
    status: string;
    lastSeen: string;
    latestMetric?: {
      occurredAt: string;
      cpu?: number | null;
      ram?: number | null;
      disk?: number | null;
      networkBps?: number | null;
      latencyMs?: number | null;
      packetLossPct?: number | null;
    } | null;
  }[];
  services: { id: string; name: string; site: string; dependencyAssetIds: string[] }[];
  proxyBindings: { serviceId: string; firewall: string; backend: string }[];
  trafficBindings: { assetId: string; backendAddress: string; integrationName: string; site: string }[];
};

type FirewallPortRow = { label: string; count: number; detail?: string };
type UptimeProbe = { id: string; name: string; site: string; enabled: boolean; lastSeenAt?: string | null };
type OpenVpnStatus = { state: string; sessions: number; usableSessions: number; checkedAt: string };
type NetBirdPeersResponse = {
  configured: boolean;
  enabled: boolean;
  site: string;
  sourceInstance: string;
  lastSyncAt?: string | null;
  lastError?: string | null;
  evaluatedAtUtc: string;
  freshnessThresholdSeconds: number;
  siteAccessDenied: boolean;
  summary: { total: number; connected: number; disconnected: number; stale: number; unknown: number; duplicateObservationsMerged: number; rejectedInvalidRecords: number };
  peers: {
    site: string;
    sourceInstance: string;
    peerKey: string;
    providerPeerId: string;
    displayName: string;
    overlayIp?: string | null;
    dnsLabel?: string | null;
    reportedState: string;
    availabilityState: string;
    freshness: string;
    observedAtUtc?: string | null;
    ageSeconds?: number | null;
    duplicateObservations: number;
  }[];
};
type NetBirdConfigResponse = {
  configured: boolean;
  enabled: boolean;
  baseUrl: string;
  site: string;
  sourceInstance: string;
  freshnessThresholdSeconds: number;
  pollIntervalSeconds: number;
  hasToken: boolean;
  lastSyncAt?: string | null;
  lastError?: string | null;
};

const formatMbps = (bps?: number | null) => (bps == null ? "—" : `${(bps / 1_000_000).toFixed(2)} Mb/s`);

export function NetworkTopologyView({ query, navigate, revision, title }: ViewProps) {
  const activeSite = (query.site ?? "").trim();
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [showGateways, setShowGateways] = useState(true);
  const [showServices, setShowServices] = useState(true);
  const topo = useRead<TopologyResponse>("/noc/topology?" + searchString({ site: activeSite }), revision);

  const grouped = useMemo(() => {
    const assets = topo.value?.assets ?? [];
    const services = topo.value?.services ?? [];
    const gateways = [...new Set((topo.value?.proxyBindings ?? []).map(b => b.firewall))];
    return { assets, services, gateways };
  }, [topo.value]);

  const selectedAsset = useMemo(
    () => grouped.assets.find(a => a.id === selectedAssetId) ?? grouped.assets[0] ?? null,
    [grouped.assets, selectedAssetId],
  );

  const edges = useMemo(() => {
    const list: { id: string; x1: number; y1: number; x2: number; y2: number }[] = [];
    const assetIndex = new Map(grouped.assets.slice(0, 12).map((a, i) => [a.id, i]));
    grouped.services.slice(0, 10).forEach((svc, si) => {
      svc.dependencyAssetIds.forEach(aid => {
        const ai = assetIndex.get(aid);
        if (ai !== undefined) {
          list.push({ id: `${svc.id}-${aid}`, x1: 310, y1: 58 + si * 54, x2: 520, y2: 58 + ai * 54 });
        }
      });
    });
    return list;
  }, [grouped]);

  const svgHeight = Math.max(240, Math.max(grouped.gateways.length, grouped.services.slice(0, 10).length, grouped.assets.slice(0, 12).length) * 54 + 60);

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || "Network Topology"}</h1>
          <p>Live site-scoped topology linking ingress gateways, monitored services, and discovered network assets.</p>
        </div>
        <div className="actions">
          <Button type="button" size="sm" variant="outline" onClick={() => navigate("service-dependency-map", { site: activeSite })}>
            Service Dependency Map
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={topo.refresh}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      <Panel title="Topology scope & view controls">
        <div className="filters">
          <label className="field">
            <span>Site</span>
            <select
              aria-label="Filter topology by site"
              value={activeSite}
              onChange={e => navigate("noc-network", { section: "topology", site: e.target.value })}
            >
              <option value="">All sites ({topo.value?.sites.length ?? 0})</option>
              {(topo.value?.sites ?? []).map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <div className="actions">
            <Button type="button" size="xs" variant="outline" aria-label="Zoom out topology" onClick={() => setZoom(z => Math.max(0.6, Number((z - 0.2).toFixed(1))))}>-</Button>
            <span className="muted">{Math.round(zoom * 100)}%</span>
            <Button type="button" size="xs" variant="outline" aria-label="Zoom in topology" onClick={() => setZoom(z => Math.min(1.8, Number((z + 0.2).toFixed(1))))}>+</Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => setZoom(1)}>Reset</Button>
            <Button type="button" size="xs" variant={showGateways ? "secondary" : "outline"} onClick={() => setShowGateways(v => !v)}>Gateways</Button>
            <Button type="button" size="xs" variant={showServices ? "secondary" : "outline"} onClick={() => setShowServices(v => !v)}>Services</Button>
          </div>
        </div>
      </Panel>

      {!topo.value ? (
        <State error={topo.error} retry={topo.refresh}>Loading live network topology…</State>
      ) : !grouped.assets.length && !grouped.services.length ? (
        <Panel title="Topology canvas">
          <State>No assets or monitored services discovered for this site yet.</State>
        </Panel>
      ) : (
        <>
          <div className="health-grid" aria-label="Topology summary">
            <div><span>Gateways / Firewalls</span><strong>{grouped.gateways.length}</strong></div>
            <div><span>Monitored services</span><strong>{grouped.services.length}</strong></div>
            <div><span>Network assets</span><strong>{grouped.assets.length}</strong></div>
            <div><span>Traffic bindings</span><strong>{topo.value.trafficBindings.length}</strong></div>
          </div>

          <div className="detail-grid">
            <Panel title={activeSite ? `Live topology · ${activeSite}` : "Live topology · All sites"}>
              <div className="table-wrap">
                <svg
                  role="img"
                  aria-label="Network topology graph"
                  viewBox={`0 0 760 ${svgHeight}`}
                  style={{ width: `${Math.round(zoom * 100)}%`, height: "auto", minHeight: 220 }}
                >
                  {showGateways && <text x="20" y="24" fill="currentColor" fontSize="12" opacity="0.7">Ingress / Gateways</text>}
                  {showServices && <text x="220" y="24" fill="currentColor" fontSize="12" opacity="0.7">Services</text>}
                  <text x="520" y="24" fill="currentColor" fontSize="12" opacity="0.7">Network Assets</text>
                  {showServices && edges.map(edge => (
                    <line
                      key={edge.id}
                      x1={edge.x1}
                      y1={edge.y1}
                      x2={edge.x2}
                      y2={edge.y2}
                      stroke="currentColor"
                      strokeOpacity="0.35"
                      strokeWidth="1.5"
                    />
                  ))}
                  {showGateways && grouped.gateways.slice(0, 10).map((gw, idx) => (
                    <g key={gw} transform={`translate(20, ${40 + idx * 54})`}>
                      <rect width="160" height="36" rx="8" fill="currentColor" fillOpacity="0.08" stroke="currentColor" strokeOpacity="0.3" />
                      <text x="12" y="22" fill="currentColor" fontSize="12">{gw.slice(0, 20)}</text>
                    </g>
                  ))}
                  {showServices && grouped.services.slice(0, 10).map((svc, idx) => (
                    <g key={svc.id} transform={`translate(220, ${40 + idx * 54})`}>
                      <rect width="180" height="36" rx="8" fill="currentColor" fillOpacity="0.08" stroke="currentColor" strokeOpacity="0.3" />
                      <text x="12" y="22" fill="currentColor" fontSize="12">{svc.name.slice(0, 22)}</text>
                    </g>
                  ))}
                  {grouped.assets.slice(0, 12).map((asset, idx) => (
                    <g
                      key={asset.id}
                      transform={`translate(520, ${40 + idx * 54})`}
                      style={{ cursor: "pointer" }}
                      onClick={() => setSelectedAssetId(asset.id)}
                    >
                      <rect
                        width="210"
                        height="36"
                        rx="8"
                        fill="currentColor"
                        fillOpacity={selectedAsset?.id === asset.id ? "0.18" : "0.08"}
                        stroke="currentColor"
                        strokeOpacity={selectedAsset?.id === asset.id ? "0.8" : "0.3"}
                      />
                      <text x="12" y="22" fill="currentColor" fontSize="12">{asset.name.slice(0, 24)}</text>
                    </g>
                  ))}
                </svg>
              </div>
            </Panel>

            <Panel title={selectedAsset ? `Node inspector · ${selectedAsset.name}` : "Node inspector"}>
              {selectedAsset ? (
                <div className="stack">
                  <Fields
                    entries={[
                      ["Site", selectedAsset.site],
                      ["Environment", selectedAsset.environment],
                      ["Status", selectedAsset.status],
                      ["Group", selectedAsset.group || "—"],
                      ["Throughput", formatMbps(selectedAsset.latestMetric?.networkBps)],
                      ["ICMP Latency", formatLatencyMs(selectedAsset.latestMetric?.latencyMs)],
                      ["Packet Loss", formatPacketLossPct(selectedAsset.latestMetric?.packetLossPct)],
                      ["Last seen", date(selectedAsset.lastSeen)],
                    ]}
                  />
                  <div className="actions">
                    <Button type="button" size="sm" variant="outline" onClick={() => navigate("asset", { id: selectedAsset.id })}>
                      Open asset detail
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => navigate("latency-packet-loss", { site: selectedAsset.site, asset: selectedAsset.id })}
                    >
                      Latency &amp; Loss
                    </Button>
                  </div>
                </div>
              ) : (
                <State>Select an asset node to inspect live connectivity and telemetry.</State>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}

export function NocNetworkSectionView(props: ViewProps) {
  const { query, navigate, revision, user, title } = props;
  const section = query.section || "topology";
  const canOperate = user.role !== "Viewer";
  const isAdmin = user.role === "Admin";

  const assets = useRead<Page<Asset>>(section === "overview" || section === "interfaces" || section === "wan" ? "/assets" : null, revision);
  const fwPorts = useRead<FirewallPortRow[]>(
    section === "interfaces" && canOperate ? "/overview/source-widgets/firewall-ports" : null,
    revision,
  );
  const netInterfaces = useRead<NocRecordItem[]>(section === "interfaces" ? "/noc/records/net-interface" : null, revision);
  const probes = useRead<UptimeProbe[]>(section === "wan" && canOperate ? "/uptime-probes" : null, revision);
  const vpnStatus = useRead<OpenVpnStatus>(section === "vpn" && isAdmin ? "/integrations/openvpn-status" : null, revision);
  const vpnAudit = useRead<Page<Activity>>(section === "vpn" && isAdmin ? "/auth-audit?outcome=Success" : null, revision);
  const [nbRev, setNbRev] = useState(0);
  const [nbSyncing, setNbSyncing] = useState(false);
  const [nbNotice, setNbNotice] = useState("");
  const [nbConfigOpen, setNbConfigOpen] = useState(false);
  const [nbUrl, setNbUrl] = useState("");
  const [nbSite, setNbSite] = useState("Default");
  const [nbInstance, setNbInstance] = useState("netbird-primary");
  const [nbFreshness, setNbFreshness] = useState("300");
  const [nbPoll, setNbPoll] = useState("300");
  const [nbEnabled, setNbEnabled] = useState(true);
  const [nbToken, setNbToken] = useState("");
  const [nbSaving, setNbSaving] = useState(false);

  const nbPeers = useRead<NetBirdPeersResponse>(section === "vpn" && canOperate ? "/noc/netbird/peers" : null, revision + nbRev);
  const nbConfig = useRead<NetBirdConfigResponse>(section === "vpn" && isAdmin ? "/noc/netbird/config" : null, revision + nbRev);

  if (section === "topology") return <NetworkTopologyView {...props} />;

  if (section === "overview") {
    const items = assets.value?.items ?? [];
    const healthy = items.filter(a => a.status === "Healthy").length;
    const problem = items.filter(a => a.status === "Problem").length;
    const stale = items.filter(a => a.status === "Stale" || a.status === "Unknown").length;
    const siteCounts = [...new Map(
      items.reduce<[string, { total: number; problem: number }][]>((acc, a) => {
        const entry = acc.find(([s]) => s === a.site);
        if (entry) {
          entry[1].total += 1;
          if (a.status === "Problem") entry[1].problem += 1;
        } else {
          acc.push([a.site, { total: 1, problem: a.status === "Problem" ? 1 : 0 }]);
        }
        return acc;
      }, []),
    ).entries()].sort((a, b) => b[1].problem - a[1].problem || a[0].localeCompare(b[0]));

    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "Network Overview"}</h1>
            <p>Executive posture across monitored sites, link latency, packet loss, and active network devices.</p>
          </div>
          <div className="actions">
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("noc-network", { section: "topology" })}>Topology</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("noc")}>Network Devices</Button>
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("latency-packet-loss")}>Latency &amp; Loss</Button>
          </div>
        </div>
        {!assets.value ? (
          <State error={assets.error} retry={assets.refresh}>Loading network posture…</State>
        ) : (
          <>
            <div className="health-grid" aria-label="Network summary">
              <div><span>Total devices</span><strong>{items.length}</strong></div>
              <div><span>Healthy</span><strong>{healthy}</strong></div>
              <div><span>Problem</span><strong>{problem}</strong></div>
              <div><span>Stale / Unknown</span><strong>{stale}</strong></div>
            </div>
            <div className="detail-grid">
              <Panel title="Health by site">
                {!siteCounts.length ? <State>No sites reporting network assets yet.</State> : (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th scope="col">Site</th><th scope="col">Devices</th><th scope="col">Problems</th></tr></thead>
                      <tbody>
                        {siteCounts.map(([siteName, stat]) => (
                          <tr key={siteName}>
                            <td>
                              <button type="button" className="link-button" onClick={() => navigate("noc", { site: siteName })}>
                                {siteName}
                              </button>
                            </td>
                            <td>{stat.total}</td>
                            <td><Pill tone={stat.problem > 0 ? "high" : "healthy"}>{stat.problem}</Pill></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
              <Panel title="Link quality watchlist">
                {!items.length ? <State>No telemetry received yet.</State> : (
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th scope="col">Device</th><th scope="col">Throughput</th><th scope="col">Latency</th><th scope="col">Loss</th></tr></thead>
                      <tbody>
                        {items.slice(0, 12).map(a => (
                          <tr key={a.id}>
                            <td><button type="button" className="link-button" onClick={() => navigate("asset", { id: a.id })}>{a.name}</button></td>
                            <td>{formatMbps(a.metrics?.networkBps)}</td>
                            <td>{formatLatencyMs(a.metrics?.latencyMs)}</td>
                            <td>{formatPacketLossPct(a.metrics?.packetLossPct)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </div>
          </>
        )}
      </div>
    );
  }

  if (section === "interfaces") {
    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "Interfaces & Ports"}</h1>
            <p>Live interface throughput, packet health, and active firewall port telemetry across sites.</p>
          </div>
          <div className="actions">
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("latency-packet-loss")}>
              Latency &amp; Packet Loss
            </Button>
            {canOperate && (
              <Button type="button" size="sm" variant="outline" onClick={() => navigate("firewall")}>
                Firewall Events
              </Button>
            )}
          </div>
        </div>
        <div className="detail-grid">
          <Panel title="Asset interface throughput & link quality">
            {!assets.value ? (
              <State error={assets.error} retry={assets.refresh}>Loading assets…</State>
            ) : !assets.value.items.length ? (
              <State>No network assets reported yet.</State>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Asset</th>
                      <th scope="col">Site</th>
                      <th scope="col">Throughput</th>
                      <th scope="col">Latency</th>
                      <th scope="col">Packet loss</th>
                    </tr>
                  </thead>
                  <tbody>
                    {assets.value.items.map(asset => (
                      <tr key={asset.id}>
                        <td>
                          <button type="button" className="link-button" onClick={() => navigate("asset", { id: asset.id })}>
                            {asset.name}
                          </button>
                        </td>
                        <td>{asset.site}</td>
                        <td>{formatMbps(asset.metrics?.networkBps)}</td>
                        <td>{formatLatencyMs(asset.metrics?.latencyMs)}</td>
                        <td>{formatPacketLossPct(asset.metrics?.packetLossPct)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          {canOperate && (
            <Panel title="Observed destination ports (OPNsense)">
              {!fwPorts.value ? (
                <State error={fwPorts.error} retry={fwPorts.refresh}>Loading port telemetry…</State>
              ) : !fwPorts.value.length ? (
                <State>No OPNsense firewall port events received in the current window.</State>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th scope="col">Port / Service</th><th scope="col">Events</th></tr></thead>
                    <tbody>
                      {fwPorts.value.map(row => (
                        <tr key={row.label}><td>{row.label}</td><td>{row.count.toLocaleString()}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          )}
        </div>
        <Panel title={`SNMP & collector per-interface telemetry (${netInterfaces.value?.length ?? 0})`}>
          {!netInterfaces.value ? (
            <State error={netInterfaces.error} retry={netInterfaces.refresh}>Loading interface snapshots…</State>
          ) : !netInterfaces.value.length ? (
            <div className="stack">
              <State>No per-interface SNMP snapshots ingested yet. Push live switch/router port snapshots via POST /api/v1/ingest/noc-snapshot.</State>
              <details>
                <summary>Collector push example (SNMP / router interfaces)</summary>
                <NocMarkdown text={'```bash\ncurl -X POST https://<kosmos>/api/v1/ingest/noc-snapshot \\\n  -H "X-Ingestion-Key: <64-hex-key>" -H "Content-Type: application/json" \\\n  -d \'{"schemaVersion":1,"collector":"interfaces","items":[{"externalKey":"core-sw-01::eth0","title":"core-sw-01 eth0","status":"Online","metadata":{"device":"core-sw-01","ifName":"eth0","speedMbps":10000,"inMbps":420.5,"outMbps":310.2,"errors":0,"vlan":"100"}}]}\'\n```'} />
              </details>
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Device / Interface</th>
                    <th scope="col">Site</th>
                    <th scope="col">Oper Status</th>
                    <th scope="col">Speed</th>
                    <th scope="col">In / Out</th>
                    <th scope="col">Errors</th>
                    <th scope="col">VLAN</th>
                    <th scope="col">Observed</th>
                  </tr>
                </thead>
                <tbody>
                  {netInterfaces.value.map(item => {
                    const m = item.metadata ?? {};
                    const errs = Number(m.errors ?? 0);
                    return (
                      <tr key={item.id}>
                        <td><strong>{item.title}</strong><div className="muted">{item.reference}</div></td>
                        <td>{item.site || "Global"}</td>
                        <td><Pill tone={statusTone(item.status)}>{item.status}</Pill></td>
                        <td>{m.speedMbps != null ? `${String(m.speedMbps)} Mbps` : "—"}</td>
                        <td>{m.inMbps != null || m.outMbps != null ? `${String(m.inMbps ?? 0)} / ${String(m.outMbps ?? 0)} Mb/s` : "—"}</td>
                        <td>{errs > 0 ? <Pill tone="high">{errs}</Pill> : "0"}</td>
                        <td>{m.vlan != null ? String(m.vlan) : "—"}</td>
                        <td>{date(item.updatedAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    );
  }

  if (section === "wan") {
    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "WAN & ISP"}</h1>
            <p>Monitor external probes, WAN uplink latency, and ISP packet-loss stability across sites.</p>
          </div>
          <div className="actions">
            <Button type="button" size="sm" variant="outline" onClick={() => navigate("latency-packet-loss")}>
              Open Latency &amp; Loss
            </Button>
            {canOperate && (
              <Button type="button" size="sm" variant="outline" onClick={() => navigate("operations", { tab: "Service health", display: "uptime" })}>
                Uptime &amp; SSL
              </Button>
            )}
          </div>
        </div>
        <div className="detail-grid">
          {canOperate && (
            <Panel title="External WAN uptime probes">
              {!probes.value ? (
                <State error={probes.error} retry={probes.refresh}>Loading uptime probes…</State>
              ) : !probes.value.length ? (
                <State>No remote uptime probe agents registered yet.</State>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th scope="col">Probe</th><th scope="col">Site</th><th scope="col">State</th><th scope="col">Last seen</th></tr></thead>
                    <tbody>
                      {probes.value.map(p => (
                        <tr key={p.id}>
                          <td>{p.name}</td>
                          <td>{p.site}</td>
                          <td><Pill tone={p.enabled ? "healthy" : "medium"}>{p.enabled ? "Enabled" : "Paused"}</Pill></td>
                          <td>{date(p.lastSeenAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          )}
          <Panel title="WAN asset ICMP link status">
            {!assets.value ? (
              <State error={assets.error} retry={assets.refresh}>Loading WAN assets…</State>
            ) : !assets.value.items.length ? (
              <State>No monitored network assets reported yet.</State>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th scope="col">Gateway / Asset</th><th scope="col">Site</th><th scope="col">Latency</th><th scope="col">Packet loss</th></tr></thead>
                  <tbody>
                    {assets.value.items.map(a => (
                      <tr key={a.id}>
                        <td>
                          <button type="button" className="link-button" onClick={() => navigate("latency-packet-loss", { site: a.site, asset: a.id })}>
                            {a.name}
                          </button>
                        </td>
                        <td>{a.site}</td>
                        <td>{formatLatencyMs(a.metrics?.latencyMs)}</td>
                        <td>{formatPacketLossPct(a.metrics?.packetLossPct)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      </div>
    );
  }

  if (section === "vpn") {
    const vpnLogins = (vpnAudit.value?.items ?? []).filter(x => Boolean(x.vpnType));

    function openNetBirdConfig() {
      if (nbConfig.value) {
        setNbUrl(nbConfig.value.baseUrl || "");
        setNbSite(nbConfig.value.site || "Default");
        setNbInstance(nbConfig.value.sourceInstance || "netbird-primary");
        setNbFreshness(String(nbConfig.value.freshnessThresholdSeconds || 300));
        setNbPoll(String(nbConfig.value.pollIntervalSeconds || 300));
        setNbEnabled(nbConfig.value.enabled);
      }
      setNbToken("");
      setNbConfigOpen(v => !v);
    }

    async function saveNetBirdConfig(event: React.FormEvent, clearToken = false) {
      event.preventDefault();
      setNbSaving(true);
      setNbNotice("");
      try {
        await request("/noc/netbird/config", "PUT", {
          enabled: nbEnabled,
          baseUrl: nbUrl.trim(),
          site: nbSite.trim(),
          sourceInstance: nbInstance.trim(),
          freshnessThresholdSeconds: Number(nbFreshness) || 300,
          pollIntervalSeconds: Number(nbPoll) || 300,
          apiToken: clearToken ? null : (nbToken.trim() || null),
          clearToken,
        });
        setNbToken("");
        setNbConfigOpen(false);
        setNbNotice(clearToken ? "Cleared stored NetBird API token." : "Saved NetBird configuration (token stored encrypted server-side).");
        setNbRev(x => x + 1);
      } catch (e) {
        setNbNotice(e instanceof Error ? e.message : "Could not save NetBird configuration.");
      } finally {
        setNbSaving(false);
      }
    }

    async function syncNetBird() {
      setNbSyncing(true);
      setNbNotice("");
      try {
        const res = await request<NetBirdPeersResponse>("/noc/netbird/sync", "POST");
        setNbNotice(`Synced ${res.summary.total} NetBird peer(s): ${res.summary.connected} connected, ${res.summary.disconnected} disconnected, ${res.summary.stale} stale, ${res.summary.unknown} unknown.`);
        setNbRev(x => x + 1);
      } catch (e) {
        setNbNotice(e instanceof Error ? e.message : "NetBird sync failed.");
      } finally {
        setNbSyncing(false);
      }
    }

    return (
      <div className="stack">
        <div className="page-heading">
          <div>
            <h1>{title || "VPN Monitoring"}</h1>
            <p>Live NetBird mesh peer availability, OpenVPN audit status, VPN-attributed sessions, and site-to-site tunnel tracking.</p>
          </div>
          <div className="actions">
            {canOperate && nbPeers.value?.configured && (
              <Button type="button" size="sm" variant="secondary" disabled={nbSyncing} onClick={() => void syncNetBird()}>
                <RefreshCw size={14} aria-hidden="true" />
                {nbSyncing ? "Syncing…" : "Sync NetBird now"}
              </Button>
            )}
            {isAdmin && (
              <Button type="button" size="sm" variant="outline" onClick={openNetBirdConfig}>
                {nbConfigOpen ? "Close NetBird Settings" : "Configure NetBird"}
              </Button>
            )}
          </div>
        </div>

        {nbNotice && <p className="muted" role="status">{nbNotice}</p>}

        {isAdmin && nbConfigOpen && (
          <Panel title="NetBird Management API settings (server-side encrypted token)">
            <form className="stack" onSubmit={e => void saveNetBirdConfig(e, false)}>
              <div className="filters">
                <label className="field">
                  <span>Management API URL</span>
                  <Input value={nbUrl} onChange={e => setNbUrl(e.target.value)} placeholder="https://api.netbird.io" maxLength={300} />
                </label>
                <label className="field">
                  <span>Site</span>
                  <Input value={nbSite} onChange={e => setNbSite(e.target.value)} placeholder="HQ-BKK" maxLength={100} />
                </label>
                <label className="field">
                  <span>Source Instance</span>
                  <Input value={nbInstance} onChange={e => setNbInstance(e.target.value)} placeholder="netbird-bkk" maxLength={100} />
                </label>
                <label className="field">
                  <span>Freshness (sec)</span>
                  <Input type="number" min={30} max={86400} value={nbFreshness} onChange={e => setNbFreshness(e.target.value)} />
                </label>
                <label className="field">
                  <span>Poll Interval (sec)</span>
                  <Input type="number" min={60} max={86400} value={nbPoll} onChange={e => setNbPoll(e.target.value)} />
                </label>
                <label className="field">
                  <span>API Token (write-only{nbConfig.value?.hasToken ? " · stored" : ""})</span>
                  <Input type="password" value={nbToken} onChange={e => setNbToken(e.target.value)} placeholder={nbConfig.value?.hasToken ? "Leave blank to keep stored token" : "Enter NetBird PAT"} maxLength={512} />
                </label>
                <label className="field">
                  <span>Background Polling</span>
                  <select value={nbEnabled ? "true" : "false"} onChange={e => setNbEnabled(e.target.value === "true")}>
                    <option value="true">Enabled</option>
                    <option value="false">Manual only</option>
                  </select>
                </label>
              </div>
              <div className="actions">
                <Button type="submit" size="sm" disabled={nbSaving}>{nbSaving ? "Saving…" : "Save NetBird config"}</Button>
                {nbConfig.value?.hasToken && (
                  <Button type="button" size="sm" variant="outline" disabled={nbSaving} onClick={e => void saveNetBirdConfig(e, true)}>
                    Clear stored token
                  </Button>
                )}
              </div>
            </form>
          </Panel>
        )}

        {canOperate && (
          <Panel title="NetBird Mesh Peer Availability (Read-Only)">
            {!nbPeers.value ? (
              <State error={nbPeers.error} retry={nbPeers.refresh}>Loading NetBird peer availability…</State>
            ) : !nbPeers.value.configured ? (
              <State>NetBird Management API is not configured yet. Administrators can configure a read-only server-side token using Configure NetBird above.</State>
            ) : (
              <div className="stack">
                <div className="health-grid" aria-label="NetBird peer summary">
                  <div><span>Connected</span><strong>{nbPeers.value.summary.connected}</strong></div>
                  <div><span>Disconnected</span><strong>{nbPeers.value.summary.disconnected}</strong></div>
                  <div><span>Stale (&gt;{nbPeers.value.freshnessThresholdSeconds}s)</span><strong>{nbPeers.value.summary.stale}</strong></div>
                  <div><span>Unknown</span><strong>{nbPeers.value.summary.unknown}</strong></div>
                </div>
                <p className="muted">
                  Site: {nbPeers.value.site} · Instance: {nbPeers.value.sourceInstance} · Last sync: {nbPeers.value.lastSyncAt ? date(nbPeers.value.lastSyncAt) : "Never"}
                </p>
                {nbPeers.value.lastError && <p className="error" role="alert">{nbPeers.value.lastError}</p>}
                {!nbPeers.value.peers.length ? (
                  <State>No NetBird peers synced yet. Click Sync NetBird now to fetch live peer availability.</State>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">Peer</th>
                          <th scope="col">Overlay IP</th>
                          <th scope="col">Reported</th>
                          <th scope="col">Availability</th>
                          <th scope="col">Freshness</th>
                          <th scope="col">Observed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {nbPeers.value.peers.map(peer => (
                          <tr key={peer.peerKey}>
                            <td>
                              <strong>{peer.displayName}</strong>
                              <div className="muted">{peer.dnsLabel || peer.providerPeerId}</div>
                            </td>
                            <td>{peer.overlayIp || "—"}</td>
                            <td><Pill>{peer.reportedState}</Pill></td>
                            <td>
                              <Pill tone={peer.availabilityState === "connected" ? "healthy" : peer.availabilityState === "disconnected" ? "high" : peer.availabilityState === "stale" ? "medium" : undefined}>
                                {peer.availabilityState}
                              </Pill>
                            </td>
                            <td>{peer.freshness}{peer.ageSeconds != null ? ` (${peer.ageSeconds}s)` : ""}</td>
                            <td>{peer.observedAtUtc ? date(peer.observedAtUtc) : "Unobserved"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </Panel>
        )}
        {isAdmin && (
          <div className="detail-grid">
            <Panel title="OPNsense OpenVPN audit">
              {!vpnStatus.value ? (
                <State error={vpnStatus.error} retry={vpnStatus.refresh}>Checking OpenVPN status…</State>
              ) : (
                <Fields
                  entries={[
                    ["State", vpnStatus.value.state],
                    ["Active client sessions", String(vpnStatus.value.sessions)],
                    ["Usable sessions", String(vpnStatus.value.usableSessions)],
                    ["Last checked", date(vpnStatus.value.checkedAt)],
                  ]}
                />
              )}
            </Panel>
            <Panel title="Recent VPN-attributed logins">
              {!vpnAudit.value ? (
                <State error={vpnAudit.error} retry={vpnAudit.refresh}>Loading audit events…</State>
              ) : !vpnLogins.length ? (
                <State>No recent logins attributed to an OpenVPN session.</State>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th scope="col">User</th><th scope="col">VPN Peer</th><th scope="col">Instance</th><th scope="col">Time</th></tr></thead>
                    <tbody>
                      {vpnLogins.slice(0, 15).map(ev => (
                        <tr key={ev.id}>
                          <td>{ev.vpnUsername || ev.actor}</td>
                          <td>{ev.vpnPeerIp || ev.ipAddress || "—"}</td>
                          <td>{ev.vpnInstance || ev.vpnType}</td>
                          <td>{date(ev.at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </div>
        )}
        <NocRecordsPanel
          domain="vpn-peer"
          title="NetBird & Site-to-Site VPN peers"
          description="Track WireGuard, NetBird, IPsec, and OpenVPN peers, endpoints, and tunnel readiness."
          user={user}
          revision={revision}
          statusOptions={["Online", "Degraded", "Offline", "Maintenance"]}
          referenceLabel="Tunnel / Peer IP or NetBird ID"
          referencePlaceholder="e.g. 100.64.0.12 · wg0"
          extraFields={[
            { key: "protocol", label: "Protocol", placeholder: "NetBird / WireGuard / IPsec" },
            { key: "endpoint", label: "Remote Endpoint", placeholder: "e.g. vpn-bkk.example" },
          ]}
          emptyMessage="No VPN or NetBird peers registered yet."
        />
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || "VLAN & IPAM"}</h1>
          <p>Manage site VLAN IDs, IPv4/IPv6 CIDR allocations, gateways, and subnet assignments.</p>
        </div>
      </div>
      <NocRecordsPanel
        domain="ipam-subnet"
        title="VLAN & Subnet Registry (IPAM)"
        description="Authoritative site-scoped VLAN and CIDR subnet inventory persisted in PostgreSQL."
        user={user}
        revision={revision}
        statusOptions={["Active", "Reserved", "Deprecated", "Exhausted"]}
        referenceLabel="VLAN & CIDR"
        referencePlaceholder="e.g. VLAN 100 · 10.20.100.0/24"
        extraFields={[
          { key: "vlanId", label: "VLAN ID", placeholder: "e.g. 100", type: "number" },
          { key: "gateway", label: "Gateway IP", placeholder: "e.g. 10.20.100.1" },
          { key: "utilizationPct", label: "Utilization %", placeholder: "0-100", type: "number" },
        ]}
        emptyMessage="No VLANs or IPAM subnets registered yet."
      />
    </div>
  );
}
