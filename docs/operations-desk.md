# Operations desk

## Triage and on-call routing

Triage suggests Zabbix and Wazuh alerts seen within 30 minutes on the same registered asset. The list considers the last 24 hours, excludes suppressed or already linked alerts, and shows up to 50 pairs. Identical hostnames at separate sites are independent. When sources create separate identities for one host, link the identities in the asset detail as an administrator. An Operator confirms the pair to create an incident. Temporal proximity is a lead for investigation; use the source events to establish cause.

An administrator sets recurring UTC coverage by the hour. The start is inclusive and the end is exclusive. Equal times cover all 24 hours. A shift requires different primary and escalation accounts with Operator or Admin access. Replacing a time range overrides existing slots. High and critical incidents are routed when a shift is active. A preassigned owner takes precedence. If the incident is unacknowledged when the configured timer expires, the escalation contact receives a notice. The times and contacts attached to already routed incidents are kept when the coverage schedule changes. Operators acknowledge explicitly and work through the response checklist on the incident page.

In-app notices are available without an external service. Configure `OPERATIONS_INSTANCE_ID`, `OPERATIONS_NOTIFY_URL`, and `OPERATIONS_NOTIFY_TOKEN` to route notifications through a trusted HTTPS collector such as a private n8n workflow. The webhook receives `{ instance, notices }` and each item includes `key`, `kind`, `message`, `recipient`, `incidentId`, and `at`. Route notices with a recipient to the named duty account and shared health notices to the operations channel. Accept a batch with a 2xx response only after storing or enqueueing it durably. Deduplicate by `instance + key`, and limit membership of the destination to the appropriate personnel. Unsent retained notices can be delivered when the integration is enabled.

## Service dependencies and availability

### End-to-end uptime

Open a service in **Operations desk → Service health**, then choose **Add HTTP check** in **End-to-end uptime**. Set the endpoint, expected HTTP status, interval, timeout, failure threshold, recovery threshold and notification severity. A new check starts paused unless you select **Enable check**.

**Headquarters** runs checks from the KOSMOS API container. Select Headquarters and up to eight registered external probes per check. Select a location in Service Impact to see its response times, TLS certificate expiry and diagnostic outcomes. **Sampled uptime** divides successful results by completed successes and failures. Blocked targets and periods without observations appear as **Unknown**.

Each location applies the consecutive failure and recovery thresholds independently. An initial healthy baseline is quiet. One confirmed Down with every other location Up produces a single-site outage. Two or more confirmed Down produce a multi-site outage. Recovery requires all assigned locations to report Up. These notices use the check's severity. A previously connected probe missing for 90 seconds becomes Offline and its locations report Unknown. Probe disconnect and reconnect have their own High-severity notices. All notices appear in **Operations desk → Triage** and use existing **Network** notification channels.

Public endpoints can use standard HTTP and HTTPS ports. Private endpoints require an exact origin and its approved address in the API environment. Update the release Compose file before adding this variable to the environment of an existing deployment. For example:

```dotenv
KOSMOS_UPTIME_INTERNAL_TARGETS=https://storefront.internal=172.16.209.24,http://health.internal:8080=172.16.209.25
```

Use DNS names that resolve to the configured private IP from the checking container. The checker connects only to the vetted address. Redirects, embedded credentials, query strings, loopback and link-local addresses are disallowed. Use the final URL and a publicly trusted certificate or a CA trusted by the checking container.

#### Deploy an external probe

1. In **Operations desk → Service health → End-to-end uptime → Manage probes**, create a probe and copy the one-time token.
2. Download `compose.uptime-probe.yaml` from the KOSMOS release onto the external Docker host. Create a protected `.env` in the same directory.

   ```dotenv
   KOSMOS_PROBE_SERVER=https://kosmos.example.com
   KOSMOS_PROBE_TOKEN=<one-time token>
   KOSMOS_PROBE_TARGET_ORIGINS=https://storefront.example.com,https://api.example.com
   ```

3. Start it with `docker compose -f compose.uptime-probe.yaml up -d`. The probe polls over HTTPS with certificate verification and publishes no inbound ports. If a private target is needed, configure its approved origin and address on this probe with `KOSMOS_UPTIME_INTERNAL_TARGETS` as well.
4. Once **Manage probes** shows **Online**, edit a check and select the new location. Keep **Headquarters** selected for a direct comparison. Rotate the token from **Manage probes** and recreate the probe container whenever you replace its credential.

Operators can open a service in **Operations desk → Service health** to see its impact. Administrators can use **Configure impact** to set a service owner and map exact firewall and HAProxy backend names. The mappings provide service context for monitored traffic and leave dependency-based availability history intact.

