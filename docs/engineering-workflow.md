# Engineering coordination

1. **Intake.** Codex Plus reviews the request against the base branch, existing contracts, issues, PRs and active worktrees. Confirm operator outcomes, data sources, access rules and scope boundaries.
2. **Design.** Reuse existing contracts where possible. Record endpoint and payload changes, authorization and site scope, errors, compatibility, limits and migration impact. Link an architecture decision when a change affects shared design or adds a lasting dependency.
3. **Split and publish.** Create one issue per independently verifiable deliverable using the [task template](../.github/ISSUE_TEMPLATE/engineering-task.md). Set its priority, one owner label, area labels, owned paths, dependencies and acceptance tests. Check closed as well as open issues for duplicates. Put consensus on shared contracts in a linked issue before parallel implementation.
4. **Claim and deliver.** The responsible agent records the branch, base commit, worktree and the next intended check on the issue. Work in an isolated worktree. When blocked, link the dependency and use `status:blocked`. Include evidence and test results in the draft PR after push is approved.
5. **Review and integrate.** Use `status:review` when a linked PR is ready for review. Codex Plus checks acceptance criteria, access control, compatibility, migrations, and CI for the current PR head. Coordinate shared-file changes in merge order and retest after resolving conflicts. Request Best's approval on the reviewed result before merge or deployment.
6. **Close.** Link the merged commit and any release or deployment notes. Record follow-up work as separate issues and update the roadmap.

## Labels and priorities

| Kind | Labels |
| --- | --- |
| Owner (exactly one per task) | `agent:codex-plus`, `agent:codex-business`, `agent:antigravity` |
| Area (one or more) | `area:frontend`, `area:backend`, `area:soc`, `area:noc`, `area:network`, `area:security` |
| Status (when applicable) | `status:blocked`, `status:review` |

**P0** protects production data, availability or release safety. **P1** delivers the current milestone. **P2** follows after the milestone or requires further design. Keep priority in the issue title and body. An open issue with no status label is queued or in progress according to its latest verified update. GitHub issues and PRs are the canonical board. Do not mark an agent as working or finished without a recorded update or repository evidence.

The existing `agent:codex-business` label routes tasks to OpenCode with ChatGPT Business. `agent:antigravity` routes to Antigravity with Google AI Pro. The label is a queue, not a notification or acknowledgement.

## Shared files

- Codex Plus coordinates `contracts/`, authorization conventions, migrations, root `AGENTS.md`, release workflows and cross-lane changes.
- One frontend task at a time owns edits to `web/components/kosmos/noc-routes.ts` and `console.tsx`. Parallel UI tasks can build their isolated modules and fixtures before route registration.
- Secrets, production excerpts and environment-specific credentials stay out of issues, commits and artifacts. Run migration and restore tests in disposable Compose projects.

## Engineering commands

A standalone keyword, matched case-insensitively after trimming whitespace,
starts the following workflow. Start from fresh GitHub evidence: fetch the
remote refs, inspect local worktrees and uncommitted changes, and read the
relevant issues, PR heads, reviews and CI/CD results. Treat GitHub as the
shared record. If access is unavailable, report the blocker. Deduplicate by
scope and PR head, and verify that an external agent has acknowledged a task
or posted evidence before recording progress.

| Keyword | Actions and output |
| --- | --- |
| `CHECK` | Primary daily workflow. Identify new PRs, completed tasks, failed checks, unresolved reviews and blocked dependencies. Review changed PR heads against acceptance criteria, architecture, security and compatibility. Post actionable feedback and update linked issues. Mark verified PRs ready for Best's merge approval and unblock tasks when their dependencies are verified. Update the board, create or assign the next independent work when appropriate, and continue approved lead-owned work. Report actions taken, approvals, risks and next steps. |
| `STATUS` | Report active work by agent, pending PRs, completed features, blockers, dependencies and current priorities. |
| `REVIEW` | Inspect the actual changes and current CI for new or updated PRs awaiting lead review. Record findings, required fixes and merge readiness without duplicating feedback on the same head. |
| `NEXT` | Select the highest-priority independent work. Define priority, owner, dependencies, file ownership, acceptance criteria and tests. Reuse or create appropriately labeled GitHub issues. |
| `SYNC` | Verify frontend/backend integration, shared API contracts, database and migration dependencies, docs and overlapping code changes. Record integration order and discrepancies. |
| `AUDIT` | Inspect security, performance, reliability, dependencies, code quality and technical debt. Rank verified findings and create bounded remediation issues. |
| `ROADMAP` | Reconcile the roadmap with repository and board evidence, revisit priorities and feature gaps, and maintain the feature plan. |
| `RELEASE` | Validate CI, tests, migrations, security, documentation and unresolved issues against the candidate commit. Present the candidate and request approval before publishing or deploying. |

Keep each run bounded. Preserve all uncommitted work and stop at missing access,
a blocking dependency or pending approval. A keyword does not authorize a
push, merge, release publication or deployment. Use Thai for progress and
English for repository artifacts.
