# Latency and packet loss mapping

This document records the Zabbix 7.0 ICMP mapping and the implemented [K2 ingestion and bounded history contract](https://github.com/ibestdk/Kosmos/issues/60).

## Implemented contract (#60)

### 1. Ingestion (`POST /api/v1/ingest/metrics`)
- Additive v1 metrics fields (all optional, finite, stored as nullable so older rows stay absent):
  - `metrics.latencyMs`: `0`–`600000` ms inclusive (`0` is a valid measured value; `null`/omitted is absent).
  - `metrics.packetLossPct`: `0`–`100` % inclusive (`0` is measured zero loss; `100` is measured total loss without synthesizing latency; `null`/omitted is absent).
  - Optional series provenance: `metrics.probe` (max 128 chars), `metrics.target` (max 200 chars), `metrics.sourceKey` (max 240 chars).
- At least one numeric metric (`cpu`, `ram`, `disk`, `networkBps`, `latencyMs`, or `packetLossPct`) is required. Empty `{}` (such as a Zabbix timeout after omitting `0`) or out-of-range values return `400`.
- Preserves existing v1 clients, UTC `occurredAt` normalization, integration-derived `site` (never taken from payload), and `(integrationId, externalEventId, eventType)` delivery idempotency. `networkBps` remains throughput.

### 2. Bounded per-asset history (`GET /api/v1/assets/{id}/telemetry`)
- Authenticated read (`401` unauthenticated, `404` unknown asset). Accepts optional `site`, `from`, `until`, and `bucketMinutes`:
  - `site` (optional): enforced at the API boundary before querying `Metrics`; returns `404` if `asset.site !== site`.
  - `[from, until)`: explicit UTC start-inclusive / end-exclusive window (default last 24h), positive and at most **7 days** (`400` otherwise).
  - `bucketMinutes`: optional `1..1440` (auto-selected from `[1, 5, 15, 30, 60, 120, 360]` if omitted) subject to at most **500 UTC-aligned buckets** per series (`400` if exceeded).
- Series separation & aggregation:
  - Samples are grouped independently by `(probe, target)` — never pooled across probes or targets.
  - Buckets are returned in ascending UTC order with separate `latencySamples` and `packetLossSamples` counts. Empty buckets remain explicit gaps (`latencyMs: null`, `packetLossPct: null`, counts `0`).
  - `latencyMs` uses arithmetic mean of reported window averages (`latencyAggregation: "mean-of-window-averages"`).
  - `packetLossPct` preserves exact raw values for a single observation (`packetLossAggregation: "raw-single-sample-only"`); when a bucket contains multiple loss observations without packet sent/lost counts, `packetLossPct` is `null` and `packetLossUnavailable` is `true` rather than averaging percentages.
- `GET /api/v1/assets/{id}` remains backward-compatible (returns up to 100 latest metric rows).

### 3. Migration and rollback
- Additive EF Core migration `LatencyPacketLossTelemetry` adds five nullable columns (`LatencyMs`, `PacketLossPct`, `Probe`, `Target`, `SourceKey`) to `"Metrics"`. Existing rows stay `NULL` and rolling back the migration drops those columns without touching earlier telemetry.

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
