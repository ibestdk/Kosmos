import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

const repository = "ibestdk/Kosmos";
const agents = {
  "agent:codex-plus": "Codex Plus",
  "agent:codex-business": "OpenCode Business",
  "agent:antigravity": "Antigravity",
};

function gh(...args) {
  return JSON.parse(execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, timeout: 30_000 }));
}

function graphql(query, variables = {}) {
  const raw = execFileSync("gh", ["api", "graphql", "--input", "-"], {
    input: JSON.stringify({ query, variables }), encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024, timeout: 30_000,
  });
  const response = JSON.parse(raw);
  if (response.errors) throw new Error(response.errors.map(error => error.message).join("\n"));
  return response.data;
}

function mutate(name, input, selection) {
  const type = name[0].toUpperCase() + name.slice(1) + "Input";
  return graphql(`mutation($input:${type}!) { ${name}(input:$input) { ${selection} } }`, { input })[name];
}

function collect(query, variables, connection) {
  const nodes = [];
  let cursor = null;
  do {
    const page = connection(graphql(query, { ...variables, cursor }));
    nodes.push(...page.nodes);
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (cursor);
  return nodes;
}

const pageInfo = "pageInfo { hasNextPage endCursor }";
const trustedAssociations = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const statusFields = new Map(["Status", "Branch", "Worktree", "Blocker", "Dependency gate", "Next action"]
  .map(field => [field.toLowerCase(), field]));
const issueQuery = `query($cursor:String) {
  repository(owner:"ibestdk", name:"Kosmos") {
    issues(first:50,after:$cursor) {
      ${pageInfo}
      nodes { id number title url state updatedAt body
        authorAssociation
        labels(first:50) { nodes { name } }
        blockedBy(first:50) { nodes { state url } ${pageInfo} }
        comments(last:50) { nodes { body authorAssociation updatedAt } }
      }
    }
  }
}`;
const prQuery = `query($cursor:String) {
  repository(owner:"ibestdk", name:"Kosmos") {
    pullRequests(first:50,after:$cursor) {
      ${pageInfo}
      nodes { id number title url state isDraft updatedAt reviewDecision mergeStateStatus
        headRefName headRefOid baseRefName mergedAt mergeCommit { oid } body
        closingIssuesReferences(first:50) { nodes { id } ${pageInfo} }
      }
    }
  }
}`;

export function report(issue) {
  const reports = [{ body: issue.body, authorAssociation: issue.authorAssociation },
    ...issue.comments.nodes];
  const fields = {};
  for (const entry of reports.filter(entry => trustedAssociations.has(entry.authorAssociation))) {
    const blocks = entry.body.matchAll(/<!-- kosmos-status -->\s*([\s\S]*?)\s*<!-- \/kosmos-status -->/g);
    for (const [, block] of blocks) {
      for (const line of block.split(/\r?\n/)) {
        const field = line.trim().replace(/^[-*+]\s+/, "");
        const match = /^(?:\*\*)?([^:*]+?)(?:\*\*)?:\s*(?:\*\*\s+)?(.+)$/.exec(field);
        if (!match) continue;
        const name = statusFields.get(match[1].trim().toLowerCase());
        if (name && match[2].trim()) fields[name] = match[2].trim();
      }
    }
  }
  return fields;
}

function closurePending(issue, prs) {
  return issue.state === "OPEN" && prs.some(pr => pr.state === "MERGED" && pr.baseRefName === "main"
    && pr.mergedAt && pr.mergedAt >= issue.updatedAt
    && pr.closingIssuesReferences.nodes.some(ref => ref.id === issue.id));
}

export function reconcileIssueClosure(issue, prs, reread) {
  if (!closurePending(issue, prs)) return { issue, pending: false };
  const current = { ...issue, ...reread(issue.id) };
  return { issue: current, pending: closurePending(current, prs) };
}

export function recordedReview(head, comments) {
  let status;
  for (const comment of comments) {
    if (!trustedAssociations.has(comment.authorAssociation)) continue;
    const blocks = comment.body.matchAll(
      /^<!-- kosmos-review -->\r?\nHead: ([0-9a-f]{40})\r?\nStatus: (Changes Requested|In Review)\r?\n<!-- \/kosmos-review -->\r?$/gm,
    );
    for (const [, commit, decision] of blocks) {
      if (commit === head) status = decision;
    }
  }
  return status;
}

function reviewContext(pr) {
  const { node } = graphql(`query($id:ID!) {
    node(id:$id) { ... on PullRequest {
      headRefOid reviewDecision
      comments(last:50) { nodes { body authorAssociation } }
      latestOpinionatedReviews(first:100) {
        ${pageInfo}
        nodes { state commit { oid } }
      }
    } }
  }`, { id: pr.id });
  if (node.headRefOid !== pr.headRefOid) throw new Error(`PR head changed during CHECK: ${pr.url}. Rerun sync.`);
  if (node.latestOpinionatedReviews.pageInfo.hasNextPage) throw new Error(`Too many reviews on ${pr.url}.`);
  const currentReviews = node.latestOpinionatedReviews.nodes.filter(review => review.commit?.oid === pr.headRefOid);
  return {
    decision: currentReviews.some(review => review.state === node.reviewDecision) ? node.reviewDecision : undefined,
    recorded: recordedReview(pr.headRefOid, node.comments.nodes),
  };
}

function result(run) {
  if (!run) return "No run";
  if (run.status !== "completed") return "Pending";
  if (run.conclusion === "success") return "Passed";
  if (run.conclusion === "skipped" || run.conclusion === "neutral") return "Skipped";
  return "Failed (" + (run.conclusion ?? "unknown") + ")";
}

function evidence(pr) {
  const base = `repos/${repository}/actions/workflows`;
  const ci = gh("api", `${base}/ci.yml/runs?head_sha=${pr.headRefOid}&event=pull_request&per_page=100`)
    .workflow_runs.find(run => run.head_sha === pr.headRefOid);
  const mergedSha = pr.mergeCommit?.oid;
  const release = mergedSha && gh("api", `${base}/release.yml/runs?head_sha=${mergedSha}&per_page=1`).workflow_runs[0];
  return {
    ci: result(ci),
    details: [`CI ${result(ci)}`, ci?.html_url,
      `Release ${mergedSha ? result(release) : "Not applicable"}`, release?.html_url].filter(Boolean).join(" · "),
    activity: [pr.updatedAt, ci?.updated_at, release?.updated_at].filter(Boolean).sort().at(-1),
  };
}

export function taskStatus(issue, labels, progress, blockers, prs) {
  if (issue.state === "CLOSED") return "Done";
  if ((blockers.length && progress["Dependency gate"] !== "Integration")
    || labels.includes("status:blocked") || progress.Status === "Blocked") return "Blocked";
  const open = prs.filter(pr => pr.state === "OPEN");
  if (open.some(pr => pr.review?.decision === "CHANGES_REQUESTED"
    || pr.review?.recorded === "Changes Requested")) return "Changes Requested";
  if (open.length && !blockers.length && open.every(pr => !pr.isDraft && pr.review?.decision === "APPROVED"
    && pr.mergeStateStatus === "CLEAN" && pr.evidence.ci === "Passed")) return "Ready to Merge";
  if (open.some(pr => !pr.isDraft || pr.review?.recorded === "In Review")) return "In Review";
  if (open.length || progress.Status === "In Progress") return "In Progress";
  if (labels.includes("status:review")) return "In Review";
  return progress.Status === "Ready" ? "Ready" : "Backlog";
}

const nextActions = {
  "Backlog": "Triage and confirm scope",
  "Ready": "Claim the issue and report the worktree",
  "In Progress": "Post verification and link the draft PR",
  "Blocked": "Resolve the blocker and report the handoff",
  "In Review": "Review the current PR head and CI",
  "Changes Requested": "Address review feedback on the current head",
  "Ready to Merge": "Request Best’s merge approval",
  "Done": "",
};

function snapshot() {
  const issues = collect(issueQuery, {}, data => data.repository.issues);
  const prs = collect(prQuery, {}, data => data.repository.pullRequests);
  const tasks = [];
  const relevant = new Map();
  for (const issue of issues) {
    const labels = issue.labels.nodes.map(label => label.name);
    const owners = labels.map(label => agents[label]).filter(Boolean);
    if (!owners.length && !labels.some(label => label.startsWith("area:")) && !/^\[P[012]\]/.test(issue.title)) continue;
    if (owners.length !== 1) console.warn(`Issue #${issue.number} needs exactly one agent label`);
    if (issue.blockedBy.pageInfo.hasNextPage) throw new Error(`Too many dependencies on issue #${issue.number}`);
    const progress = report(issue);
    const linked = prs.filter(pr => {
      if (pr.closingIssuesReferences.pageInfo.hasNextPage) throw new Error(`Too many closing links on ${pr.url}`);
      return pr.closingIssuesReferences.nodes.some(ref => ref.id === issue.id)
        || pr.body.split(/\r?\n/).some(line => line.trim() === `Tracks #${issue.number}`);
    });
    for (const pr of linked) relevant.set(pr.id, pr);
    tasks.push({ issue, labels, owners, progress, linked });
  }
  // Include open unlinked PRs in the review queue so missing issue links stay visible.
  for (const pr of prs.filter(pr => pr.state === "OPEN")) relevant.set(pr.id, pr);
  for (const pr of relevant.values()) {
    pr.evidence = evidence(pr);
    if (pr.state === "OPEN") pr.review = reviewContext(pr);
  }

  const dependencies = issue => issue.blockedBy.nodes.filter(dep => dep.state !== "CLOSED").map(dep => dep.url);
  const rows = tasks.map(({ issue: earlier, labels, owners, progress, linked }) => {
    const { issue, pending } = reconcileIssueClosure(earlier, linked, id => {
      const { node } = graphql(`query($id:ID!) { node(id:$id) { ... on Issue { state updatedAt } } }`, { id });
      if (!node?.state || !node.updatedAt) throw new Error(`Could not verify issue ${earlier.url} after its closing PR merged.`);
      return node;
    });
    const blockers = dependencies(issue);
    const status = taskStatus(issue, labels, progress, blockers, linked);
    const current = linked.filter(pr => pr.state === "OPEN");
    const visible = current.length ? current : linked.filter(pr => pr.state === "MERGED");
    return { id: issue.id, title: issue.title, url: issue.url, fields: {
      Agent: owners.length === 1 ? owners[0] : "",
      Priority: issue.title.match(/^\[(P[012])\]/)?.[1] ?? "",
      ...(pending ? {} : { Status: status }),
      Dependencies: issue.blockedBy.nodes.map(dep => dep.url).join(" · "),
      Blocker: [progress.Blocker, ...blockers].filter(value => value && value !== "None").join(" · "),
      Branch: visible.map(pr => pr.headRefName).join(" · ")
        || (progress.Branch === "None" ? "" : progress.Branch) || "",
      ...(progress.Worktree ? { Worktree: progress.Worktree === "None" ? "" : progress.Worktree } : {}),
      "Pull Request": visible.map(pr => pr.url).join(" · "),
      "CI/CD": visible.map(pr => pr.evidence.details).join(" | "),
      "Last Activity": [issue.updatedAt, ...issue.comments.nodes.map(comment => comment.updatedAt),
        ...linked.map(pr => pr.evidence.activity)].sort().at(-1),
      ...(!pending && { "Next Action": ["Backlog", "Ready", "In Progress", "Blocked"].includes(status)
        ? progress["Next action"] || nextActions[status]
        : status === "In Review" && current.some(pr => pr.evidence.ci.startsWith("Failed"))
          ? "Fix failed CI and verify the new head" : nextActions[status] }),
    } };
  });
  for (const pr of relevant.values()) {
    const tasksForPr = tasks.filter(task => task.linked.includes(pr));
    const task = tasksForPr[0];
    const progress = { "Dependency gate": task?.progress["Dependency gate"] };
    const status = pr.state !== "OPEN" ? "Done" : taskStatus(
      { state: "OPEN" }, [], progress, task ? dependencies(task.issue) : [], [pr],
    );
    rows.push({ id: pr.id, title: pr.title, url: pr.url, fields: {
      Agent: task?.owners.length === 1 ? task.owners[0] : "",
      Priority: task?.issue.title.match(/^\[(P[012])\]/)?.[1] ?? "",
      Status: status,
      Branch: pr.headRefName,
      "Pull Request": pr.url,
      "CI/CD": pr.evidence.details,
      "Last Activity": pr.evidence.activity,
      "Next Action": task ? (
        status === "Blocked" && task.progress["Next action"] ? task.progress["Next action"]
          : status === "In Review" && pr.evidence.ci.startsWith("Failed")
          ? "Fix failed CI and verify the new head" : nextActions[status]
      ) : "Link an engineering issue and confirm ownership",
    } });
  }
  return rows;
}

const textFields = ["Dependencies", "Blocker", "Branch", "Worktree", "Pull Request",
  "CI/CD", "Last Activity", "Next Action"];
const trackedFields = ["Status", "Agent", "Priority", ...textFields];
const fieldFragment = `id name dataType`;
const fieldQuery = `... on ProjectV2Field { ${fieldFragment} }
  ... on ProjectV2SingleSelectField { ${fieldFragment} options { id name color description } }`;
const getFields = id => collect(`query($id:ID!,$cursor:String) {
  node(id:$id) { ... on ProjectV2 { fields(first:50,after:$cursor) {
    ${pageInfo} nodes { ${fieldQuery} }
  } } }
}`, { id }, data => data.node.fields);

function projectItems(project) {
  return collect(`query($id:ID!,$cursor:String) {
    node(id:$id) { ... on ProjectV2 { items(first:50,after:$cursor) {
      ${pageInfo}
      nodes { id isArchived content { ... on Issue { id } ... on PullRequest { id } }
        fieldValues(first:100) { nodes {
          ... on ProjectV2ItemFieldTextValue { text field { ${fieldQuery} } }
          ... on ProjectV2ItemFieldSingleSelectValue { optionId field { ${fieldQuery} } }
        } }
      }
    } } }
  }`, { id: project.id }, data => data.node.items);
}

export function planSync(fields, existing, rows) {
  const schema = new Map(fields.map(field => [field.name, field]));
  for (const name of trackedFields) {
    const expected = textFields.includes(name) ? "TEXT" : "SINGLE_SELECT";
    if (schema.get(name)?.dataType !== expected) throw new Error(`Project field "${name}" must exist as ${expected}.`);
  }
  const items = new Map(existing.filter(item => item.content?.id).map(item => [item.content.id, item]));
  // Validate all field values before touching any item.
  const planned = rows.filter(row => !items.get(row.id)?.isArchived).map(row => ({
    ...row,
    values: Object.entries(row.fields).map(([name, value]) => {
      const field = schema.get(name);
      if (field.dataType === "TEXT") return [field.id, "text", value.slice(0, 1000)];
      const option = field.options?.find(option => option.name === value);
      if (value && !option) throw new Error(`Missing option "${value}" on "${name}".`);
      return [field.id, "singleSelectOptionId", option?.id ?? ""];
    }),
  }));

  return [...new Map(planned.map(row => [row.id, row])).values()].flatMap(row => {
    const old = items.get(row.id);
    const current = new Map(old?.fieldValues.nodes.filter(value => value.field)
      .map(value => [value.field.id, value.text ?? value.optionId]));
    const writes = row.values.filter(([fieldId, , desired]) => (current.get(fieldId) ?? "") !== desired);
    return !old || writes.length ? [{ contentId: row.id, itemId: old?.id, writes }] : [];
  });
}

function apply(projectId, plan) {
  for (const row of plan) {
    // GitHub returns the existing item ID if another sync added the same content first.
    const itemId = row.itemId ?? mutate("addProjectV2ItemById",
      { projectId, contentId: row.contentId }, "item { id }").item.id;
    for (const [fieldId, type, desired] of row.writes) {
      const input = { projectId, itemId, fieldId };
      if (desired) {
        mutate("updateProjectV2ItemFieldValue", { ...input, value: { [type]: desired } }, "projectV2Item { id }");
      } else {
        mutate("clearProjectV2ItemFieldValue", input, "projectV2Item { id }");
      }
    }
  }
}

function main() {
  const { values: args } = parseArgs({ options: {
    project: { type: "string" }, "dry-run": { type: "boolean" },
  } });
  const number = Number(args.project ?? process.env.KOSMOS_PROJECT_NUMBER ?? "1");
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("Choose a valid GitHub project number.");
  const { user } = graphql(`query($number:Int!) {
    user(login:"ibestdk") { projectV2(number:$number) { id url closed } }
  }`, { number });
  const project = user.projectV2;
  if (!project || project.closed) throw new Error(`Open GitHub project #${number} was not found for ibestdk.`);
  const rows = snapshot();
  const fields = getFields(project.id);
  const plan = planSync(fields, projectItems(project), rows);
  if (!args["dry-run"]) apply(project.id, plan);
  const urls = new Map(rows.map(row => [row.id, row.url]));
  const names = new Map(fields.map(field => [field.id, field.name]));
  console.log(JSON.stringify({
    project: project.url, dryRun: !!args["dry-run"], checked: rows.length,
    itemsToAdd: plan.filter(row => !row.itemId).length,
    fieldChanges: plan.reduce((sum, row) => sum + row.writes.length, 0),
    ...(args["dry-run"] ? { plan: plan.map(row => ({
      url: urls.get(row.contentId), add: !row.itemId, fields: row.writes.map(([id]) => names.get(id)),
    })) } : {}),
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); }
  catch (error) {
    console.error(`CHECK project sync failed: ${error.message}`);
    process.exitCode = 1;
  }
}
