# Direct OPNsense syslog

## Configure network alert rules

Administrators can open **Settings → Network rules → Add rule**. Use **Preview matches** to see how draft settings would have behaved with historical data. Preview neither saves a rule nor delivers notifications. New rules start disabled until **Enable rule** is selected.

- **HAProxy 5xx rate** evaluates each backend independently. Set an error percentage and the minimum number of logged HTTP responses in the window.
- **Repeated Suricata alerts** groups records by firewall, source IP and signature.
- **Firewall block burst** counts inbound blocks per firewall and interface. **Firewall blocks across ports** counts distinct blocked destination ports per firewall, interface and source IP. Both exclude link-local addresses.

Rules evaluate the latest complete window by receive time after a short ingestion delay. They consider up to ten qualifying groups per rule and window, ranked by event count. A cooldown applies to each group independently. The historical preview simulates cooldown from an empty history and caps the candidate set at 5,000. A rule does not backfill missed windows after an outage.

Matches appear in **Operations desk → Triage**. **View matching events** opens the corresponding receive-time window in **Firewall**. Active notification channels receive the rule title when subscribed to **Network** and configured for its severity. With HTTPS `PUBLIC_ORIGIN`, the notification also links to the Operations desk.

A GUI rule takes over the matching legacy firewall rule type even when the GUI rule is disabled. A configured block burst rule takes over the legacy block count, and a configured multi-port rule takes over the legacy port count. Deleting the last GUI rule of that type restores its environment-based behavior when `KOSMOS_OPNSENSE_BURST_ALERTS` is enabled.

## Browse firewall events

Operators and administrators can open **Firewall** in the sidebar or choose **View events** on the OPNsense dashboard widget. Select Firewall, Suricata, HAProxy or All events. Filter by exact IPv4 or IPv6 address, firewall name, protocol, interface, direction, action, destination port or rule where applicable. HAProxy supports filtering by HTTP status and backend. The explorer can show up to 30 days of retained events. Use **View details** to expand an event or select its source IP to open the seven-day IP Investigation view.

Rows are ordered by when KOSMOS received the record. Older pages keep the time window of the first page. **Refresh latest** starts a new window. The explorer displays normalized records from the existing syslog receiver.

In **Customize dashboard**, the OPNsense, SOC and HAProxy groups include traffic trends, action shares, protocol mixes, interfaces, traffic direction, an hourly block heatmap, Suricata trends, HTTP status families and HAProxy volume and p95 latency. Use **Data** to inspect the values behind each graph.

## Investigate a source IP

Select a source IP in the OPNsense or HAProxy widgets or open **IP Investigation** from the sidebar. Operators and administrators can search the last hour through the last seven days and filter by data source. The optional firewall name applies to OPNsense, Suricata and HAProxy. The optional site applies to Wazuh. These are separate scopes because direct syslog identifies the configured firewall and Wazuh identifies its integration site.

The timeline combines records with the same observed source IP. NAT and shared proxies can make unrelated events appear under the same IP, so confirm the timing, firewall or site and affected service before linking them. Wazuh rows represent alert groups at their last-seen time. Syslog records are included by receive time and display their event time when available. Search shows the latest 100 matches across the selected sources.

Select the records you want to retain, then attach them to an existing incident or create a new one. Open **Investigation evidence** on that incident to review the stored summaries. Evidence is recorded in the incident activity, retained with its incident after source logs expire, and visible to operators and administrators. The snapshots contain normalized event details and exclude raw syslog messages and request URLs.

OPNsense sends firewall records and Suricata EVE alerts directly to KOSMOS core over TCP with mutual TLS. The main Compose file leaves the port closed. The optional overlay opens it on the address you choose. This release configures one trusted firewall identity per receiver.

## Enable the receiver

