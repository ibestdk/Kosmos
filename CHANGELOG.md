# Changelog

## v0.25.6

### Universal IP Country Flags + Globe Fallback & UI Polish
- **Universal `<IpWithFlag>` & `<Country>` Globe Fallback (`web/components/kosmos/country.tsx`):**
  - Display country flags alongside IP addresses across KOSMOS (Ingress 30-Day Forensic Logs, NetBird VPN Forensics & Dossiers, OPNsense Firewall & Inbound WAN IPs, Ingress Flow WAN Entry pills, Traffic by Country, Traffic Trace, Firewall Explorer, and Ingress Traffic Rank).
  - Automatically render a crisp **Globe icon** whenever an IP is private/internal or unresolved by GeoIP.
  - Enrich GeoIP country codes on `GET /api/v1/ingress/logs`, `GET /api/v1/netbird/forensics/flows`, `GET /api/v1/netbird/forensics/user-profile`, `GET /api/v1/traffic-trace`, `GET /api/v1/overview/firewall` (`inboundPublicIps`), and `GET /api/v1/noc/ingress-flow` (`inboundPublicIps`).
- **UI Polish & Auto-Updater Hardening:**
  - Fix inline checkbox alignment (`Suspicious / Attacks only`, `Anomalies only`) in compact filter bars, hide empty `-` User-Agent placeholders in Ingress Forensic Logs, and harden collapsed sidebar overflow styling.
  - Harden `ops/install-agent-autoupdate.sh` to remove stale exited `*_kosmos-*` renamed containers before `docker compose up -d --remove-orphans`.

### 9 New Dedicated Host Telemetry, Log Write, Disk Forecast, Firewall Peak & Ingress Rank Widgets
- **Granular Host Resource Widgets** (with live `/proc/diskstats` I/O & `/proc/net/dev` bandwidth):
  - `host-cpu` (**Host CPU Monitor**), `host-ram` (**Host Memory**), `host-disk` (**Host Disk & Storage**), `host-io` (**Host Disk I/O MB/s & IOPS**), `host-network` (**Host Network & Bandwidth RX/TX Mbps**).
- **Log Write Volume & Disk Exhaustion Forecast (`GET /api/v1/overview/host-telemetry`):**
  - `log-write-rate`: interactive selector (`1h / 2h / 4h / 8h / 12h / 24h / 7d / 14d / 30d`) charting ingestion volume & rate across Firewall, Ingress, NetBird, and Alerts using Rollup-accelerated queries.
  - `disk-forecast`: predicts whether disk will fill up, exhaustion risk % (`Low / Moderate / High / Critical`), days remaining, daily write velocity (GiB/day), retention steady-state ceiling, and per-table PostgreSQL footprint.
- **Firewall Peak Traffic Explorer (`GET /api/v1/overview/firewall-peak`, `firewall-peak-traffic`):**
  - Interactive `1h / 2h / 4h / 6h / 8h / 10h / 12h / 24h` chart highlighting exact peak connection timestamps, peak `conn/s`, and Passed vs Blocked volume.
- **Ingress Traffic Rank (`GET /api/v1/overview/ingress-rank`, `ingress-traffic-rank`):**
  - Ranked leaderboard across **Top Domains**, **Top Nodes**, **Top Client IPs** (with country flags/globe), and **Top Backends** with medal badges, share bars, 5xx counts, avg latency, and 1-click drill-down.

## v0.25.5

### Zero-Touch Operations: Server-Synced Agent Auto-Updater, Off-Host Encrypted Backup & Self-Health Watchdog
- **Server-Synced Agent Auto-Updater (ISO 27001-Safe Host Timer):**
  - Add authenticated `GET /api/v1/ingest/agent/version` (`X-Ingestion-Key`) and include running `"version"` on `GET /health/live` so the central KOSMOS Server acts as the single version Source of Truth (agents never upgrade ahead of the server).
  - Add `ops/install-agent-autoupdate.sh`: installs a hardened host-side `systemd` timer (`kosmos-agent-updater.timer`, 5-minute interval with random jitter) that reads the VM's existing `compose.kosmos-agent.yaml`, strictly validates SemVer, performs pull-before-swap (`docker pull` before touching compose or restarting), and keeps `/var/run/docker.sock` strictly outside agent containers.
  - Surface a 1-click copyable **Enable Server-Synced Auto-Update** command inside the Integrations key reveal card (`web/components/kosmos/admin.tsx`).
- **Automated Off-Host Encrypted Backup & Isolated Restore Drill Scripts:**
  - Add `ops/backup-kosmos.sh`: supports Full backups and `--slim` backups (skips raw `FirewallEvents` packets while preserving 100% of Rollups, Forensics, Alerts, Incidents, Assets, Users, Settings, and ISO 27001 audit logs), optional AES-256-CBC (`PBKDF2`) encryption, SHA-256 checksums, `rclone` off-host upload, local retention pruning, and `--install-timer` (daily 03:15).
  - Add `ops/restore-kosmos.sh --drill`: verifies SHA-256, decrypts if needed, restores into an ephemeral disposable PostgreSQL container without touching production, and prints row verification counts for ISO 27001 Restore Verification evidence.
