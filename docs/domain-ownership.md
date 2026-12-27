# Domain ownership

Each domain owner delivers the feature end to end, including API authorization,
data source integration, UI behavior, tests and operator documentation. Codex
Plus governs shared interfaces and reviews changes before Best approves merge.

## Repository paths

| Owner | Modules and paths | Boundary |
| --- | --- | --- |
| Codex Plus | `contracts/`, `backend/Migrations/`, `backend/Data.cs`, auth and audit modules including `backend/Auth.cs` and `backend/AuthenticationAudit.cs`, `backend/Ai.cs`, MCP and shared AI services, `.github/workflows/`, root Compose files, `web/components/kosmos/console.tsx`, shared UI primitives and verification runners | Review public and cross-domain APIs, event envelopes, site access, retention, indexes, migrations, runtime configuration and shared shell changes. |
| Antigravity | `backend/NetworkTelemetry.cs`, `backend/ServiceHealth.cs`, `backend/ServiceImpact.cs`, `backend/Uptime*.cs`, NOC routes and sidebar, asset metrics, service maps and uptime views under `web/components/kosmos/`, and Zabbix, NetBird and Proxmox examples and fixtures | Own provider mapping, inventory and network/service availability. Coordinate reusable collector interfaces, shared data changes and shell registration with Core. |
| OpenCode Business | `backend/Firewall*.cs`, `backend/ThreatIntelligence.cs`, `backend/IpInvestigation.cs`, incident feature code in `backend/Operations.cs`, firewall, investigation, threat intelligence and incident views under `web/components/kosmos/`, and Wazuh examples and fixtures | Own SIEM events, IOC and vulnerability workflows, evidence and triage presentation. Coordinate shared ingestion, identity, site access and AI provider changes with Core. |

These paths describe feature responsibility. In mixed files such as
`backend/Operations.cs`, reserve the sections a task needs on its issue and
coordinate shared changes with Core. Each owner maintains module-specific
tests, including browser coverage for operator workflows.

## Cross-domain interfaces

| Interface | Core contract | NOC delivery | SOC delivery |
| --- | --- | --- | --- |
| Ingestion | Govern the versioned envelope, authentication, source and site identity, idempotency and timestamps in `contracts/` and `backend/Ingestion.cs`. | Normalize Zabbix metrics and infrastructure health. | Normalize Wazuh and other security events. |
| OPNsense and reverse proxies | Coordinate changes to shared transport in `backend/OpnsenseSyslog.cs` and shared trace identifiers and site scope. | Maintain network availability, service/backend health and asset bindings. | Maintain firewall, Suricata and HAProxy security evidence, investigation and incident use. |
| Inventory and network identity | Specify the stable site, asset and interface identifiers. Review schema changes and retention. | Maintain NetBird/Proxmox provider mappings and connectivity state. | Consume approved identifiers as evidence when an incident needs enrichment. |
| AI triage | Own model adapters, MCP, restricted tool permissions, audit and budgets. | Own NOC feature context and the operator view when applicable. | Own incident evidence selection, analyst review and triage history workflows. |

When an interface changes, record the schema/version, field semantics, access
and site rules, null/error states, compatibility, acceptance checks and any
migration in a Core-owned issue. Scope dependent module issues to their own
files and use native GitHub dependencies. Owners can develop against approved
fixtures while live integration is pending. A cross-domain dependency applies
to the stated acceptance gate.

## Ownership transition

- Check open and closed issues, PRs, remote branches and registered worktrees
  before moving work. Preserve branches, local edits, historical labels and
  existing claims. Discuss a transfer on the linked issue before changing
  the owner of work with an active branch or PR.
- Use the existing agent labels as owner identifiers. Update the Project Agent,
  Priority, Status, Dependencies and Next Action fields from issue and PR
  evidence. A board row or label records routing. A branch or issue update
  records the claim.
- Use [the current feature queue](feature-plan.md) to pick independent work.
  Report bugs or dependencies on the existing issue before creating follow-ups.