HAProxy network notices link to each matching service in their original observation window. The service view shows HTTP 5xx rate and p95 timing for 2xx and 3xx responses by backend, sampled dependency health, and Zabbix and Wazuh alert groups on assigned assets. Use the time and source filters to investigate related events.

Select timeline records to create or update an incident. KOSMOS retains normalized evidence snapshots alongside the incident and links selected Zabbix or Wazuh alert groups. New incidents use the configured service owner when available. For an existing incident, select the assignment option to hand it to the service owner.

An administrator registers a service and selects required assets at one site. Send regular `heartbeat` events with Healthy, Problem, or Unknown per monitored asset. A minute is Problem if a required dependency has a fresh Problem status, Healthy if every dependency has a fresh Healthy status, and Unknown otherwise. The StaleMinutes setting controls freshness. Availability divides healthy minutes by known minutes. Unknown and uncollected minutes reduce coverage and are visible alongside availability. This estimates dependency health and should be paired with an end-to-end heartbeat for user-facing service checks.

The desk shows the trailing 30-day availability percentage, coverage, and error budget consumption over one hour and six hours. Sustained burn at 6× across both windows requires at least 80% of their minutes to be known. A missed trailing target requires at least 60 elapsed minutes and 80% coverage. Samples start when monitoring is configured. Changing the dependency list restarts sampling history. Incidents list the services whose registered dependencies are affected.

## Threat Intelligence

Open **Threat Intelligence** from the sidebar as an Admin or Operator. Use the time range and **Origin country** dropdown or click a highlighted country on the map. The map counts distinct watched source IPs found in the selected time range. Countries come from the configured GeoIP database. Unresolved addresses appear under **Unknown origin**. Wazuh counts represent alert groups.

Administrators can choose **Import indicators** and paste up to 100 exact IPv4 or IPv6 addresses per batch. Use a label and record the publisher or report URL. The registry holds up to 1,000 IPs. Imports skip duplicates and keep the original source. Imports and removals are recorded in the audit log. Indicators are manually supplied, and the dashboard reads local telemetry without fetching URLs or scanning hosts.

Select an address to open **IP Investigation** and examine the underlying Firewall, Suricata, HAProxy and Wazuh records. An IP match is evidence to investigate. GeoIP indicates an approximate network location.

## AI triage

Configure OpenRouter and approve the bounded evidence policy before turning on automatic triage in **Settings → OpenRouter**. Deployment-managed installations can use `OPERATIONS_AUTO_TRIAGE=true`. The worker queues one analysis for each high or critical real incident opened within the previous 24 hours while it remains open. It reuses the existing budgets, provider validation and redaction boundaries. An Operator can open the evidence alerts from the result and approve or reject the current analysis recommendations. This creates an audit entry; execution and recovery remain part of the incident workflow.

## Pipeline and audit

Send periodic heartbeats from Zabbix and Wazuh for continuous ingestion coverage. `OPERATIONS_INGEST_STALE_MINUTES` defaults to 30. Integrations without recent deliveries, failed deliveries or an old queue, forwarding lag, and overdue restore drills appear under Pipeline health. Active issues produce an in-app notice at most once per UTC day per condition. Keep an external monitor on Kosmos's `/health/ready` endpoint to detect a complete outage.

Use a stable, unique `OPERATIONS_INSTANCE_ID`, `OPERATIONS_AUDIT_URL`, and `OPERATIONS_AUDIT_TOKEN` for an independently controlled HTTPS audit collector with standard certificate validation. It receives `{ instance, records }` with existing Activity records, including authentication metadata. Authorize access and retention for those fields before enabling forwarding. Return 2xx only after durable receipt and deduplicate by `instance + record.id`. Kosmos retries records without receipts, including retained history on first activation. Local audit records remain subject to configured retention. Use the Docker log driver or an off-host log shipper for structured API request and gateway logs, which use a separate stream.

## Restore verification

Use the backup procedure in the [operator runbook](operations.md). Schedule the following command with the deployment's job runner against a custom-format dump. It creates an isolated disposable PostgreSQL 17 container without network access or published ports and checks that the restored schema and core records are readable.

```bash
node scripts/verify-restore.mjs /backups/kosmos.dump
```

After a successful check, an administrator records the evidence in Pipeline health. To record automatically, set `KOSMOS_URL`, `KOSMOS_ADMIN_USERNAME`, and `KOSMOS_ADMIN_PASSWORD` from a protected secret source and pass `--record "backup-archive-reference"`. The scheduling and credentials belong to the deployment. `OPERATIONS_RESTORE_INTERVAL_DAYS` defaults to 90.