- **Self-Health Watchdog Alerts (`backend/OperationsMonitor.cs`):**
  - Automatically raise deduplicated Operations Notices & outbound Notifications when any Ingress/NetBird agent misses heartbeats (`KOSMOS_AGENT_OFFLINE_MINUTES=3`) or when KOSMOS host VM disk/memory pressure exceeds thresholds (`KOSMOS_HOST_DISK_WARN_PCT=88`, `KOSMOS_HOST_DISK_CRIT_PCT=94`, `KOSMOS_HOST_RAM_WARN_PCT=92`).

## v0.25.4

### Pre-Aggregated Hourly Firewall Rollup Engine (Lambda Hybrid Architecture)
- **Compact Hourly Rollup Tables (`backend/FirewallRollups.cs`, Migration `V0254FirewallRollups`):**
  - Add `FirewallRollupHours`, `FirewallHourlyRollups`, `FirewallSourceIpHourly`, and `FirewallDestHourly` pre-aggregated hourly rollup tables designed to fit inside PostgreSQL shared buffers while retaining **30 days** of historical analytics (`FIREWALL_ROLLUP_RETENTION_DAYS=30`) even when routine raw `Firewall/Passed` packets are trimmed at 3 days.
  - Add **`FirewallRollupWorker`** background service that smoothly materializes closed UTC hours newest-first (backfilling `FIREWALL_ROLLUP_BACKFILL_DAYS=7` days in paced 1-hour slices) and finalizes each newly completed hour automatically with zero double-counting.
- **Lambda Hybrid Query Acceleration (24h / 3d / 7d Dashboards in Milliseconds):**
  - Upgrade heavy aggregate endpoints to transparently combine finalized hourly rollups (`< currentUtcHour`) with live current-hour raw `FirewallEvents` (`>= currentUtcHour`) whenever rollup coverage is ready, eliminating multi-gigabyte disk scans (`wa%` I/O spikes) on 24h / 3d / 7d queries while preserving exact real-time visibility:
    - `GET /api/v1/noc/ingress-flow` (OPNsense Firewall hop, HAProxy hop, and Inbound Public WAN IPs)
    - `GET /api/v1/overview/firewall` (Telemetry totals, Top Blocked & Top Repeated inbound IPs, Inbound Public WAN IPs)
    - `GET /api/v1/overview/connections` (World Map across `opnsense`, `haproxy`, `suricata`, and `other`)
    - `GET /api/v1/overview/connections/opnsense` (Unique source IPs, country counts, top destination ports, top destination hosts)
    - `GET /api/v1/overview/graphs/summary` (Firewall & Traffic Volume Area Graph, Gateways, and Treemap)
    - `GET /api/v1/traffic-countries` (24-hour Traffic by Country summary & IP table)
    - `GET /api/v1/overview/source-widgets/firewall-ports` & `GET /api/v1/overview/charts/{fw-volume,fw-actions,fw-directions,fw-block-heatmap,ids-volume,proxy-volume}`
  - Expose live rollup coverage metadata (`rollups: { hours, oldestHour, newestHour }`) on `GET /api/v1/noc/database/health` and add automatic 30-day rollup expiration to `RetentionWorker`.

## v0.25.3

### Beast-Mode Performance, High-Throughput Bulk Ingestion & Database Scale Engine
- **Adaptive Single-Flight `QueryCache` & `SignalRThrottle` (`backend/QueryCache.cs`):**
  - Add per-key `SemaphoreSlim` single-flight request coalescing + configurable TTL memory cache (`KOSMOS_QUERY_CACHE_SECONDS=15`) across heavy aggregate endpoints (`/api/v1/noc/ingress-flow`, `/api/v1/overview/connections`, `/api/v1/overview/connections/opnsense`, `/api/v1/overview/firewall`, `/api/v1/overview/haproxy`, `/api/v1/overview/graphs/summary`, `/api/v1/traffic-countries`, `/api/v1/overview/source-widgets/*`, `/api/v1/overview/charts/*`).
  - Eliminate thundering-herd PostgreSQL CPU spikes during synchronized 30-second auto-refreshes while staying transparent for small/fresh datasets.
  - Throttle SignalR `overview.changed` broadcasts from high-frequency Ingress and NetBird Router agents to at most once every 5 seconds per node.
- **High-Throughput Bulk Write Pipelines:**
  - Upgrade **OPNsense Syslog persistence** (`backend/OpnsenseSyslog.cs`) from EF Core `AddRange` to **Npgsql Binary `COPY`** (`500`-row batches, `8,192`-slot channel buffer) with automatic retry-safe deduplication fallback.
  - Upgrade **Ingress Batch** (`backend/IngressPlatform.cs`) and **NetBird Flow** (`backend/NetBirdForensics.cs`) ingestion from per-row SQL loops to single-round-trip PostgreSQL **`UNNEST` bulk `INSERT ... ON CONFLICT DO NOTHING`**.
- **Read Query & Index Optimizations (`V0253PerformanceIndexes`):**
  - Replace full-table `COUNT(*)` scans in `GET /api/v1/noc/database/health` with millisecond PostgreSQL `pg_class.reltuples` row estimates.
  - Merge `FirewallDashboard` top-blocked and top-repeated inbound IP scans into a single-pass PostgreSQL CTE.
  - Drop redundant `IX_FirewallEvents_SourceIp_ReceivedAt` B-tree index (100% covered by `IX_FirewallEvents_IpTimeline`) and add a lightweight BRIN index (`IX_FirewallEvents_ReceivedAt_Brin`) on `FirewallEvents("ReceivedAt")`.
