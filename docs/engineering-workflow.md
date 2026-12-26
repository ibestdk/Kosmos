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
