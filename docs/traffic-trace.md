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