- **Smart Tiered Chunked Retention (`RetentionWorker`) & Tuned PostgreSQL Defaults:**
  - Upgrade `FirewallEvents` retention from unchunked full-table deletes to index-ordered chunked deletes (`LIMIT 25,000` with automatic backlog drain scheduling) and tiered cutoffs: routine `Firewall/Passed` traffic defaults to **`3` days** (`FIREWALL_PASSED_RETENTION_DAYS`), `Firewall/Blocked` + `Dns` defaults to **`14` days** (`FIREWALL_RAW_RETENTION_DAYS`), while security/audit/proxy/gateway telemetry (`Suricata`, `HAProxy`, `Audit`, `Gateway`, `Kernel`, `OpenVPN`, `Configd`), `TrafficTraceEvents`, `NetBirdFlowEvents`, and ISO 27001 audit logs retain full **30–90 days**.
  - Add configurable high-throughput PostgreSQL tuning flags (`shared_buffers`, `effective_cache_size`, `work_mem`, `maintenance_work_mem`, `random_page_cost=1.1`, `effective_io_concurrency=200`, `max_wal_size=2GB`, `checkpoint_completion_target=0.9`, `synchronous_commit=off`, `shm_size`) in `compose.yaml` and `.env.example`.

## v0.25.2

### SOC Workspace Redesign (`SocSidebar` + Command Center)
- Add dedicated **`SocSidebar`** matching `NocSidebar` with 5 collapsible security domains (*Command Center*, *Detection & Telemetry*, *Threat & Forensics*, *Incident Response*, *Compliance & Audit*), instant menu filter, live Wazuh alert & open incident count badges, and a `Main menu` exit button.
- Redesign **`SOC Dashboard`** from a static link directory into a live Security Command Center featuring a 6-card Security KPI strip (Wazuh alerts, Critical Wazuh alerts, High/Critical Incidents, OPNsense Suricata/Firewall blocks, Ingress web attacks, NetBird VPN anomalies), proportional bar visualization for Most Frequent Wazuh Rules, Quick Triage shortcuts, and Security Workspace launcher cards.

### Built-In Wazuh Indexer CVE / Vulnerability Detection Poller
- Add server-side encrypted **`WazuhVulnPoller`** (`GET/PUT /api/v1/vulnerabilities/wazuh-config`, `POST /api/v1/vulnerabilities/wazuh-sync`, and `WazuhVulnPollerWorker`) that queries `wazuh-states-vulnerabilities-*` directly from Wazuh Indexer (OpenSearch) with automatic `search_after` pagination, asset identity resolution, and optional self-signed LAN TLS support.
- Add the **Wazuh Indexer CVE Sync** Admin configuration panel and **Sync CVEs now** button directly inside `Vulnerability Management` (`?view=soc-vulnerabilities`).

### Unified Global Search & Smart Command Palette (`Ctrl+K`)
- Unify the redundant toolbar `Jump... Ctrl+K` and `Search alerts...` inputs into one Spotlight-style **Global Search & Jump** bar backed by role-scoped **`GET /api/v1/search?q=...`**.
- Support instant smart-intent detection for IPv4/IPv6 (1-click *Investigate IP*, *NetBird Flows*, *OPNsense Firewall*), emails (*Suspect User Dossier*), and domains (*Web Catalog* & *30-Day Logs*), plus live matches across Ingress Routes, Nodes, NetBird Peers, Alerts, Assets, Incidents, CVEs, recent search history, and all NOC + SOC pages.

### Traffic by Country Visual Redesign
- Redesign `Traffic by country` (`?view=traffic-countries`) with a 4-card KPI strip, a toggle to hide private / IPv6 link-local (`fe80::`) noise, a clickable **Top 10 Countries Horizontal Bar Chart**, a **Searchable Country Chip Picker** (Top 15 + expand all), comma-formatted counts, per-IP **Block Rate % progress bars**, HTTP-safe **Copy IP** buttons, bordered **Investigate IP** buttons, and 1-click **Copy all IPs (OPNsense Alias)** export.

## v0.25.1

### Ingress & NetBird Agent Hardening
- **Traefik v3 API Pagination:** Paginate `/api/http/routers`, `/api/http/services`, and `/api/http/middlewares` via `X-Next-Page` (`?page=N&per_page=100`, up to 5,000 items) so large Traefik fleets (500+ routes) capture 100% of routers and router errors.
- **Real Client IP Behind HAProxy:** Automatically fall back to `Cf-Connecting-Ip`, `X-Forwarded-For`, or `X-Real-Ip` when Traefik's `ClientHost` is a private proxy/gateway address.
- **NetBird Router Netlink Conntrack Fallback:** Bundle `conntrack` in `kosmos-api` and automatically fall back from `/proc/net/nf_conntrack` to `conntrack -L -o extended` (Netlink) on Linux `-kvm` kernels compiled without `CONFIG_NF_CONNTRACK_PROCFS`, plus lightweight idle heartbeats so router version and Online status report continuously.
- **Verbose Agent Delivery Error Logging & Dynamic Version:** Log exact HTTP status codes, response excerpts, or network exceptions on snapshot/batch delivery failure, read `AgentVersion` dynamically from the compiled assembly version, support `NPM_LETSENCRYPT_DIR` for standalone Let's Encrypt mounts, and auto-strip accidental `Token `/`Bearer ` prefixes from NetBird API tokens.

