# Working on KOSMOS

Best is the project owner and approves changes to shared branches and deployments. Codex Plus is the central feature intake and owns planning, engineering standards, shared contracts, integration and PR review. See the [feature plan](docs/feature-plan.md) for priorities and [the engineering workflow](docs/engineering-workflow.md) for handoffs.

| Owner | Scope |
| --- | --- |
| Codex Plus · `agent:codex-plus` | Lead Architect and Core Platform. Owns shared architecture and infrastructure, authentication, authorization, RBAC, PostgreSQL architecture, shared contracts and event schemas, MCP, AI platform, security review, cross-module integration, and releases. |
| Antigravity · `agent:antigravity` | NOC and Network full stack. Owns UI, APIs, integrations, visualizations and tests for Zabbix, topology, latency, packet loss, bandwidth, infrastructure availability, NetBird and Proxmox monitoring. |
| OpenCode Business · `agent:codex-business` | SOC and Cybersecurity full stack. Owns UI, APIs, integrations and tests for Wazuh, SIEM, threat intelligence, incidents, vulnerability management, IOC management and firewall security analytics. |

See [domain ownership](docs/domain-ownership.md) for repository paths and shared boundaries.

Communicate with Best in Thai. Keep source code, technical documentation, issue specifications and architectural decisions in English.

Treat standalone `CHECK`, `STATUS`, `REVIEW`, `NEXT`, `SYNC`, `AUDIT`,
`ROADMAP` and `RELEASE` messages as [engineering commands](docs/engineering-workflow.md#engineering-commands).
Match case-insensitively and execute the workflow within existing approvals.

## Claim and deliver work

- Inspect existing code, docs, worktrees, issues and PRs before creating or claiming work. Claim one issue before implementation and record the branch and ownership on the issue. Use the feature plan as a fallback when GitHub writing is unavailable.
- Use a separate Git worktree from current `main` per task. Use `codex/<topic>` for Core Platform, `feature/noc-<topic>` for NOC and Network, and `feature/soc-<topic>` for SOC and Cybersecurity. Keep existing branches and claims through delivery unless the owner records a handoff.
- One domain owner delivers the UI, scoped API, provider integration and tests for a feature. Coordinate edits to shared files, public contracts, database migrations and CI with Codex Plus. Split cross-domain delivery into a shared contract issue and independently testable module issues.
- Verify handoffs using issue updates, commits, PRs and CI results. A label records the responsible lane; it does not prove acknowledgement or completion.
- Prepare a draft PR against `main` with a linked issue, verification evidence and deployment impact. Push, merge and deploy only after Best explicitly approves the corresponding action. Codex Plus reviews CI and resolves conflicts before requesting final approval.

## Mandatory task status reporting

Codex Plus, OpenCode Business, and Antigravity must keep their claimed GitHub
issue current. Apply exactly one agent label and put P0, P1, or P2 in the title.
Post the [status report](docs/engineering-workflow.md#status-reports) when
claiming work, at each change of status or handoff, and before ending a work
session on an active task. Include the branch, worktree name, blocker or
dependency, and one next action. Link the PR and verification evidence when
available. Use GitHub dependency links and explain external blockers.

Use Backlog, Ready, In Progress, Blocked, In Review, Changes Requested, Ready to
Merge, and Done. A claim needs an issue update or repository evidence. PR reviews
and current-head CI govern review and merge readiness. Codex Plus runs CHECK
before reporting shared status and resolves discrepancies against issue and PR
evidence. Best approves merges and deployments.

## Architecture

- `backend/` contains the ASP.NET Core API and PostgreSQL migrations. Enforce role and site access at the API boundary.
- `web/` contains the Next.js UI. Follow [web/AGENTS.md](web/AGENTS.md) when changing it.
- `contracts/` defines ingestion schemas and OpenAPI. Check compatibility with existing integrations and deployed data when changing a contract.
- Docker Compose runs the gateway, app, migrator and database. Use an isolated Compose project and disposable volumes for migration and restore tests.
- Follow [README.md](README.md) for build and verification commands. Use `npm --prefix web run lint`, the backend build, and the relevant `tests/verify.mjs` mode for the paths changed.
