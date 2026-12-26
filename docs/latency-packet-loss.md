# Latency and packet loss mapping

This is the K2a handoff for the [K2 ingestion and history contract](https://github.com/ibestdk/Kosmos/issues/60). The proposed fields and fixtures are not an implemented API.

## Current behavior

`POST /api/v1/ingest/metrics` requires at least one of `cpu`, `ram`, `disk` (each 0–100 percent), or `networkBps` (0–10¹⁵ bits per second). It rejects an envelope containing only latency or loss. When a supported metric is also present, unrecognized metric properties are ignored and are not persisted or returned. The v1 JSON Schema does not currently reject unrecognized metric properties, so schema validation alone cannot establish runtime support.

`GET /api/v1/assets/{id}` returns up to 100 metric samples ordered by descending `occurredAt`, with no metric time-range query, pagination, or aggregation. The integration key determines the site and the source identity is linked to an asset within that site. Asset Detail is an authenticated read by asset ID; its current site filtering is not a per-user site authorization model. Throughput, HAProxy timing, HTTP uptime response time and Wazuh alerts are not substitutes for ICMP latency or packet loss.

## Zabbix 7.0 source values

Use numeric history from [Zabbix simple checks](https://www.zabbix.com/documentation/7.0/en/manual/config/items/itemtypes/simple_checks), identified by the item configuration, not alert message text:

| Source item | Proposed metric | Mapping |
| --- | --- | --- |
| `icmppingsec[... ,avg]` | `latencyMs` | Multiply seconds by 1,000. Use `avg` (the default), which covers returned packets only. Zabbix reports `0` for a timeout; omit that value. The `min` and `max` modes describe different statistics and are outside this first mapping. |
| `icmppingloss[...]` | `packetLossPct` | Copy the percentage without multiplying. `0` is a measured zero-loss window. `100` is a measured total-loss window, and that loss sample does not establish a latency value. |

Convert the source observation time to UTC; retain it on retries. Send each item observation independently unless the exporter can prove that both values came from the same probe window. Keep the source instance, Zabbix host ID, and item ID; derive the delivery ID from the item ID and its original source timestamp (including sub-second precision when available). Preserve target, probe identity and relevant check settings as series provenance. Two sites may reuse source host or item IDs. Resolve the site from the integration, never from the payload. Missing or unsupported source values do not produce zero or a synthetic sample.

The [sanitized mapping fixture](../examples/zabbix-7.0-icmp-mapping.json) covers both units, measured zero loss, timeout, total loss and a reused host ID at another site. Its site names are replay setup metadata rather than ingest fields. Scope for this release is Zabbix; other source-specific mappings need their own evidence.

## Contract proposal for #60

- Add optional numeric `metrics.latencyMs` (finite, 0–600,000 ms inclusive, proposed maximum of ten minutes) and `metrics.packetLossPct` (finite, 0–100 inclusive). Omitted/null means absent; a measured zero is valid. Require at least one supported numeric metric. Preserve existing payloads and the delivery identity, and persist the new values as nullable so older rows stay absent.
- Read per asset and per series through a bounded endpoint. The initial proposal is an explicit UTC `[from, until)` window of at most seven days, using start-inclusive/end-exclusive bounds and a maximum of 500 UTC-aligned buckets per series. Return buckets in ascending time and report sample counts separately for each field. Authorize asset/site visibility at the API boundary before querying history; a site query parameter alone is not an authorization check. Keep Asset Detail's existing response compatible.
- Bucket `latencyMs` using the arithmetic mean of reported window averages for one series; label it as a mean of window averages, not a packet-weighted mean. For loss, preserve a raw percentage for a single observation; only combine windows by total lost divided by total sent when counts are known. Otherwise use raw observations or explicitly report the bucket as unavailable for loss. Do not pool across probes, modes, targets or changed packet settings. Empty buckets remain gaps.
- Replay both sites after #60 lands. Verify equality at zero, null versus absent, independent series, time bounds, duplicate delivery IDs and rejection of cross-site reads. This requires the backend extension; it cannot pass on existing v1.