### Expanded OPNsense Syslog Intelligence
- Add **HAProxy TCP/SNI passthrough** log parsing alongside HTTP proxy logs so TLS-passthrough frontends are accurately counted on the HAProxy tier.
- Add native parsers and Firewall Explorer filters for **`audit`**, **`gateways` (`dpinger`)**, **`kernel` (CARP HA Master/Backup failover & NIC link up/down)**, **`openvpn`**, **`resolver` (`unbound`)**, and **`configd.py`**.
- Aggregate and display **OPNsense Inbound Public WAN IPs** and live **WAN Gateway (`dpinger`)** health across `IngressFlowWidget` and the Firewall Dashboard widget.

### 4-Tier Live Ingress Flow, Integrations & Web GUI Polish
- **4-Tier Live Per-Node Ingress Traffic Flow:** Upgrade `IngressFlowWidget` to `Internet (WAN Public IPs) → OPNsense Firewall → HAProxy / LB → [traefik-1, traefik-2, K3s]` with Direct DNAT bypass lanes `OPNsense → [npm-prod, Other Sources]`. Fix per-provider/per-node `TrafficTraceEvents` attribution, replace false-alarm red with smart health thresholds (red only on offline or ≥5% 5xx; muted grey for unconnected lanes).
- **KOSMOS Version Badge & Agent Update Tracking:** Expose running KOSMOS version on `/api/v1/auth/me` and render a `v0.25.1` badge in the sidebar & status bar. Enrich `/api/v1/admin/integrations` with `serverVersion`, `agentVersion`, and `updateAvailable` so Integrations highlights `Up to date` vs `Update` per VM.
- **HTTP-Safe Clipboard Copy, Bottom-Left Toast Cards & UI Redesign:** Replace raw clipboard calls with an HTTP-safe `<textarea>` fallback helper across all copy buttons, add global bottom-left stacked popup Toast cards for all errors and status notices, fix dynamic per-integration deploy snippets on Create/Rotate, add semantic status & provider badge colors globally, redesign Integrations (`Rotate`/`Revoke` bordered buttons + KPI cards + connection health cards), and compact Ingress Fleet & NetBird Forensics filter bars with non-wrapping forensic columns.

## v0.25.0

### Unified Ingress Platform & 4-Mode `kosmos-ingress-agent`
- Add unified hardened sidecar agent mode (`ghcr.io/ibestdk/kosmos-api:0.25.0` with `command: ["ingress-agent"]`) supporting 4 providers: **`traefik`**, **`npm`**, **`k3s`**, and **`netbird-router`** with inode/offset log tailing, bounded local disk spool retry queue, Gzip batching, and edge secret redaction.
- Add high-throughput Gzip endpoints (`POST /api/v1/ingest/ingress/batch` & `POST /api/v1/ingest/ingress/snapshot`) with per-endpoint body limits (`1 MB` / `4 MB`, anti-zip-bomb guard) and dedicated `ingress-batch` rate limiter (`600 batches/min`).
- Add **Lightweight Attack Pattern Tagger** (`SQLi Probe`, `Path Traversal`, `Sensitive File Scan`, `Scanner UA`, `Auth Brute-Force`, `5xx Server Error`) across 30-day 100% full access log retention (`INGRESS_LOG_RETENTION_DAYS=30`).
- Add **Ingress Fleet & Config Audit** console (5 tabs):
  - **Agent Fleet Watchdog** (3-minute offline alerting, version & spool visibility across Traefik, NPM, K3s, and NetBird Router nodes).
  - **Web & Domain Catalog** across Traefik, NPM (zero-credential `/data:ro` + X.509 cert expiry), and K3s (dual auto-detect `networking.k8s.io/v1/ingresses` + `traefik.io/v1alpha1/ingressroutes` + `EndpointSlices` readiness), grouped by project folders (`/etc/traefik/config/<project>/*.yml`).
  - **Automated Config Audit Linter** (native router errors, missing TLS, exposed `api@internal`, K3s `0 Ready Endpoints`, expiring certs, stray `*.bak` files, cross-platform domain conflicts).
  - **Dual-Layer Node Parity & Sync Drift Comparator (`traefik-1` ↔ `traefik-2`)** comparing both Runtime Routes and Recursive YAML File Tree SHA-256 hashes, with **Safe Traefik `rsync` Sync Helper** (dry-run + apply skipping `*.bak` files).
  - **30-Day Forensic Access Logs** with "Suspicious / Attacks only" filtering and 1-click IP Investigation / Traffic Trace links.
- Upgrade **Ingress Flow Widget** (`GET /api/v1/noc/ingress-flow`) with real live Traefik, NPM, and K3s telemetry and direct navigation to `Ingress Fleet`.
- Add ready-to-deploy templates: `compose.traefik-agent.yaml`, `compose.npm-agent.yaml`, `compose.netbird-router-agent.yaml`, `k8s/kosmos-k3s-agent.yaml`, and Admin Integration enrollment snippets.

