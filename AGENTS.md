# Working on KOSMOS

Best is the project owner and approves changes to shared branches and deployments. Codex Plus is the central feature intake and owns planning, engineering standards, shared contracts, integration and PR review. See the [feature plan](docs/feature-plan.md) for priorities and [the engineering workflow](docs/engineering-workflow.md) for handoffs.

| Owner | Scope |
| --- | --- |
| Codex Plus | Architecture, core development, complex implementation, security, database and shared API decisions, CI/CD and release readiness |
| OpenCode with ChatGPT Business | Backend and SOC, NOC, network and infrastructure integrations; use `agent:codex-business` |
| Antigravity with Google AI Pro | Frontend, UX, visualization and browser verification; use `agent:antigravity` |

Communicate with Best in Thai. Keep source code, technical documentation, issue specifications and architectural decisions in English.

Treat standalone `CHECK`, `STATUS`, `REVIEW`, `NEXT`, `SYNC`, `AUDIT`,
`ROADMAP` and `RELEASE` messages as [engineering commands](docs/engineering-workflow.md#engineering-commands).
Match case-insensitively and execute the workflow within existing approvals.

## Claim and deliver work

- Inspect existing code, docs, worktrees, issues and PRs before creating or claiming work. Claim one issue before implementation and record the branch and ownership on the issue. Use the feature plan as a fallback when GitHub writing is unavailable.
- Use a separate Git worktree from current `main` per task. Use `codex/<topic>` for Codex Plus, `feature/backend-<topic>` for OpenCode and `feature/frontend-<topic>` for Antigravity. Preserve other agents' local changes.
- Coordinate API contracts, migrations, NOC navigation and CI changes with Codex Plus before adding shared files to a task's scope.
- Verify handoffs using issue updates, commits, PRs and CI results. A label records the responsible lane; it does not prove acknowledgement or completion.
- Prepare a draft PR against `main` with a linked issue, verification evidence and deployment impact. Push, merge and deploy only after Best explicitly approves the corresponding action. Codex Plus reviews CI and resolves conflicts before requesting final approval.

## Architecture

- `backend/` contains the ASP.NET Core API and PostgreSQL migrations. Enforce role and site access at the API boundary.
- `web/` contains the Next.js UI. Follow [web/AGENTS.md](web/AGENTS.md) when changing it.
- `contracts/` defines ingestion schemas and OpenAPI. Check compatibility with existing integrations and deployed data when changing a contract.
- Docker Compose runs the gateway, app, migrator and database. Use an isolated Compose project and disposable volumes for migration and restore tests.
- Follow [README.md](README.md) for build and verification commands. Use `npm --prefix web run lint`, the backend build, and the relevant `tests/verify.mjs` mode for the paths changed.
