# Traffic Trace

Traffic Trace correlates HAProxy and Traefik HTTP access records by request ID.
The backend shown is the destination reported by Traefik. Application access
logs are needed to establish that an application received the request.

Configure HAProxy in HTTP mode to generate an ID at the trusted edge, overwrite
any client-supplied X-Request-ID, send the ID downstream, and append
`kosmos_request_id=%ID` as the final field of its existing HTTP log format.
Preserve the normal HAProxy HTTP log prefix. Use IDs of at most 128 letters,
digits, underscores, periods, colons or hyphens. OPNsense filterlog provides
connection evidence and does not identify individual HTTP requests.

Enable Traefik JSON access logs and keep the X-Request-ID request header.
Drop other headers and query parameters before forwarding logs. Only trusted
HAProxy instances should set forwarded client IP headers. The ingestion key
represents a trusted collector and ClientHost is not independently verified.

Create a site and Traefik integration and store its one-time ingestion key.
Send normalized JSON to POST /api/v1/ingest/traefik with X-Ingestion-Key.
Use a durable collector with retry and persistent offsets for production. The
scripts/traefik-trace.py adapter reads JSON lines on stdin and requires
KOSMOS_URL and KOSMOS_INGESTION_KEY. It retries temporary failures and exits
on malformed or undeliverable events. It does not persist offsets or buffer.

## Backend assets and application evidence

In Traffic Trace, an administrator can bind an exact Traefik backend address
and Traefik integration to an Asset in the same site. Binding changes are
audited. The first inventory page is displayed alongside its Asset IDs.

Create an Application log integration in the same site as the Asset. Send
POST /api/v1/ingest/application-trace with X-Ingestion-Key and JSON:

```json
{"eventId":"app-record-123","requestId":"edge-123","assetId":"00000000-0000-0000-0000-000000000000","occurredAt":"2026-12-18T10:00:00Z","status":200}
```

Use the real Asset ID, a stable event ID and the ID forwarded by the trusted
proxy. The credential may report any Asset in its own site. Matching request
ID, Asset and timestamp within two minutes appear as application evidence.
Multiple matches are shown as ambiguous.

scripts/application-trace.py accepts JSON lines containing requestId,
occurredAt and optional status. Set KOSMOS_URL, KOSMOS_INGESTION_KEY and
KOSMOS_ASSET_ID. Use a durable collector to retain offsets and retry failures.
