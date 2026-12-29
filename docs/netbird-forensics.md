# NetBird VPN Client Forensics & Pre-NAT Attribution

When NetBird routing peers operate with `masquerade: true`, downstream firewalls and target servers only observe the router's LAN IP rather than the originating VPN client (`100.72.x.x`). KOSMOS solves this without modifying production routing or disabling masquerade.

## Architecture

1. **NetBird Management API Sync (`Admin -> Integrations -> NetBird`):**
   - Configure `https://netbird.builk.id` and a read-only Personal/Service API token.
   - KOSMOS syncs `/api/peers`, `/api/users` (Authentik email & display name), `/api/networks` (internal VLANs & external AWS RDS/Estar resources), and maintains a 5-minute **DNS-to-IP History Cache** so AWS RDS endpoints resolve to human database names across 30 days even when AWS rotates IPs.
2. **Pre-NAT Router Flow Collector (`compose.netbird-router-agent.yaml`):**
   - Create a KOSMOS integration with Source = `netbird-router`.
   - Deploy `compose.netbird-router-agent.yaml` on `netbird-router-ready-01` and `netbird-router-ready-02` (Ubuntu 22.04 KVM).
   - Default `network_mode: container:netbird-router` shares the existing router's network namespace to read Linux kernel `/proc/net/nf_conntrack` pre-NAT flows (`100.72.x.x -> internal/external dst:port`, NAT translated `src:port`, and `BytesSent`/`BytesReceived`) without restarting `netbird-router`.
   - Set `NETBIRD_NETWORK_MODE=host` if `netbird-router` itself runs with host networking.
3. **Automated Forensics & ISO 27001 Evidence:**
   - All flows are retained for **30 days** (`NETBIRD_FLOW_RETENTION_DAYS=30`), tagged for anomalies (`Data Exfiltration Spike`, `Lateral Movement / Scan`, `Off-Hours DB Access`), correlated inside **IP Investigation**, and exportable as SHA-256 signed Suspect User Dossiers or CSV files.