### NetBird VPN Pre-NAT Forensics & Security Hygiene
- Add pre-NAT Linux `nf_conntrack` collector (`provider=netbird-router` sharing `container:netbird-router` or `host` network namespace) and `POST /api/v1/ingest/netbird/flows` so KOSMOS attributes every internal (VLAN 204–210, SoftSquare 220, Office) and external (AWS RDS PostgreSQL/MSSQL, tocdb, Estar) connection back to the exact NetBird peer (`100.72.x.x`) and Authentik user email even when `masquerade: true` is enabled.
- Add **AWS RDS / Domain DNS-to-IP History Cache** (`NetBirdDnsCacheWorker`) resolving NetBird domain resources every 5 minutes for accurate 30-day database name attribution.
- Add **NetBird VPN Forensics & Audit** console (4 tabs): 30-day User & Peer Activity Explorer with CSV export, **Suspect User Forensic Dossier** with SHA-256 integrity hash & Markdown evidence export, Live Topology, and **Posture Hygiene Audit** (duplicate peer hostnames, dormant privileged peers >60d, outdated clients, unbound routers).
- Add automated VPN anomaly tagging (`Data Exfiltration Spike`, `Lateral Movement / Scan`, `Off-Hours DB Access`) and unify **IP Investigation** up to 30 days (`720h`) across OPNsense Firewall, Suricata, HAProxy, Ingress Access Logs, NetBird User Flows, and Wazuh.

### KOSMOS Host VM Health Widget & ISO/IEC 27001:2022 Compliance
- Add live **KOSMOS Host VM Health** sampler (`GET /api/v1/overview/host-health`) and dashboard widget (`kosmos-host-health`) displaying real-time CPU %, Load Average, RAM Used/Total GiB, Disk Used/Total GiB, Network RX/TX Mbps, PostgreSQL size/connections, uptime, and 10-minute rolling SVG sparklines.
- Add **ISO/IEC 27001:2022 Compliance & Audit Readiness** console (`GET /api/v1/compliance/iso27001/summary`), **ISO 27001 Readiness** dashboard widget (`iso27001-readiness`), Admin **Auditor Evidence Pack Export** (`GET /api/v1/compliance/iso27001/evidence-pack` with SHA-256 manifest), immutable **Control Review / Backup Drill Attestation Log**, and updated Annex A mapping in `docs/iso27001.md`.
- Add additive EF Core migration `V0250IngressVpnIsoPlatform` with 30-day forensic indexes and batched chunked retention cleanup.

## v0.24.0

### Dashboard UX, WorldMap Stability & Graph Analytics
- **Zero-Flicker WorldMap Panning While Animated:** Eliminated canvas blanking during pointer drag while flight-arc animations are running by preserving canvas pixel buffers unless dimensions change, keeping observers and `requestAnimationFrame` mounted across pans, and blitting base map + animated Thailand arcs synchronously on every frame.
- **Redesigned OPNsense Connection Insights Cards:** Replaced wrapped comma-separated text walls for `Unique source IPs`, `Top destination ports`, and `Top destination hosts (IP)` with a structured 3-column insight layout featuring KPI averages, ranked horizontal progress bars, well-known port service badges (`443 HTTPS`, `5355 LLMNR`, `5353 mDNS`, `53 DNS`, `22 SSH`, etc.), share percentages, country flags, monospace IPs, and one-click IP Investigation actions.
- **Visual Widget Picker Modal:** Replaced the plain `<select>` dropdown in Dashboard Customize mode with an interactive visual modal (`role="dialog"`) offering instant search, category filter tabs, placement status badges, and custom SVG thumbnail previews for every widget type.
- **10 New Live Graph & Diagram Dashboard Widgets** backed by `GET /api/v1/overview/graphs/summary` (real PostgreSQL telemetry with strict `Operate` role isolation on firewall traffic):
  - **Event Timeline** (`graph-timeline`) — chronological stream of recent alerts and incidents.
  - **Resource Usage Timeline** (`graph-usage-timeline`) — multi-series CPU, RAM, Disk, and Network Mbps utilization.
  - **Site Alerts & Health Bar Graph** (`graph-bar-sites`) — grouped site-level comparison of active alerts, problem assets, and healthy assets.
  - **Latency & Packet Loss Line Graph** (`graph-line-latency`) — dual-axis hourly avg/p95 latency (ms) and packet loss (%).
  - **Alert Severity Share Pie / Donut Chart** (`graph-pie-severity`) — interactive severity breakdown with hover readouts.
  - **Firewall & Traffic Volume Area Graph** (`graph-area-traffic`, Operate role) — layered area graph of Passed, Blocked, Suricata IDS, and HAProxy traffic.
  - **Neural Network Topology Diagram** (`graph-neural-topology`) — 4-layer animated synaptic diagram (`Edge & Gateways → Services & Sites → Monitored Assets → Alert Signals`) with interactive node path highlighting.
  - **NOC/SOC Operational Posture Radar Chart** (`graph-radar-posture`) — 6-axis spider chart scoring Asset Health, Service SLA, Alert Hygiene, Link Quality, Probe Health, and Pipelines.
  - **Fleet Availability & SLA Radial Gauge** (`graph-gauge-sla`) — dual semi-circle gauges for fleet health and service SLA %.
  - **Event Concentration Treemap** (`graph-treemap-sources`) — proportional treemap highlighting top alert and traffic concentration sources.

## v0.23.0

