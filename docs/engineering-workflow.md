# Engineering coordination

1. **Intake.** Codex Plus reviews the request against the base branch, existing contracts, issues, PRs and active worktrees. Confirm operator outcomes, data sources, access rules and scope boundaries.
2. **Design.** Reuse existing contracts where possible. Record endpoint and payload changes, authorization and site scope, errors, compatibility, limits and migration impact. Link an architecture decision when a change affects shared design or adds a lasting dependency.
3. **Split and publish.** Create one issue per independently verifiable deliverable using the [task template](../.github/ISSUE_TEMPLATE/engineering-task.md). Set its priority, one owner label, area labels, owned paths, dependencies and acceptance tests. Check closed as well as open issues for duplicates. Use the domain owner for all layers of a feature. If multiple domains depend on new behavior, link the Core-owned contract issue and specify separate implementation and verification scopes for each consumer.
4. **Claim and deliver.** The responsible agent records the branch, base commit, worktree and the next intended check on the issue. Work in an isolated worktree. When blocked, link the dependency and use `status:blocked`. Include evidence and test results in the draft PR after push is approved.
5. **Review and integrate.** Use `status:review` when a linked PR is ready for review. Codex Plus checks acceptance criteria, access control, compatibility, migrations, and CI for the current PR head. Coordinate shared-file changes in merge order and retest after resolving conflicts. Request Best's approval on the reviewed result before merge or deployment.
6. **Close.** Link the merged commit and any release or deployment notes. Record follow-up work as separate issues and update the roadmap.

## Labels and priorities

| Kind | Labels |
| --- | --- |
| Owner (exactly one per task) | `agent:codex-plus`, `agent:codex-business`, `agent:antigravity` |
| Area (one or more) | `area:frontend`, `area:backend`, `area:soc`, `area:noc`, `area:network`, `area:security` |
| Status (when applicable) | `status:blocked`, `status:review` |

**P0** protects production data, availability or release safety. **P1** delivers the current milestone. **P2** follows after the milestone or requires further design. Keep priority in the issue title and body. GitHub issues and PRs are the shared record, and the Command Center displays their current state.

Route by [domain ownership](domain-ownership.md). Keep `area:frontend` and `area:backend` as impact tags. Use the agent label to populate the Project Agent field. Acknowledge work through an issue update, linked branch, or other repository evidence. Preserve historical labels and active claims. An agreed transfer records the current branch, verification, remaining work and the incoming owner before changing the issue label or board.

## Status reports

Add a complete block to the issue body or a comment. Use `None` for values
that do not apply. Use a worktree name or repository-relative identifier because
Kosmos issues are public. Link the PR in the same update and include the latest
verification evidence. CHECK reads status blocks from the issue and its 50 latest
comments by owners, members, or collaborators.

```text
<!-- kosmos-status -->
Status: In Progress
Branch: feature/noc-telemetry-mapping
Worktree: Kosmos-telemetry-mapping
Blocker: None
Next action: Verify the mapping against the sanitized fixtures
<!-- /kosmos-status -->
```

Report Backlog, Ready, In Progress, and non-issue blockers on the issue. Use
native GitHub dependency links for issue blockers and clear `status:blocked`
when the blocker is resolved. Record whether a dependency gates all work or only integrated acceptance. Continue isolated implementation against agreed fixtures when its scope permits. A draft PR provides evidence of in-progress work.
An open, non-draft PR supplies review status. Ready to Merge requires approval,
a clean merge state, and successful CI on the current head. A closed issue is
Done. Reopen an issue if work is still required.

## Shared files

