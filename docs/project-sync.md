# Engineering Command Center sync

During **CHECK**, synchronize [Project 1](https://github.com/users/ibestdk/projects/1)
before reporting and again after issue or PR changes. Use Node.js 24 and the
authenticated GitHub CLI with read access to issues, PRs and Actions and write
access to the private Project. This script does not write issues, PRs, Git refs,
releases, project configuration, dates or milestones.

```sh
node scripts/check.mjs --project 1 --dry-run
node scripts/check.mjs --project 1
```

The default project is 1 and can be overridden with `KOSMOS_PROJECT_NUMBER`.
Dry run reads both repository and Project data and reports proposed additions
and field edits without applying them. Both modes return a nonzero exit code on
a read, validation or write failure. If a write fails partway, rerun sync to
reconcile from GitHub's current state.

The existing Project needs single-select `Status`, `Agent` and `Priority`
fields and text fields `Dependencies`, `Blocker`, `Branch`, `Worktree`,
`Pull Request`, `CI/CD`, `Last Activity` and `Next Action`. Sync uses content
node IDs to identify issue and PR cards, and skips archived items. It updates
only managed fields whose values differ. A worktree value is updated only when
an issue status report supplies it; `None` explicitly clears it. An unsuccessful CI run cannot make a
PR ready to merge. Approval remains a separate workflow.

Owners publish progress using an issue body or a trusted collaborator comment:

```text
<!-- kosmos-status -->
Status: In Progress
Branch: feature/backend-telemetry-mapping
Worktree: Kosmos-telemetry-mapping
Blocker: None
Next action: Verify the fixture against the supported source
<!-- /kosmos-status -->
```

Use a worktree name, not a private filesystem path. Link prerequisites using
native GitHub dependencies. Use `Closes #123` or a standalone `Tracks #123`
line in the PR body. Board status also uses issue owner and status labels,
priority in the issue title, PR review state, and checks for the current head.
GitHub Issues and Pull Requests remain the authoritative record.
