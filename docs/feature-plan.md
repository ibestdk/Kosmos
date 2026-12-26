# KOSMOS feature plan and GitHub task queue

Baseline: v0.22.5, main at 14ff116. The 101-entry NOC menu includes 54 entries marked Planned at this baseline. Treat the menu as a navigation inventory; use linked issues and verification evidence to track delivered capability.

## Team and handoffs

| Role | Owner | Work |
| --- | --- | --- |
| Project owner | Best | Confirm scope and milestones |
| Lead engineer | Codex Plus | Maintain the plan and GitHub queue, coordinate shared changes, review PRs |
| Backend | OpenCode with ChatGPT Business | API, ingestion and SOC/NOC, network and infrastructure integrations |
| Frontend | Antigravity with Google AI Pro | Next.js views, NOC routes and operator workflows |

Use [AGENTS.md](../AGENTS.md) and the [engineering workflow](engineering-workflow.md) in every worktree. Supplemental automation may help with isolated verification, but the issue owner remains responsible for evidence and the handoff.

## Wave 1 — active queue

OpenCode starts with integration examples while Antigravity addresses Service Dependency Map review. The latency UI depends on the telemetry mapping and a verified backend handoff. Priorities reflect data recovery and operator value.

| Task | Primary lane | Handoff |
| --- | --- | --- |
| [K4 Backup and restore](https://github.com/ibestdk/Kosmos/issues/52) · P0 | Codex Plus | Disposable drill and CI passed. [PR #59](https://github.com/ibestdk/Kosmos/pull/59) merged. |
| [Engineering Command Center](https://github.com/ibestdk/Kosmos/issues/62) · P1 | Codex Plus | Extend the [engineering workflow](engineering-workflow.md#engineering-command-center) in [PR #55](https://github.com/ibestdk/Kosmos/pull/55). |
| [K1 Service dependency map](https://github.com/ibestdk/Kosmos/issues/49) · P1 | Antigravity | [PR #54](https://github.com/ibestdk/Kosmos/pull/54) needs review follow-up on automatic impact requests. |
| [K2a Latency and loss mapping](https://github.com/ibestdk/Kosmos/issues/50) · P1 | OpenCode | After #51, confirm source keys, units, missing data and site scope. Mapping and fixtures only. |
| [K2 Network quality ingestion and history](https://github.com/ibestdk/Kosmos/issues/60) · P1 | Codex Plus | Blocked on source evidence from #50. Review an additive contract, authorization and migration before backend implementation. |
| [K2b Latency and loss view](https://github.com/ibestdk/Kosmos/issues/53) · P1 | Antigravity | Blocked on #50 and verified #60 handoff. Coordinate route edits after K1. |
| [K3 Zabbix and Wazuh examples](https://github.com/ibestdk/Kosmos/issues/51) · P1 | OpenCode | First independent backend task. Keep fixtures and docs separate from the mapping task. |
| [Asset Detail charts and resilience](https://github.com/ibestdk/Kosmos/issues/56) · P1 | Antigravity | [PR #57](https://github.com/ibestdk/Kosmos/pull/57) follows #54 for shared console changes; review automated test coverage. |
| [Bindings-only read API](https://github.com/ibestdk/Kosmos/issues/58) · P2 | OpenCode | Additive endpoint for later HAProxy graph enrichment. Service-to-asset mapping can ship independently. |

### K1 — [P1] Add a service dependency map

Reuse existing service dependency and impact data. Start in the Service Health UI and wire the dedicated NOC route.

**Acceptance criteria.** Show recorded service-to-asset edges and health for the selected site. Handle disconnected services and empty results. Verify direct navigation and existing role access. Assess service-to-service modeling separately if needed.

**GitHub issue.** [#49](https://github.com/ibestdk/Kosmos/issues/49).

### K2 — [P1] Add latency and packet-loss views for network assets

Start with metric history, normalized ingestion and the NOC inventory. Document the supported metric keys and units.

**Acceptance criteria.** Show reported latency and loss over a selectable range. Distinguish absent data from zero loss and preserve site filtering. Verify with replayed telemetry.

**GitHub issues.** Mapping [#50](https://github.com/ibestdk/Kosmos/issues/50), ingestion and history [#60](https://github.com/ibestdk/Kosmos/issues/60), UI [#53](https://github.com/ibestdk/Kosmos/issues/53).

### K3 — [P1] Package Zabbix and Wazuh normalization examples

Own `examples/`, ingestion documentation and fixture validation. Reuse the v1 ingestion contract.

**Acceptance criteria.** Provide version-scoped n8n examples with sanitized fixtures. Verify Zabbix problem/recovery, Wazuh alert delivery and unsupported input handling.

**GitHub issue.** [#51](https://github.com/ibestdk/Kosmos/issues/51).

### K4 — [P0] Verify backup and restore on a disposable Compose deployment

Own backup verification and the operations runbook. Use generated demo records in an isolated Compose project.

**Acceptance criteria.** Restore into a fresh database, verify readiness and retained records, record timings and failure steps. Guard against targeting a live deployment.

**GitHub issue.** [#52](https://github.com/ibestdk/Kosmos/issues/52).

K1 and K2 both need NOC navigation changes. Keep feature code in separate modules and coordinate the final edits to `web/components/kosmos/noc-routes.ts` and `console.tsx`. Claim one issue per agent, work from a separate branch or worktree, and link the PR and verification results on the issue. Record blockers in the issue so the next agent can pick an independent task.

## Wave 2 — extend existing operator workflows

| Work item | Scope and sequencing |
| --- | --- |
| Network telemetry | K2 covers Latency & Packet Loss. Extend with Interfaces & Ports and WAN & ISP once the metric keys and units are verified. |
| Service checks | K1 covers Service Dependency Map. Scope Database Monitoring and DNS Monitoring against the existing probe pipeline and define what each check measures. |
| Backup evidence | Following K4, surface Backup Overview, Backup Jobs, Backup History and Replication Status from a defined evidence source. Add Disaster Recovery workflows and make Restore Verification surface drill results. |
| Logs | Build System Logs and Application Logs on validated sources and retention limits. Add Saved Queries after filters stabilize. Start from Traffic Trace and specify durable collection and offsets. |
| Operations | Scope Maintenance Calendar, Change Management and Scheduled Tasks together. Reuse incident checklists and on-call data for Daily Checklist and Shift Handover. |
| Incident workflows | Scope dedicated Root Cause Analysis and post-incident review workflows around existing incident evidence, review history and reports. |
| AI incident views | Define dedicated Alert Analysis, Incident Summary and Root Cause Suggestions views using existing triage, analyst review and routing budget controls. |
| Reporting | Define Performance Reports and Scheduled Reports once source coverage and reporting periods are established. Track configurable personal timezone and richer compliance exports here. |
| Knowledge base | Extend Runbooks with SOP, Troubleshooting Guides and Known Issues. |

## Wave 3 — define data sources and contracts before implementation

| Work item | Scope and dependency |
| --- | --- |
| Network inventory | Network Topology, VPN Monitoring, and VLAN & IPAM. Verify inventory sources and identifiers before graph or IPAM work. |
| Infrastructure | Physical Servers, Virtualization, Virtual Machines, Operating Systems, Storage & Ceph, Power & Environment. Establish provider-specific asset and metric mappings. |
| Containers | Cluster Overview, Nodes, Namespaces, Workloads & Pods, Ingress & Services, Persistent Volumes. Start with read-only inventory and define cluster identity and refresh limits. |
| Asset lifecycle | Rack Management, Warranty & Lifecycle and Software Licenses. Define data ownership and import sources. |
| Automation | Workflows, Execution History, Approval Requests and Auto Remediation. Design permissions, approvals and audit evidence before enabling any automated action. |
| Analytics | Anomaly Detection, Capacity Prediction and Capacity Planning. Depends on representative historical telemetry and an evaluation baseline. |
| Integration management | API Management and Webhooks. Define credential lifecycle, delivery retries and event contracts before implementing UI. |
| Deployment | Track production hardening and restore evidence using K4. Define availability and deployment requirements before expanding beyond the current single-instance scope. |

## GitHub publication

The [Engineering Command Center](https://github.com/users/ibestdk/projects/1) tracks the linked issues. Before marking a task claimed, under review or complete, verify an issue update, a linked commit or PR, and the applicable CI evidence. Wave 2 and Wave 3 are roadmap candidates pending intake and decomposition.