- Follow the [path and boundary matrix](domain-ownership.md#repository-paths). Domain owners own their feature UI and scoped API, including tests and fixtures.
- Codex Plus owns shared contracts, PostgreSQL architecture and migrations, auth, the app shell, common CI and release workflows. Agree on the shared change and merge order on the issue before editing concurrent work.
- Antigravity owns NOC route and sidebar definitions. Coordinate changes in the shared console with Codex Plus. Build isolated views and fixtures while registration is pending.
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
| `CHECK` | Run [Command Center synchronization](#engineering-command-center) when the canonical writer is available. Sync before reporting and after issue or PR updates. Identify new PRs, completed tasks, failed checks, unresolved reviews and blocked dependencies. Review changed PR heads against acceptance criteria, architecture, security and compatibility. Post actionable feedback and update linked issues. Mark verified PRs ready for Best's merge approval and unblock tasks when their dependencies are verified. Create or assign the next independent work when appropriate and continue approved lead-owned work. Report actions taken, approvals, risks and next steps. |
| `STATUS` | Report active work by agent, pending PRs, completed features, blockers, dependencies and current priorities. |
| `REVIEW` | Inspect the actual changes and current CI for new or updated PRs awaiting lead review. Record findings, required fixes and merge readiness without duplicating feedback on the same head. |
| `NEXT` | Select the highest-priority independent work. Define priority, owner, dependencies, file ownership, acceptance criteria and tests. Reuse or create appropriately labeled GitHub issues. |
| `SYNC` | Verify integration across domains and between each module's UI and API, shared API contracts, database and migration dependencies, docs and overlapping code changes. Record integration order and discrepancies. |
| `AUDIT` | Inspect security, performance, reliability, dependencies, code quality and technical debt. Rank verified findings and create bounded remediation issues. |
| `ROADMAP` | Reconcile the roadmap with repository and board evidence, revisit priorities and feature gaps, and maintain the feature plan. |
| `RELEASE` | Validate CI, tests, migrations, security, documentation and unresolved issues against the candidate commit. Present the candidate and request approval before publishing or deploying. |

## Engineering Command Center

The [GitHub Project](https://github.com/users/ibestdk/projects/1) references the
original issues and PRs. The issue title is the task. Owner labels, title priority,
dependency links, status reports, PR reviews, and Actions runs supply the dashboard
fields. Use `Closes #123` in a PR description to link the issue, or put
`Tracks #123` on its own line if the issue should stay open after merge.
Open PRs without a task show a next action to add the link.

Until [#62](https://github.com/ibestdk/Kosmos/issues/62) delivers the canonical board writer, read GitHub directly during CHECK and make targeted Project updates. After the writer is available on the branch, run it from the repository with Node.js and the authenticated GitHub CLI. Live sync
requires Projects write access and writes only to the specified Project. It
updates existing items and skips archived items. CI links point to the PR head's
CI run. For merged PRs, CHECK reports the publish workflow and GitHub deployment
record for the merge commit when present. Worktree names come from the issue
report or an observed local worktree for the linked branch.

```sh
node scripts/check.mjs
node scripts/check.mjs --dry-run
```

CHECK defaults to Project 1. Override it with `--project <number>` or
`KOSMOS_PROJECT_NUMBER`. Dry run reads GitHub and previews pending changes without writing to the board. The coordination PR supplies this workflow and the templates. The standalone sync PR delivers the writer and closes #62. Validate field and view setup in #62 before changing the existing board layout. Change layouts, filters and visible fields as required by the engineering workflow.

| View | Layout | Scope |
| --- | --- | --- |
| All Engineering Tasks | Table | Engineering issues |
| Tasks by Agent | Table | Engineering issues grouped by Agent |
| Kanban by Status | Board | Engineering issues by workflow status |
| PRs Awaiting Review | Table | PRs in In Review, including PRs with failed CI |
| Blocked Tasks | Table | Issues in Blocked |
| Development Roadmap | Roadmap | Engineering issues on a timeline |

In **Tasks by Agent**, select **Group by → Agent** and save. GitHub's view API
does not expose grouping writes. In **Development Roadmap**, choose **Start Date**
and **Target Date** if GitHub has selected different fields. Enter dates when Best
confirms them. Unscheduled work remains in the issue views. CHECK leaves dates
and milestones under project-owner control.

Keep each run bounded. Preserve all uncommitted work and stop at missing access,
a blocking dependency or pending approval. A keyword does not authorize a
push, merge, release publication or deployment. Use Thai for progress and
English for repository artifacts.