1. Download `compose.opnsense.yaml` from the same release as `compose.yaml`. Use the same project directory, database and `.env` when upgrading an existing installation.
2. Issue a TLS server certificate whose SAN matches the name or address that OPNsense uses to connect. Place the PEM leaf certificate at `server.crt` and the unencrypted PEM key at `server.key` in a protected directory. Include intermediate PEM certificates in `chain.crt` when applicable. Mount only this directory and grant read access to the non-root API container user while restricting other host access.
3. Import the server issuer into OPNsense's trust store. Import a dedicated TLS client certificate and its private key into OPNsense and select that certificate on the logging target. Get the leaf certificate fingerprint with `openssl x509 -in opnsense-client.crt -noout -fingerprint -sha256`. Keep the client private key in OPNsense.
4. Set `KOSMOS_OPNSENSE_BIND` to the private Docker host address reachable from OPNsense. Set `KOSMOS_OPNSENSE_FIREWALL` to a label for the appliance, `KOSMOS_OPNSENSE_CLIENT_SHA256` to the fingerprint value without its label, and `KOSMOS_OPNSENSE_CERT_DIR` to the host directory containing the server certificate and key. The host port defaults to `6514`. Allow TCP to that port only from the firewall or its management network. To renew the pinned client certificate, update the fingerprint and recreate the API container.

For an existing installation, set `KOSMOS_VERSION` to the version of your downloaded files before pulling. When upgrading, retain the original database passwords and volumes.

```sh
docker compose -f compose.yaml -f compose.opnsense.yaml pull
docker compose -f compose.yaml -f compose.opnsense.yaml up -d
```

The migrate service creates the firewall event table before the API starts. Include the overlay on subsequent upgrades to preserve the receiver configuration.

## Configure OPNsense

In **System → Settings → Logging → Targets**, add a target using TLS, the KOSMOS server name and port, and the dedicated client certificate. Select the `filterlog` application. Enable logging on the firewall rules whose matches you want to count. For Suricata, enable **EVE syslog output** in Intrusion Detection and include the `suricata` application and the `info` level in the logging target. Enable RFC 5424 if the option is available so records include the timestamp with a timezone. KOSMOS accepts newline-delimited and length-prefixed TCP framing.

Open **Overview → Customize dashboard**, add **OPNsense firewall**, and save the layout as an Admin or Operator. Select an IP in either ranking to filter recent events. The top sources show inbound firewall records within the selected period. Repeated sources have more than one such record, and the same connection can generate multiple records. The direct receiver uses receipt time for ranking and retention. It stores normalized event fields for 30 days. Unrecognized applications and non-alert EVE records are ignored, and packet payloads and original log lines are discarded.

For heavy traffic, forward selected logged rules or retain high-volume logs in a dedicated collector. The KOSMOS receiver buffers a limited number of events in memory and applies backpressure, so it is unsuitable as the only durable raw log archive. A recorded firewall block reports a matched packet. CrowdSec active bans require a separate data source.

In **Overview → Connection origins → OPNsense**, Admins and Operators can see country totals for logged inbound firewall records, including passed and blocked packets, in the selected time range. Counts use receipt time and the source IP observed on the firewall interface. The map looks up the 1,000 most frequent source addresses and includes addresses beyond that limit and addresses without a country match in **Unknown origin**. Select a country to see its total. Use [GeoIP databases](authentik.md) to add country resolution for retained events.

## Firewall notifications

Set `KOSMOS_OPNSENSE_BURST_ALERTS=true` in the existing `.env` and apply the Compose overlay again. The monitor evaluates the last completed five-minute window. It raises an Operations desk notice when a source is blocked on at least `KOSMOS_OPNSENSE_SCAN_PORTS` distinct destination ports on an interface (default 10), or when an interface records at least `KOSMOS_OPNSENSE_BLOCK_THRESHOLD` inbound blocks (default 300). Restrict evaluation to selected interface identifiers with a comma-separated `KOSMOS_OPNSENSE_ALERT_INTERFACES` such as `igb0,igb1`. Link-local IPv4 and IPv6 sources are excluded from these notices. An IP or interface can produce at most one notice of each applicable type per window. Open **Settings → Notifications** and enable the **Network** event on a destination to forward the notice type.

