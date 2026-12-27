# SOC event search and detection coverage

This inventory describes what the current Kosmos APIs can support. The [sanitized examples](../examples/soc-evidence-queries.json) are requests with expected evidence meanings, not recorded responses.

## Existing evidence

| Menu or source | Approved read | Role and scope | Time, limits and result meaning |
| --- | --- | --- | --- |
| Wazuh alert groups | `GET /api/v1/alerts?source=wazuh` with site, severity, team status, agent or rule filters | Authenticated. Site is a filter, not a per-user authorization policy. | `hours` filters by group `lastSeen`; a group can include multiple occurrences, including earlier ones. The API returns 25 per page. For a bounded SOC search send `hours` explicitly. Alert detail may expose an authorized, retained, redacted delivery; the alert listing is not raw Wazuh event search. |
| OPNsense and Suricata | `GET /api/v1/firewall/events?kind=Firewall` or `kind=Suricata` | Operator/Admin. Supports firewall, addresses, action and other kind-specific filters; no site filter. Do not infer site from the firewall name. | Filter by receiver time (`receivedAt`) in `[start, until)`, not the displayed source timestamp when both differ. Windows are at most 30 days. Up to 50 normalized records per page with an `until`, `before` and `beforeId` cursor. Show disabled or unavailable collection separately from no matches. |
| Cross-source IP evidence | `GET /api/v1/investigation/ip?ip=…` | Operator/Admin. Exact IPv4 or IPv6; optional source. `site` scopes Wazuh and `firewall` scopes network evidence. Neither is a global scope across all sources. | Bounded to 1–168 hours and the latest 100 timeline rows. Network rows are filtered by receive time and Wazuh by last seen; distinguish those meanings when presenting evidence. This route is for exact IP investigation, not full-text search. |
| Authentication evidence | `GET /api/v1/auth-audit` | Admin-only; keep the audit and its JSON export separate from Operator views. Actor, IP, device, user-agent and provider metadata must not be rolled into Operator queries. | Use explicit UTC `after`/`before` in search and existing 25-record pages. `GET /api/v1/auth-audit/export` returns the `kosmos-auth-audit.json` attachment, up to 1,000 records in ID order after the supplied cursor. Audit observation is a Kosmos authentication event; blocked or upstream-only attempts may not exist here. |
| Wazuh rules observed | `GET /api/v1/overview/source-widgets/wazuh-rules` | Authenticated; currently deployment-wide. | Top 10 by alert groups last seen within 1–168 hours. Show observed rules and group counts only. A rule missing from this list may be active but quiet, outside the top ten, or not reported. |

Do not sum counts across these sources and label the result “events.” Deduplication is bounded by original source identity. The current APIs do not deduplicate evidence across feeds: the same activity can produce multiple records or alert groups, and a Wazuh alert group is not an individual occurrence. Preserve source identity, time and group labels; retain the original record link when it is available and authorized. Show no matches only when the query succeeded, and identify the selected source and effective filters alongside each result.

## Deliver in slices

1. **Event Search and Observed Detections:** reuse the Wazuh, Firewall/Suricata and exact IP evidence paths under the SOC workspace. Keep source-specific filters, pagination and time semantics. Authentication remains an Admin-only destination. Use the existing observed-rules widget for a bounded detection view that drills into the original Wazuh rule filter.
2. **Full SIEM and detection coverage:** coordinate any common event search contract or configured-rule inventory with Codex Plus. Confirm the authoritative source, delivery rules, event identity, freshness, visibility model, and pagination before implementing. If an approved Wazuh feed can expose configured rules, keep configured/enabled states separate from observed rules; never reconstruct that inventory from alerts. Do not add automatic rule execution, remediation or write actions in this read scope.

## Verification

Use sanitized or disposable fixtures. Assert authorized and denied roles independently, time bounds and timezone handling, distinct Wazuh group/occurrence labels, preserved source filters, stable pagination, and explicit no-match, disabled and error states. Test that source switching neither queries the Admin audit for an Operator nor reuses a Wazuh site filter as a firewall authorization check.