### NOC & Network Operations Platform
- Add full-stack NOC operational views across all 101 NOC routes with PostgreSQL-backed `NocRecords`, live topology & service dependency maps, latency/packet-loss history charts, NetBird peer availability, and built-in read-only Proxmox VE & Kubernetes/K3s live pollers.
- Add animated Ingress Traffic Flow widget (`Internet → Firewall → Traefik / NPM / K3s / Other`), animated WorldMap origin arcs to Thailand with country-to-IP drill-down, 6 dedicated per-source WorldMap widgets (Wazuh, OPNsense Firewall, Suricata, HAProxy, Login Audit, All Sources), and SignalR live event pulse animations.
- Add Enterprise NOC operational capabilities:
  - **Built-in Synthetic Monitoring & SSL/API Active Prober** with 48-bar uptime strips.
  - **Interactive Switch Port Faceplate Matrix** & clickable 42U Rack drill-down.
  - **Live Service Status Page** with 30-day uptime bars and active maintenance banners.
  - **NOC Incident War Room** & automated blast-radius correlation view.
  - **Multi-ISP WAN Failover Graphic** & 24-hour latency/packet-loss heatmap.
  - **Visual IPAM & 256-slot Subnet Utilization Map** with conflict and exhaustion detection (`/noc/network/vlan-and-ipam`).
  - **Live Network Diagnostics & Deep TLS Certificate Inspector Workbench** (5-sample TCP latency/jitter, DNS A/AAAA/CNAME, live `SslStream` TLS chain/SAN inspector with SSRF protection).
  - **Capacity Forecasting & Days-to-Full Linear Regression Predictor** (`GET /api/v1/noc/capacity/forecast` with SVG actual vs 30-day trend projection).
  - **Network Config Backup Diff Viewer & Golden Baseline Drift Detection** (SHA-256 versioning, Golden Baseline promotion, unified & side-by-side LCS diff).
  - **Automated NOC Shift Handover Command Board** with immutable sign-off log, Markdown export, print view, and NOC Executive SLA/Incident Report.

### SOC & Cybersecurity Operations
- Add **SOC Workspace**, **Event Search** with independent source filters and inline evidence previews, **Observed Detections** with latest observed rule timestamps, actionable queue totals, triage shortcuts, and return-to-queue filter preservation.
- Add **OPNsense & Suricata evidence presets**, per-page Suricata signature breakdown, source/receipt timestamps on **IP Investigation**, client-side **IOC import preview**, and Admin-only **Activity Audit** actor/action/UTC period filters.
- Add shared read-only **Incident Cohort Metrics** (`GET /api/v1/incidents/metrics`), **Post-Incident Review** template, **Structured Incident Follow-Ups**, and explicit **Review-Ready Lifecycle** (`None → ReadyForReview → Reviewed`).
- Add **Wazuh 4.12 Vulnerability Inventory** end-to-end: enrolled exporter streams, bounded snapshot staging & transactional finalization (`WazuhSnapshotRules`, `WazuhInventoryProjection`), default-deny **Vulnerability Site Grants**, and the **Vulnerability Management** SOC menu.

### Core Platform & Operations
- Add standalone **KOSMOS Engineering Command Center** web app (`command-center/`) with real-time SSE, GitHub Project `#1` sync, optional HMAC-SHA256 webhooks, and per-agent heartbeat monitoring.
- Add verified PostgreSQL restore drill history, GitHub Project `#1` CHECK reconciliation (`scripts/check.mjs`), and five additive EF Core migrations (`LatencyPacketLossTelemetry`, `NocPlatformRecords`, `VulnerabilitySiteGrants`, `IncidentFollowUpsAndReviewState`, `WazuhVulnerabilityInventory`).

## v0.22.5

- Publish a PostgreSQL 17.12 image that uses Debian setpriv in place of gosu, preserving the existing data mount.
- Verify that an upgrade from the upstream PostgreSQL 17 image reuses the original cluster and retained records.

## v0.22.4

- Update Caddy to 2.11.9 and the optional MaxMind GeoIP updater to 8.0.0.
- Remove npm and npx from the deployed Web image. Build-time npm workflows are unchanged.

## v0.22.3

- Show recent IP evidence before counting matches in Incidents. Load exact source totals on demand.

## v0.22.2

- Speed up incident IP evidence searches with a covering PostgreSQL index and load full firewall events only after selecting the latest 100.

## v0.22.1

- Search for IP events and attach investigation evidence directly from the incident page.

## v0.22.0

- Add Incident SOC Triage for linked OPNsense, Suricata and HAProxy evidence, with analyst review and analysis history.

## v0.21.2

- Show GeoIP country flags beside public IPs in the OPNsense firewall, HAProxy traffic and Connection Origins widgets.

## v0.21.0

- Add OPNsense origin action and category filters, unique source counts, destination rankings and policy-window comparison.
- Add an optional MaxMind GeoLite2 updater using account and license secret files.

## v0.20.0

- Support a secondary GeoLite2 or DB-IP country and ASN database with source attribution and conflict visibility.
- Add country flags and status colors, and paginate and export all observed IPs for a country.

## v0.19.0

- Added audited backend-to-asset bindings and application access log evidence to Traffic Trace.
- Added a country and source IP view for inbound firewall events.

## v0.18.0

- Added Traefik ingestion and Traffic Trace search with request ID correlation to HAProxy.
- Updated .NET dependencies to address published security advisories.

- Preserve explicitly logged HAProxy request identifiers for future traffic correlation.

## v0.17.8

- Render Login Audit country flags from bundled SVG assets on Windows and other platforms.

## v0.17.7

- Accept explicitly configured HTTP origins for OPNsense OpenVPN audit and identify redirect responses in Connection status. HTTPS remains supported.

## v0.17.6

- Display tunnel and peer addresses together, with country flag, VPN type and certificate Common Name in login audit. Recognize OpenVPN transport prefixes on peer addresses.
- Add an administrator connection status page and restyle Settings tabs.

## v0.17.5

