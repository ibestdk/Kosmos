# Direct OPNsense syslog

OPNsense sends firewall records and Suricata EVE alerts directly to KOSMOS core over TCP with mutual TLS. The main Compose file leaves the port closed. The optional overlay opens it on the address you choose. This release configures one trusted firewall identity per receiver.

## Enable the receiver

1. Download `compose.opnsense.yaml` from the same release as `compose.yaml`. Use the same project directory, database and `.env` when upgrading an existing installation.
2. Issue a TLS server certificate whose SAN matches the name or address that OPNsense uses to connect. Place the PEM leaf certificate at `server.crt` and the unencrypted PEM key at `server.key` in a protected directory. Include intermediate PEM certificates in `chain.crt` when applicable. Mount only this directory and grant read access to the non-root API container user while restricting other host access.
3. Import the server issuer into OPNsense's trust store. Import a dedicated TLS client certificate and its private key into OPNsense and select that certificate on the logging target. Get the leaf certificate fingerprint with `openssl x509 -in opnsense-client.crt -noout -fingerprint -sha256`. Keep the client private key in OPNsense.
4. Set `KOSMOS_OPNSENSE_BIND` to the private Docker host address reachable from OPNsense. Set `KOSMOS_OPNSENSE_FIREWALL` to a label for the appliance, `KOSMOS_OPNSENSE_CLIENT_SHA256` to the fingerprint value without its label, and `KOSMOS_OPNSENSE_CERT_DIR` to the host directory containing the server certificate and key. The host port defaults to `6514`. Allow TCP to that port only from the firewall or its management network. To renew the pinned client certificate, update the fingerprint and recreate the API container.

For an existing installation, set `KOSMOS_VERSION=0.7.0` or the version of your downloaded files before pulling. When upgrading, retain the original database passwords and volumes.

```sh
docker compose -f compose.yaml -f compose.opnsense.yaml pull
docker compose -f compose.yaml -f compose.opnsense.yaml up -d
```

The migrate service creates the firewall event table before the API starts. Include the overlay on subsequent upgrades to preserve the receiver configuration.

## Configure OPNsense

In **System → Settings → Logging → Targets**, add a target using TLS, the KOSMOS server name and port, and the dedicated client certificate. Select the `filterlog` application. Enable logging on the firewall rules whose matches you want to count. For Suricata, enable **EVE syslog output** in Intrusion Detection and include the `suricata` application and the `info` level in the logging target. Enable RFC 5424 if the option is available so records include the timestamp with a timezone. KOSMOS accepts newline-delimited and length-prefixed TCP framing.

Open **Overview → Customize dashboard**, add **OPNsense firewall**, and save the layout as an Admin or Operator. Select an IP in either ranking to filter recent events. The top sources show inbound firewall records within the selected period. Repeated sources have more than one such record, and the same connection can generate multiple records. The direct receiver uses receipt time for ranking and retention. It stores normalized event fields for 30 days. Unrecognized applications and non-alert EVE records are ignored, and packet payloads and original log lines are discarded.

For heavy traffic, forward selected logged rules or retain high-volume logs in a dedicated collector. The KOSMOS receiver buffers a limited number of events in memory and applies backpressure, so it is unsuitable as the only durable raw log archive. CrowdSec decisions, HAProxy logs and other plugin formats require additional adapters. A firewall block recorded here reports a matched packet, and an active CrowdSec ban is a separate concept.

See the OPNsense [remote logging](https://docs.opnsense.org/manual/settingsmenu.html#logging) and [Intrusion Detection](https://docs.opnsense.org/manual/ips.html) documentation.
