# NetBird Peer Availability Mapping and Adapter Design

This document defines the read-only NetBird peer availability mapping, site-scoped read model, sanitized synthetic fixtures, and fixture-backed server adapter design for [Issue #99](https://github.com/ibestdk/Kosmos/issues/99).

## Scope and Boundaries

- **Included in this delivery:**
  - Server-side provider DTO to Kosmos read-model mapping specification.
  - Sanitized synthetic fixture dataset ([examples/netbird-peer-availability.json](../examples/netbird-peer-availability.json)) covering connected, disconnected, stale, unknown, duplicate identity, invalid record rejection, and multi-site isolation cases.
  - Server-side fixture-backed read-only adapter and pure mapper (`backend/NetBirdPeerAvailability.cs`) with deterministic verification against synthetic data only.
- **Explicitly out of scope until Codex Plus contract review:**
  - No public HTTP endpoint or route registration (`Program.cs` / `Operations.cs` / `contracts/openapi.json` unchanged).
  - No EF Core entity or database migration (`Data.cs` / `Migrations/` unchanged).
  - No live NetBird API polling, background workers, production access, or peer/policy mutations.

## Provider Source Mapping

NetBird Management API (`GET /api/peers`) responses remain strictly inside the server-side adapter. Raw provider DTOs and credentials are never serialized to the browser or stored in client state.

| NetBird Provider Field | Kosmos Read Model Field | Mapping & Sanitization Rule |
| --- | --- | --- |
| *(integration binding)* | `site` | Derived from the server-side NetBird integration binding, never from the provider payload or an unverified client parameter. |
| *(integration binding)* | `sourceInstance` | Server-side identifier for the NetBird management instance (e.g., `netbird-bkk`, `netbird-cnx`). |
| `id` | `providerPeerId` | Required opaque string (trimmed, max 128 chars). Records with missing or blank `id` are rejected and counted in adapter diagnostics (`rejectedInvalidRecords`), never synthesized. |
| `site` + `sourceInstance` + `id` | `peerKey` | Stable composite identity `{site}::{sourceInstance}::{providerPeerId}`. Prevents collisions when two sites or self-hosted NetBird instances reuse the same `id`. |
| `name` (fallback `hostname`, `id`) | `displayName` | Single-line sanitized display label (max 120 chars). |
| `ip` | `overlayIp` | Optional sanitized NetBird overlay IP (max 64 chars). Fixtures use RFC 6598 (`100.64.0.0/10`) synthetic addresses only. |
| `dns_label` | `dnsLabel` | Optional sanitized DNS label (max 200 chars). Fixtures use RFC 2606 `.example` domains only. |
| `os` | `os` | Optional sanitized OS summary (max 80 chars). |
| `version` | `clientVersion` | Optional sanitized NetBird client version (max 40 chars). |
| `connected` | `reportedState` | `true` → `"connected"`, `false` → `"disconnected"`, `null`/omitted → `"unknown"`. |
| `last_seen` | `observedAtUtc` | Normalized to UTC. Missing, unparseable, Go zero-time (`0001-01-01T00:00:00Z`), or future-skewed beyond `60s` is treated as `null` (absent). |

### Excluded Server-Only Provider Fields

The following NetBird fields MUST stay server-side and MUST NOT be copied into the Kosmos read model or returned to NOC clients:

- `key` / `wireguard_key` (WireGuard public key material)
- `connection_ip` (raw public endpoint IP)
- `ssh_enabled`, `user_id`, `serial_number`, `groups`, `accessible_peers_count`
- Any NetBird Management API bearer token / personal access token (`Authorization: Token ...`)

## Freshness and Unknown State Classification

Evaluation takes an explicit UTC reference timestamp (`evaluatedAtUtc`) and a positive freshness window (`freshnessThresholdSeconds`, default `300` seconds).

1. **Preserve `unknown` when no current observation exists:**
   - If `reportedState == "unknown"` **or** `observedAtUtc == null` (including `null` `last_seen`, Go zero-time `0001-01-01T00:00:00Z`, or invalid future skew `> 60s`):
     - `freshness = "unknown"`
     - `availabilityState = "unknown"`
     - `ageSeconds = null`
   - The adapter NEVER coerces an unobserved or missing-timestamp peer into `"disconnected"` or `"connected"`.
2. **Compute observation age:**
   - When `observedAtUtc` is within `0..60s` ahead of `evaluatedAtUtc` (minor clock skew), clamp `ageSeconds = 0`.
   - Otherwise `ageSeconds = floor((evaluatedAtUtc - observedAtUtc).TotalSeconds)`.
3. **Classify fresh vs. stale:**
   - If `ageSeconds > freshnessThresholdSeconds`:
     - `freshness = "stale"`
     - `availabilityState = "stale"`
     - `reportedState` retains the last reported provider state (`"connected"` or `"disconnected"`) so operators can distinguish a stale connected peer from a stale disconnected peer.
   - If `ageSeconds <= freshnessThresholdSeconds`:
     - `freshness = "fresh"`
     - `availabilityState = reportedState` (`"connected"` or `"disconnected"`).

## Duplicate Identity and Site Isolation

### Duplicate Identity Within One Site and Source Instance

When the same `(site, sourceInstance, providerPeerId)` appears multiple times in a snapshot:

1. Deduplicate into a single `NetBirdPeerAvailabilityView` and increment `duplicateObservations` for every merged duplicate.
2. Select the winning observation deterministically:
   - Prefer the record with the newer valid `observedAtUtc`.
   - If timestamps tie (or both are absent), prefer a known `reportedState` (`"connected"` or `"disconnected"`) over `"unknown"`.
   - If still tied, prefer the record with more complete metadata (`displayName`, `overlayIp`, `dnsLabel`).

### Multi-Site Isolation

- Peers are always scoped by the server-bound `(site, sourceInstance)` tuple.
- If `fixture-bangkok` (`netbird-bkk`) and `fixture-chiang-mai` (`netbird-cnx`) both report `id = "nb-peer-001"`, they produce distinct `peerKey` values (`fixture-bangkok::netbird-bkk::nb-peer-001` and `fixture-chiang-mai::netbird-cnx::nb-peer-001`) and are never merged.
- Site authorization is enforced at the server boundary via the authenticated caller's `allowedSites` set:
  - When a caller requests a specific `site` not present in `allowedSites`, the adapter returns `SiteAccessDenied` with an empty peer list rather than falling back or leaking cross-site peer existence.
  - When no `site` filter is requested, only peers belonging to `allowedSites` are returned.

## Credential Boundaries and Adapter Architecture

`backend/NetBirdPeerAvailability.cs` defines:

- `INetBirdPeerAvailabilitySource` — read-only query interface accepting `NetBirdPeerQuery` (`AllowedSites`, optional `RequestedSite`, `EvaluatedAtUtc`, `FreshnessThresholdSeconds`).
- `NetBirdPeerMapper` — pure, deterministic mapper enforcing DTO stripping, timestamp normalization, freshness evaluation, duplicate merging, and site authorization.
- `FixtureNetBirdPeerAvailabilityAdapter` — fixture-backed read-only adapter loading sanitized JSON snapshots for deterministic verification without any network calls or credentials.

Future live adapter implementation (deferred until after Codex Plus review) will:
- Store NetBird Management API tokens strictly server-side (using the same encrypted integration secret pattern as existing connectors, never returned via API or written to logs).
- Keep all outbound calls read-only (`GET /api/peers` only), bounded by timeout and response-size limits, and mapped in memory through `NetBirdPeerMapper`.

## Codex Plus Review Checklist (Before Public Endpoint or Migration)

Before exposing a public NOC endpoint (e.g., `GET /api/v1/noc/netbird/peers`), OpenAPI schema, or persistence migration, Codex Plus should review and sign off on:

1. **Site Authorization & Role Policy:** Confirm whether `Viewer`, `Operator`, and `Admin` can read site-scoped NetBird peer availability (matching `GET /api/v1/operations/services` / `GET /api/v1/noc/topology`) and how per-user site scopes map from Kosmos auth claims.
2. **Identity & Asset Correlation:** Confirm the `{site}::{sourceInstance}::{providerPeerId}` `peerKey` format and whether optional correlation to Kosmos `Assets` should use explicit bindings or `overlayIp`/`hostname` matching.
3. **Credential Boundaries:** Confirm secret storage location and rotation model for future NetBird Management API tokens (integration config vs. dedicated secret store).
4. **Shared Schema & Storage Strategy:** Confirm whether peer availability should remain a bounded server-side cached read model or persist observation snapshots in PostgreSQL (`NocRecords` vs. dedicated table) before adding any EF Core migration or `contracts/openapi.json` entry.