- Added optional OPNsense OpenVPN attribution for successful logins using a unique active tunnel session. Saved VPN identity and peer IP in the administrator authentication audit.

## v0.17.4

- Added NOC entry points for incident investigation and post-incident review, with recorded resolutions visible in the closed-incident list.
- Added host throughput and hardware utilization views to the NOC sidebar.
- Improved the admin authentication audit display with reported browser and OS, observed location and network. Public IP geolocation skips private and other non-public addresses.
- Added an incident report with matching totals and resolution times for the current page.

## v0.17.3

- Built a rotating 3D Andromeda scene for sign-in with layered spiral arms, dust lanes, a luminous core and foreground stars. Removed the photograph and kept the glass card icon-free.
- Added a CSS fallback for devices without WebGL.

## v0.17.2

- Replaced the procedural sign-in backdrop with an Andromeda photograph, displayed in the Three.js scene with subtle parallax and a static fallback.
- Removed the icons from the sign-in card.

## v0.17.1

- Redesigned sign-in with a Three.js galaxy, a frosted glass card, and layouts for desktop and mobile.
- Added a static background for browsers without WebGL. The 3D scene supports pause and reduced motion, and stops rendering in background tabs.

## v0.17.0

- Added a dedicated NOC workspace at `/noc` with 17 expandable sidebar groups, shareable pages and a main-menu shortcut.
- Added a NOC dashboard and live fullscreen wallboard. Existing alert filters, incident records, firewall data, service checks, and on-call tools are available from the NOC menu.
- Added My Incidents and Major Incidents filters. Sidebar pages for future integrations are marked Planned.
- Existing `?view=noc` bookmarks continue to open the network device inventory.

## v0.16.0

- Added a Threat Intelligence dashboard for matching an IP watchlist with inbound OPNsense records, Suricata alerts, HAProxy traffic and Wazuh alert groups.
- Added a GeoIP country map with a Thailand filter, source counts, watchlist search and links to the IP Investigation timeline.
- Added administrator-only indicator imports and removal with audit records. The watchlist table is created by the standard upgrade migration.

## v0.15.0

- Assign HTTP/HTTPS checks to Headquarters and up to eight external Docker probes. Service Impact shows each location's status, response times, sampled uptime and TLS history.
- Send distinct Network notices for single-site outages, multi-site outages, service recovery, and probe disconnects or reconnects.
- Deploy outbound-only probes using the standalone Compose asset, individual rotatable credentials and a target-origin allowlist per deployment.
- Automatic database migration preserves existing checks, results and alert state as Headquarters observations.

## v0.14.0

- Added HTTP/HTTPS uptime checks configured through Service Impact, including status, timeout, interval and consecutive failure/recovery thresholds.
- Added uptime history, response-time charts and TLS expiry for validated HTTPS connections.
- Added outage and recovery notifications through existing Network channels with links back to the service.
- Added an automatic Compose migration and support for explicitly approved private check origins.

## v0.13.0

- Added a Service Impact view with service owners, exact HAProxy mappings, HTTP and dependency charts, and a combined HAProxy, Zabbix and Wazuh evidence timeline.
- Linked HAProxy notifications to matching services in their original observation window. Operators can attach selected evidence to an incident and assign it to the service owner.
- Refreshed the shared console and login interface, added keyboard-accessible mobile navigation and reduced redundant API requests during live updates.
- Added a Compose-managed migration for service mappings, owners and incident evidence.

## v0.12.0

- Added GUI-managed HAProxy 5xx rate, repeated Suricata alerts, firewall block burst, and firewall multi-port rules.
- Added historical previews with cooldown simulation, severity, audited rule changes and links to matching firewall events.
- Reused existing Network notification subscriptions and severity thresholds. Legacy firewall environment rules continue unless their matching type is configured in the GUI.
- Added a Compose-managed database migration for network rules and notice evidence.

## v0.11.0

- Added 20 optional dashboard charts for OPNsense, Suricata, HAProxy, Wazuh, Zabbix, asset metrics, incidents and sign-ins.
- Added chart data tables, Bangkok time labels, and an hourly firewall block heatmap.
- Added an operator-only Firewall view with normalized Firewall, Suricata and HAProxy records, exact IP and event filters, cursor pagination and a source IP investigation shortcut.
- Expanded dashboard capacity for the new widgets while keeping existing saved layouts compatible. This release uses the existing database schema.

## v0.10.0

- Added IP Investigation for Firewall, Suricata, HAProxy and Wazuh. Operators can select timeline records and attach them to a new or existing incident.
- Added separate dashboard widgets for blocked destination ports, Suricata signatures, HAProxy errors and p95 latency, Wazuh rules, active Zabbix problems by site, open incident status, and sign-in outcomes.
- Dashboard editing now inserts a widget into occupied space by moving the conflicting widgets down. Added a move-to-top control and keyboard shortcut.
- Added a collapsible, resizable desktop sidebar with browser-local preferences.
- Compose applies the incident evidence migration automatically. Keep the existing database volumes, certificates and environment settings.

## v0.9.0

- Added an OPNsense source to the Connection origins map for inbound firewall records.
- Added linked DB-IP attribution on the map and Login Audit when a DB-IP database is loaded.
- Uses the existing database schema and reads previously received firewall events.

## v0.8.0

- Added the HAProxy traffic widget for standard HTTP access logs over OPNsense syslog.
- Added optional firewall block-burst and multi-port notices, with configurable thresholds and notification routing.
- Added a database migration for sanitized HAProxy event metadata.

