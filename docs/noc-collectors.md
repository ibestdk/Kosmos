# KOSMOS NOC Collectors & 24/7 Background Workers

This guide covers the built-in 24/7 NOC background automation worker and the ready-to-deploy external collector scripts under `scripts/collectors/`.

## Built-in 24/7 Background Worker (`NocBackgroundWorker`)

Enabled by default (`NOC_BACKGROUND_WORKERS_ENABLED=true`). Monitor live status via **NOC → Operations → Scheduled Tasks** or `GET /api/v1/noc/workers/status` (`Operator` / `Admin`):

| Job | Cadence | Behavior |
| --- | --- | --- |
| **Auto DNS Probes** | Every 5 min | Checks active `dns-probe` records (`Status != Paused`), updates latency & resolved IPs, and logs a `workflow-run` alert on `Healthy -> Degraded` transition. |
| **Auto Scheduled Reports** | Hourly check | Runs active `scheduled-report` records whose `intervalHours` (default `24`) has elapsed and logs the live executive digest to `workflow-run`. |
| **Warranty & License Expiry** | Every 12 hours | Scans `warranty` and `license` records expiring within 30 days (deduplicated every 7 days) and logs expiry reminders to `workflow-run`. |

## Ready-to-Deploy External Collectors (`POST /api/v1/ingest/noc-snapshot`)

All collector scripts require **Node.js 20+** with zero external npm dependencies and authenticate using a standard Kosmos Integration key (`X-Ingestion-Key`). Site binding is always enforced server-side from the integration key.

| Script | Collector Domain | Target KOSMOS NOC Menus |
| --- | --- | --- |
| `scripts/collectors/proxmox-collector.mjs` | `infrastructure` | Virtualization, Virtual Machines, Storage & Ceph |
| `scripts/collectors/k8s-collector.mjs` | `containers` | Nodes, Workloads & Pods, Persistent Volumes |
| `scripts/collectors/snmp-interface-collector.mjs` | `interfaces` | Interfaces & Ports |
| `scripts/collectors/external-db-collector.mjs` | `databases` | Database Monitoring (External Managed Databases) |

### Verify Locally (Dry Run)

```bash
node scripts/collectors/proxmox-collector.mjs --dry-run
node scripts/collectors/k8s-collector.mjs --dry-run
node scripts/collectors/snmp-interface-collector.mjs --dry-run
node scripts/collectors/external-db-collector.mjs --dry-run
```

### Example Cron Schedule (every 5 minutes)

```cron
*/5 * * * * PVE_URL=https://pve.internal:8006 PVE_TOKEN_ID=kosmos@pve!ro PVE_TOKEN_SECRET=... KOSMOS_URL=https://kosmos.example.org KOSMOS_INGEST_KEY=... /usr/bin/node /opt/kosmos/scripts/collectors/proxmox-collector.mjs
```