## Suricata and HAProxy

- For Suricata, enable **EVE syslog output** and include `suricata` alongside `filterlog` in the existing TLS target. Include the `info` level if filtering by severity. Check **Suricata alerts** in the **OPNsense firewall** widget once OPNsense produces an EVE alert.
- For HAProxy, enable syslog logging and the **Detailed Logging** option for the HTTP public service (frontend). The OPNsense HAProxy plugin emits the standard `httplog` format for a detailed HTTP frontend. Leave normal request logging enabled for complete request and error counts. Add `haproxy` to the existing TLS target. In **Overview → Customize dashboard**, add **HAProxy traffic** and save the layout.
- The HAProxy widget shows observed HTTP requests, 4xx and 5xx counts, p95 request duration, backend breakdowns and recent records with the source IP, frontend, backend and server. The source IP is the address logged by HAProxy and can be an upstream proxy. p95 uses completed duration samples only. KOSMOS discards URL paths, query strings, headers, cookies and original log lines. TCP passthrough, custom log formats and backend health-check messages need separate inputs.

See the OPNsense [remote logging](https://docs.opnsense.org/manual/settingsmenu.html#logging) and [Intrusion Detection](https://docs.opnsense.org/manual/ips.html) documentation.

## Attribute KOSMOS sign-ins to OpenVPN sessions

Create a dedicated OPNsense API user with the OpenVPN status privilege. Use an
management address reachable from the KOSMOS API container. For HTTPS,
the container must trust the server certificate. An explicit HTTP URL sends
the API key and secret without encryption. Use HTTP only on a trusted
management network. The client does not follow redirects. Limit network access to that management endpoint to the required hosts.

Set the following in the deployment environment and make sure the API service
receives all four variables. If you deploy with a custom Compose file, copy the
four environment mappings from the release Compose file into your API service.

```dotenv
OPNSENSE_OPENVPN_AUDIT_URL=https://firewall.example.internal
OPNSENSE_OPENVPN_AUDIT_CIDR=10.99.0.0/24
OPNSENSE_OPENVPN_AUDIT_KEY=
OPNSENSE_OPENVPN_AUDIT_SECRET=
```

Use the actual tunnel CIDR and fill in the API credentials on the server. Run
Compose pull and up with your existing overrides so the migration runs.

At each successful sign-in from the tunnel pool, KOSMOS reads the current
OpenVPN sessions. It saves the VPN identity and peer IP only if the tunnel
address matches a single client session that had already started at login time.
The original IP remains visible. When a public peer matches, the configured
local GeoIP databases supply location and ASN. Historical logins are not
backfilled. Timeouts, unavailable sessions and ambiguous results leave the VPN
fields empty. Keep the OPNsense and KOSMOS clocks synchronized.

## Connection Origins filters

Set OPNSENSE_GEOIP_RULE_IDS to comma-separated exact rule IDs from firewall
events. GeoIP Blocked only includes blocked events with one of those IDs.
IOC Blocked identifies blocked source IPs in the current KOSMOS threat
indicator list. It does not establish which firewall rule caused the block.
Policy comparisons use the manually supplied enable time and show the actual
time windows. The country map summarizes the top 1,000 source IPs; the
remaining events are included in the unknown or beyond-limit count.

### Incident IP search index

The database migration creates a covering index for source IP and received
time with `CREATE INDEX CONCURRENTLY`. It retains the existing smaller index.
Allow additional disk and I/O capacity for the new index and build, and
schedule upgrades on large installations during a low-traffic window.
PostgreSQL continues to allow writes during the build. The Compose startup
sequence waits for migration before starting the updated API.

The Incident search scans only firewall, Suricata and HAProxy data. Source
counts are exact and can still take longer for busy IPs over wide time ranges.
