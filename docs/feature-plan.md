# KOSMOS feature plan and GitHub task queue

The ownership review used main at `35e12e9` as the repository baseline, with
v0.22.5 in the VERSION file. The [Engineering Command Center](https://github.com/users/ibestdk/projects/1)
and the linked pull requests hold the live task state. See [domain ownership](domain-ownership.md)
and [the engineering workflow](engineering-workflow.md) for routing and handoffs.

## Active engineering queue

| Owner | Issue and priority | Next deliverable and verification |
| --- | --- | --- |
| Codex Plus | [#62 Command Center sync](https://github.com/ibestdk/Kosmos/issues/62) · P1 | Keep [#55](https://github.com/ibestdk/Kosmos/pull/55) scoped to coordination docs and templates. Use [#63](https://github.com/ibestdk/Kosmos/pull/63) for the CHECK writer, reconcile setup and view support, verify current-head CI and repeat-sync behavior, and save the Tasks by Agent grouping. |
| Codex Plus | [#64 Standalone Command Center](https://github.com/ibestdk/Kosmos/issues/64) · P1 | Continue on the existing branch using fixtures. Live integration acceptance follows #62 and must verify read-only synchronization and rate-limit handling. |
| Antigravity | [#99 NetBird peer availability](https://github.com/ibestdk/Kosmos/issues/99) · P1 | Verify the actual C# adapter directly in [#114](https://github.com/ibestdk/Kosmos/pull/114) before any acceptance of a public API or schema change. |
| OpenCode Business | [#100 IOC evidence drill-down](https://github.com/ibestdk/Kosmos/issues/100) · P1 | Core review and all current-head checks passed on [#105](https://github.com/ibestdk/Kosmos/pull/105). Await merge approval. |
| OpenCode Business | [#103 Workspace](https://github.com/ibestdk/Kosmos/issues/103) and [#112 Event Search](https://github.com/ibestdk/Kosmos/issues/112) · P1 | Resolve the shared views conflict in #107 first. Integrate #119 after #103 and the #111 coverage contract. |
| OpenCode Business | [#104 Vulnerability contract](https://github.com/ibestdk/Kosmos/issues/104) and [#110 Inventory](https://github.com/ibestdk/Kosmos/issues/110) · P1 | Finalize snapshot ordering, replay, site authorization and retention in #109. #110 depends on #104. |

## Delivered foundations

Preserve existing implementation and task history for these merged outcomes.

| Outcome | Repository evidence |
| --- | --- |
| Disposable PostgreSQL restore drill and bounded drill history | [#59](https://github.com/ibestdk/Kosmos/pull/59), [#97](https://github.com/ibestdk/Kosmos/pull/97) |
| Service dependency map, asset metric charts and graph bindings | [#54](https://github.com/ibestdk/Kosmos/pull/54), [#57](https://github.com/ibestdk/Kosmos/pull/57), [#74](https://github.com/ibestdk/Kosmos/pull/74), [#89](https://github.com/ibestdk/Kosmos/pull/89) |
| Zabbix/Wazuh examples, latency and packet-loss ingestion, and operator views | [#72](https://github.com/ibestdk/Kosmos/pull/72), [#95](https://github.com/ibestdk/Kosmos/pull/95), [#96](https://github.com/ibestdk/Kosmos/pull/96) |
| NOC operator UX, operational loops, live collectors and automation | [#120](https://github.com/ibestdk/Kosmos/pull/120), [#121](https://github.com/ibestdk/Kosmos/pull/121), [#122](https://github.com/ibestdk/Kosmos/pull/122), [#123](https://github.com/ibestdk/Kosmos/pull/123) |
| SSL, transport diagnostics, shift handover and website/API monitoring routes | [#90](https://github.com/ibestdk/Kosmos/pull/90), [#93](https://github.com/ibestdk/Kosmos/pull/93), [#94](https://github.com/ibestdk/Kosmos/pull/94), [#98](https://github.com/ibestdk/Kosmos/pull/98) |
## Wave 2 — extend existing operator workflows

| Work item | Scope and sequencing |
| --- | --- |
| Network telemetry | Build on the delivered latency and packet-loss views. Extend with Interfaces & Ports and WAN & ISP once the metric keys and units are verified. |
| Service checks | Build on the delivered Service Dependency Map. Scope Database Monitoring and DNS Monitoring against the existing probe pipeline and define what each check measures. |
| Backup evidence | Build on restore drill evidence to surface Backup Overview, Backup Jobs, Backup History and Replication Status from a defined evidence source. Add Disaster Recovery workflows and extend Restore Verification with operational evidence. |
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
| Deployment | Track production hardening and restore evidence using the existing restore drill. Define availability and deployment requirements before expanding beyond the current single-instance scope. |

## GitHub publication

The [Engineering Command Center](https://github.com/users/ibestdk/projects/1) tracks the linked issues. Before marking a task claimed, under review or complete, verify an issue update, a linked commit or PR, and the applicable CI evidence. Wave 2 and Wave 3 are roadmap candidates pending intake and decomposition.
