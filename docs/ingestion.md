# Ingestion contract

Use `POST /api/v1/ingest/{zabbix|wazuh|heartbeat|metrics}` with JSON and `X-Ingestion-Key`. Limits are 128 KiB per request, 1,200 requests globally per minute per API instance, and 300 authenticated requests per integration per minute per instance. The payload is a v1 normalized envelope. n8n supplies a source-specific transform.

- `sourceInstance` must match the credential. The integration supplies the authoritative site and environment.
- The delivery identity is `(integration, externalEventId, eventType)`. A retry must retain these values and the original payload. A duplicate receives HTTP 200 and the original delivery ID. New durable work receives HTTP 202.
- Use a unique source problem ID for Zabbix `correlationKey`. Send it on both problem and recovery. A recovery received first creates a recovered alert. A late problem contributes an occurrence and cannot roll back the newer source status. A recovery wins a tie.
- Wazuh alerts remain active at the source layer until the upstream contract delivers a supported recovery mechanism. Operators can resolve the independent team status. Alerts group by source identity and rule within the configured window. Grouping preserves counts and timestamps.
- `occurredAt` is normalized to UTC. Kosmos records `receivedAt` separately. Timestamp values more than five minutes into the future are rejected. Heartbeats update status only if newer than the previous heartbeat. A metric sample has its own timestamp and does not imply availability.
- Asset identity includes source instance and source asset ID within one site. Administrators can link source identities to an asset in the same site. Cross-site grouping is disabled.
- The worker retries failed jobs at most five times with backoff. Administrators can inspect failed jobs and requeue after fixing the underlying issue. Delivery identity persists when the raw envelope ages out.
- Host links require an HTTP(S) origin matching the integration's configured source base URL. Raw payload fields with common secret names are redacted before persistence. Apply your source redaction policy upstream for organization-specific sensitive fields.
