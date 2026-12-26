# KOSMOS core

KOSMOS core is an open-source, AI-assisted SOC and NOC hub built for the open-source community and organizations with limited IT resources. Its goal is to help a small team—even two or three people—protect and monitor systems without needing a large team on duty around the clock. It brings signals together so operators can quickly discover incidents and investigate where they happened, who was involved, and what happened and how, as far as the available evidence allows.

Kosmos supports one organization with multiple sites and environments. It accepts normalized Zabbix and Wazuh events from n8n, tracks alerts and incidents, and can assist with incident analysis in Thai. Its AI concept is not limited to any one provider or model; the current implementation uses OpenRouter for optional analysis. The project is available under the [MIT License](LICENSE).

[Product website](https://kosmoscore.app/) · [Documentation](https://docs.kosmoscore.app/) · [Website source](https://github.com/ibestdk/KosmosCore-Web)

Engineering coordinators can run [GitHub Projects sync](docs/project-sync.md) as part of CHECK.

## Start with Docker Compose

Download `compose.yaml` and `kosmos.env.example` from the [latest release](https://github.com/ibestdk/Kosmos/releases/latest). They are pinned to that release. The deployment bundle also includes operator runbooks and samples.

```bash
cp kosmos.env.example .env
# Set the two database passwords in .env before starting Compose.
docker compose pull
docker compose up -d
```

Set `KOSMOS_DB_PASSWORD` and `KOSMOS_APP_DB_PASSWORD` in `.env` to distinct randomly generated passwords before running Compose. The first is for PostgreSQL and the migrator. The second is for the restricted web API role. For example, on a system with OpenSSL use `openssl rand -hex 32`. On Windows use `[Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))` and copy it into the file. Protect `.env` with your host's filesystem permissions. If your registry returns an access-denied error, use a GitHub account and token with read access to both GHCR packages, or use the source build below. The first start initializes PostgreSQL and runs EF migrations before the API starts. Open `http://localhost:8080`. The example settings bind to loopback and allow HTTP explicitly for local evaluation.

Build from source using `docker compose -f compose.yaml -f compose.build.yaml up -d --build` in a repository checkout. Node.js 24, .NET 10 SDK, Docker with Compose, and the EF tool manifest are the development toolchain. Docker images contain runtime dependencies. The release bundle includes the default Compose deployment and examples.

### Initial administrator

For HTTPS deployments, set an installation token and open the browser setup wizard to create the first administrator, site, and notification channels. See [first setup and notifications](docs/setup-notifications.md). The CLI below is available for headless and local deployments.

Use a strong, unique password. Pass it to a single bootstrap invocation from your shell environment. The command refuses to create a second initial administrator.

```bash
read -rs -p "Initial admin password: " ADMIN_PASSWORD; printf '\n'
export ADMIN_USERNAME=admin ADMIN_PASSWORD
docker compose run --rm --no-deps -e ADMIN_USERNAME -e ADMIN_PASSWORD api bootstrap-admin
unset ADMIN_PASSWORD ADMIN_USERNAME
```

On PowerShell use `$env:ADMIN_USERNAME='admin'` and `$env:ADMIN_PASSWORD=Read-Host 'Initial admin password' -MaskInput`, run the same Compose command, then clear both variables. Sign in with the initial administrator. Settings can create local Viewer, Operator, and Admin users.

### Demo

Run `node scripts/demo.mjs --seed` after setting `KOSMOS_ADMIN_USERNAME` and `KOSMOS_ADMIN_PASSWORD` for an administrator. If needed, set `KOSMOS_URL` to the deployment origin. The simulator creates a separate site and credentials for the demonstration. It sends Proxmox, OPNsense, Cisco, Windows and Linux events, including a duplicate, late Zabbix problem, recovery, Wazuh alert grouping, heartbeats and metrics. Use `node scripts/demo.mjs --reset` or **Settings → System → Demo data** to remove demo records. Reset preserves the audit trail. There is no automatic demo insertion.

### Connect n8n, Zabbix and Wazuh

Create a site in Settings, then create an integration for each combination of source, source instance and site. Store the one-time key in an n8n header credential named `X-Ingestion-Key`. Import `examples/n8n-normalized-zabbix.json`, update its target URL, and attach credentials to the inbound webhook and outbound HTTP Request node. The example forwards a normalized envelope. Duplicate the flow for Wazuh and change its target to `/api/v1/ingest/wazuh`. Use per-source transforms for your Zabbix and Wazuh versions and route telemetry separately to `/heartbeat` or `/metrics`.

```bash
curl --fail-with-body http://localhost:8080/api/v1/ingest/zabbix \
  -H "Content-Type: application/json" -H "X-Ingestion-Key: $ZABBIX_KEY" \
  --data-binary @examples/zabbix-problem.json
```

Set the sample's `sourceInstance` to the configured instance and use a new `externalEventId` for each distinct delivery. The examples in the repository use static timestamps. The simulator generates current timestamps. See [the v1 contract](docs/ingestion.md), [JSON Schema](contracts/ingestion-v1.schema.json), and [OpenAPI](contracts/openapi.json).

### Customize Overview

Select **Customize dashboard** to add or remove widgets. Drag a widget by its handle and resize it from a corner. The handle also accepts arrow keys for movement and Shift + arrow keys for resizing. Desktop and mobile positions and dimensions are saved separately to your Kosmos account. Adding or removing a widget applies to both layouts. Select **Save layout** to apply changes, or **Reset to default** to restore the original arrangement in the draft.

### Connect OPNsense directly

The optional TLS syslog receiver accepts OPNsense firewall logs and Suricata EVE alerts. Add **OPNsense firewall** in **Overview → Customize dashboard** to see blocked and repeated inbound sources and drill into recent events. See [Direct OPNsense syslog](docs/opnsense.md) for the Compose overlay and certificate setup.

**Connection origins** displays country totals for Wazuh alert groups by source IP. Operators and administrators can switch to **OPNsense** for inbound firewall records. Administrators can switch to **Sign-ins** for countries recorded in the login audit. The map uses the local GeoIP database. Unmapped addresses and addresses outside the 1,000 most frequent for Wazuh or OPNsense count toward **Unknown origin**.

In **Customize dashboard**, choose widgets by system. Drop a widget into an occupied position to move overlapping widgets down, or use **Move to top**. Desktop and mobile layouts are saved separately. Use the divider beside the desktop sidebar to resize it, or the sidebar toggle to collapse it.

**IP Investigation** is available to operators and administrators. Open it from the sidebar or by selecting a source IP in the OPNsense, HAProxy or Wazuh views. See [investigation and incident evidence](docs/opnsense.md#investigate-a-source-ip).

### Authentik and audit

See [Authentik setup and login audit](docs/authentik.md) for the client, exact callback, group mapping, GeoIP databases, device evidence and log export. See [ISO/IEC 27001 control mapping](docs/iso27001.md) for implemented controls and deployment evidence.

### Configure OpenRouter

Open **Settings → OpenRouter** as an administrator. Choose a compatible primary model and optional fallback from the live OpenRouter catalog. Filter by pricing and enable paid requests explicitly before selecting a paid model. Free requests have zero-price provider filters. For paid requests Kosmos reserves the per-attempt budget before contacting OpenRouter. Daily and monthly limits use UTC. Give the OpenRouter inference key a separate spending limit on OpenRouter for provider-side enforcement.

Enter an inference key through HTTPS. Kosmos verifies the key without incident evidence and protects the stored value using the persistent API key ring. The UI and API expose key status only. Protect the session-key volume and its backups separately from database backups. A lost key ring requires replacing the stored credential. Switch to **Use deployment API key** to read OPENROUTER_API_KEY from the API environment. A deployment that still manages routing through environment variables can keep OPENROUTER_MODEL, OPENROUTER_FALLBACK_MODEL, OPENROUTER_MAX_COST_PER_ATTEMPT_USD and OPERATIONS_AUTO_TRIAGE. Saving routing settings in the GUI takes precedence without an API restart.

An operator can request analysis from an incident. Automatic high-priority triage is optional. GUI-managed requests ask OpenRouter to deny provider data collection, and Zero Data Retention routing is enabled by default in the GUI. Availability depends on whether a compatible endpoint meets those settings. The evidence payload is limited to alert IDs, source, severity, status, timestamps and counts. Raw payloads and event text stay in Kosmos. See [OpenRouter provider routing](https://openrouter.ai/docs/guides/routing/provider-selection).

### NOC workspace

Select **NOC** from the main sidebar to open `/noc`. Expand a group to open a shareable page, or select **Main menu** to return to the main console. **My Incidents** shows incidents assigned to your account. **Major Incidents** shows high and critical priorities. **TV / Wallboard Mode** shows live operations status and supports fullscreen where the browser permits it. Menu items marked **Planned** have a dedicated route and await implementation. Existing `/?view=noc` links open **Network Devices**.

### Operations desk

Correlate Zabbix and Wazuh alerts, triage incidents, manage service dependencies and SLOs, and monitor ingestion and evidence. Configure on-call coverage from **Operations desk → On call**. See [the operations desk runbook](docs/operations-desk.md) for the correlation rule, data coverage, AI opt-in, notification delivery, and backup testing.

### TLS, upgrades and backup

For a deployed instance, set `ALLOW_INSECURE_HTTP=false`, `KOSMOS_BIND=0.0.0.0`, `KOSMOS_PORT=80`, `KOSMOS_TLS_PORT=443`, `KOSMOS_ADDRESS=kosmos.example.org` and `PUBLIC_ORIGIN=https://kosmos.example.org`. Point DNS to the gateway and permit ACME and HTTPS traffic. The database and API have no published host ports. If placing an HTTPS proxy in front of the gateway, configure which proxy IPs Caddy trusts. Edge proxies must discard client-supplied forwarding headers. Set a distinct KOSMOS_SUBNET, KOSMOS_DYNAMIC_IP_RANGE and KOSMOS_PROXY_IP when the defaults conflict with an existing network. The gateway IP must be outside the dynamic allocation range.

Before upgrades, keep the release's Compose and environment template, read its changelog, and take a verified backup. Preserve the project name, credentials, and named volumes. Set `KOSMOS_VERSION` in `.env` to the desired release before pulling. For an upgrade from 0.1.0, configure the new `KOSMOS_APP_DB_PASSWORD` and use the 0.1.1 Compose file. Keep the existing `KOSMOS_DB_PASSWORD`.

```bash
docker compose pull
docker compose stop api web
docker compose up -d
docker compose logs migrate
curl --fail http://localhost:8080/health/ready
```

The one-shot migration service waits for PostgreSQL, runs EF migrations with provider locking, and gates API startup on a successful exit. The maintenance stop keeps old services out of the migration window. Existing migration files are retained. New images may change the schema, so restoring the prior database snapshot is the default rollback for incompatible releases. PostgreSQL major upgrades have a separate database runbook. See [backup, restore, health and deployment](docs/operations.md).

## Branch and release strategy

- Use `feature/<topic>` or `fix/<topic>`, push validated slices, and open a PR to `main`.
- Build releases on `release/<version>`. Update `VERSION` and `CHANGELOG.md` in the release PR.
- Tag the merged commit with annotated `vMAJOR.MINOR.PATCH`. GitHub Actions validates the source and migrations, publishes versioned API and web packages, and creates a release with notes and a deploy bundle.
- Keep `main` releasable. The CI workflow tests the real PostgreSQL migration and app contract. `node tests/verify.mjs --browser` tests the normal deployment, and `node tests/verify.mjs --mock-ai` exercises provider failures and budgets without spending money. Run `node tests/verify.mjs --oidc` for the signed HTTPS OIDC fixture. Install the Chromium fixture first with `npx playwright install chromium` from `web`.

## Architecture and scope

```text
Zabbix / Wazuh -> n8n -> Caddy -> ASP.NET Core API -> PostgreSQL
                                  |                    |
Browser -> Next.js UI -> same origin API/SignalR    Durable workers
                                                       |
                                                     OpenRouter
```

ASP.NET Core Identity issues signed cookies, enforces backend roles and protects mutations with antiforgery tokens. Ingestion API keys bind the source and site and are stored as hashes. The API acknowledges ingestion after committing the delivery. PostgreSQL-backed workers update normalized records and broadcast refreshes to authenticated UIs. These modules ship as one API image. Docker named volumes hold database, session and TLS data. A Kubernetes Job and persistent volumes can reuse these images in a future K3s deployment.

Kosmos supports manual incident linkage and AI analysis alongside Operator-confirmed correlation and optional automatic AI triage. It uses Bangkok display time, single-instance Compose deployment, and day-based budgets in UTC. Configure model IDs via deployment settings. Metric history and the raw-event viewer show received telemetry. Full data collection remains at the sources. Remaining work includes richer metric plots, flexible personal timezone settings, provider-specific source transforms, production hardening review, richer compliance reports, and organization-specific recovery and access review procedures. Official implementation references are linked in the deployment and Authentik guides.