## v0.7.0

- Added optional direct OPNsense syslog over mutual TLS for firewall records and Suricata EVE alerts.
- Added an Overview widget for firewall blocks, repeated inbound IPs, and recent activity filtered by source IP.
- Added an automatic PostgreSQL migration for normalized firewall events and a 30-day retention policy.
- Included the optional `compose.opnsense.yaml` in the release assets and deployment bundle.

## v0.6.2

- Published the application source under the MIT License and added attribution for the bundled map data.
- Added standalone Compose and environment template downloads to tagged releases.
- Continued using the existing database schema.

## v0.6.1

- Moved landing page and public documentation source to the private KosmosCore-Web repository, with an independent build and release workflow.
- The application continues to publish its Docker deployment and operator runbooks from this repository.

## v0.6.0

- Renamed the application display name to KOSMOS core and updated sign-in, setup, browser metadata and notification copy.
- Added the product landing and searchable documentation sites with guided installation, integrations, response and upgrade material.
- Uses the existing database schema and deployment image names.

## v0.5.1

- Updated dark appearance with a near-black workspace, neutral panels and controls, and warm accents for primary actions. The Kosmos galaxy remains on sign-in and Overview.
- Retained theme preferences and the existing database schema.

## v0.5.0

- Added one-time HTTPS first-administrator setup and a guided installation checklist for sites, integrations and notifications.
- Added administrator-managed destinations for SMTP email, Microsoft Teams Workflows, Slack, LINE Messaging API, Discord, Telegram, Google Chat, PagerDuty and signed HTTPS webhooks.
- Added encrypted destination credentials, paused-by-default channels, explicit test sends, severity and event filters, and durable delivery history with retry.
- The Compose migration adds notification records and preserves existing deployments. Use the updated Compose file to configure setup tokens, SMTP, and approved webhook hosts.

## v0.4.0

- Admins can select compatible OpenRouter free or paid models and a fallback, set budgets, require Zero Data Retention routing, and control automatic triage in Settings.
- Added TLS-only, write-only API key storage protected by the API key ring. Existing environment configuration continues to work until changed in the UI.
- Paid routing now requires explicit approval for GUI-managed settings. Free requests use zero-price provider filters, and paid attempts reserve budget before any provider call.
- The Compose migration adds OpenRouter settings and AI policy metadata while preserving existing incident and analysis history.

## v0.3.0

- Added an operations desk for cross-source alert suggestions, daily on-call routing, escalation, and incident acknowledgement and checklists.
- Added asset dependencies, estimated service availability with observed-minute coverage, SLO burn, and links from affected incidents to services.
- Added optional budgeted high-priority AI triage, source-alert links, and recorded Operator decisions on recommendations.
- Added pipeline and restore monitoring, optional HTTPS forwarding for notifications and audit records, and an isolated backup restore verifier.
- The Compose migration adds operations records and preserves existing incidents. Use the updated Compose file to configure the new optional integrations.

## v0.2.3

- The galaxy on the sign-in screen slowly rotates. Pause or resume it beside the theme switch. The scene stays still when the browser requests reduced motion.
- This patch uses the existing database schema.

## v0.2.2

- Look out over a spiral galaxy from the sign-in page and the Overview header. The responsive view works in dark and light appearance.
- The web image includes the optimized artwork. An upgrade uses the existing database schema.

## v0.2.1

- Applied the Kosmos visual identity throughout the web app, including the orbital sign-in artwork, wordmark, browser icon, dashboard, and map palette.
- Made the dark and light appearance switch available on the sign-in page and kept the preference across sign-in, sign-out, and reload.
- This patch uses the existing database schema.

## v0.2.0

- Added the Connection origins world map to Overview. It aggregates Wazuh source IPs by country, with an administrator-only sign-in view and a separate Unknown origin count.
- Added personalized desktop and mobile dashboard layouts. Users can add, remove, move, resize, reset and save widgets. The new PostgreSQL migration preserves existing operational data.

- Added a release recovery workflow for existing tags, with bounded private registry retries and authenticated image pull verification. Already published images are reused only when their source revision matches.

## v0.1.1

- Separated the PostgreSQL migration and API roles. The API role cannot modify audit history or migration records directly.
- Moved audit expiration to a bounded database routine and indexed authentication IP lookups.
- Added structured API request logs with route templates, status, timing, actor and connection evidence. Gateway runtime logs omit request headers and query values.
- Added an HTTPS OIDC verification fixture for group mapping and authentication audit evidence.
- Upgrade from 0.1.0 by retaining the database password and setting a new KOSMOS_APP_DB_PASSWORD. Use the updated Compose file before pulling.

## v0.1.0

- Added a private GitHub repo with feature PRs, versioned images and release notes.
- Shipped a Next.js operations dashboard with live updates, asset freshness, alert triage, incident management, and integration administration.
- Added v1 Zabbix/Wazuh ingestion, persisted delivery deduplication and bounded job retries, out-of-order recovery protection, and sample telemetry.
- Added local role-based sign-in, Authentik OIDC group mapping, audit evidence and export, optional GeoIP, and ISO/IEC 27001 control mapping.
- Added optional OpenRouter analysis with model configuration, evidence validation, usage tracking, cache and daily/monthly budgets.
- Added automatic EF Core migrations, deployment and backup procedures, demo data, and PostgreSQL-backed validation.
