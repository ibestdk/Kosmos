import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import { parseArgs } from "node:util";

const repository = "ibestdk/Kosmos";
const statuses = ["Backlog", "Ready", "In Progress", "Blocked", "In Review",
  "Changes Requested", "Ready to Merge", "Done"];
const agents = {
  "agent:codex-plus": "Codex Plus",
  "agent:codex-business": "OpenCode Business",
  "agent:antigravity": "Antigravity",
};
const priorities = ["P0", "P1", "P2"];
const { values: args } = parseArgs({ options: {
  project: { type: "string" }, setup: { type: "boolean" }, "dry-run": { type: "boolean" },
} });

function gh(...args) {
  return JSON.parse(execFileSync("gh", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));
}

function graphql(query, variables = {}) {
  const raw = execFileSync("gh", ["api", "graphql", "--input", "-"], {
    input: JSON.stringify({ query, variables }), encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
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
        headRefName headRefOid mergeCommit { oid } body
        latestOpinionatedReviews(first:50) { nodes { state commit { oid } } }
        closingIssuesReferences(first:50) { nodes { id } ${pageInfo} }
      }
    }
  }
}`;

function report(issue) {
  const trusted = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
  const reports = [{ body: issue.body, authorAssociation: issue.authorAssociation },
    ...issue.comments.nodes];
  const fields = {};
  for (const entry of reports.filter(entry => trusted.has(entry.authorAssociation))) {
    const blocks = entry.body.matchAll(/<!-- kosmos-status -->\s*([\s\S]*?)\s*<!-- \/kosmos-status -->/g);
    for (const [, block] of blocks) {
      for (const line of block.split(/\r?\n/)) {
        const match = /^(Status|Branch|Worktree|Blocker|Next action):\s*(.+)$/.exec(line);
        if (match) fields[match[1]] = match[2].trim();
      }
    }
  }
  return fields;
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
  const deployment = mergedSha && gh("api", `repos/${repository}/deployments?sha=${mergedSha}&per_page=1`)[0];
  const deployed = deployment && gh("api", `repos/${repository}/deployments/${deployment.id}/statuses?per_page=1`)[0];
  return {
    ci: result(ci),
    details: [`CI ${result(ci)}`, ci?.html_url,
      `Release ${mergedSha ? result(release) : "Not applicable"}`, release?.html_url,
      deployment && `Deployment ${deployment.environment}: ${deployed?.state ?? "pending"}`,
      deployed?.log_url || deployed?.target_url].filter(Boolean).join(" · "),
    activity: [pr.updatedAt, ci?.updated_at, release?.updated_at, deployment?.updated_at,
      deployed?.updated_at].filter(Boolean).sort().at(-1),
  };
}

function taskStatus(issue, labels, progress, blockers, prs) {
  if (issue.state === "CLOSED") return "Done";
  if (blockers.length || labels.includes("status:blocked") || progress.Status === "Blocked") return "Blocked";
  const open = prs.filter(pr => pr.state === "OPEN" && !pr.isDraft);
  if (open.some(pr => pr.reviewDecision === "CHANGES_REQUESTED")) return "Changes Requested";
  if (open.length && open.every(pr => pr.reviewDecision === "APPROVED"
    && pr.latestOpinionatedReviews.nodes.some(review =>
      review.state === "APPROVED" && review.commit?.oid === pr.headRefOid)
    && pr.mergeStateStatus === "CLEAN" && pr.evidence.ci === "Passed")) return "Ready to Merge";
  if (open.length) return "In Review";
  if (prs.some(pr => pr.state === "OPEN") || progress.Status === "In Progress") return "In Progress";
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

function snapshot(existingIds = new Set()) {
  const issues = collect(issueQuery, {}, data => data.repository.issues);
  const prs = collect(prQuery, {}, data => data.repository.pullRequests);
  const worktrees = new Map();
  const records = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { encoding: "utf8" });
  for (const record of records.split("\0\0")) {
    const lines = record.split("\0");
    const path = lines.find(line => line.startsWith("worktree "))?.slice("worktree ".length);
    const branch = lines.find(line => line.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length);
    if (path && branch) worktrees.set(branch, basename(path));
  }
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
  // Include open unlinked PRs and keep tracking them after they close.
  for (const pr of prs.filter(pr => pr.state === "OPEN" || existingIds.has(pr.id))) relevant.set(pr.id, pr);
  for (const pr of relevant.values()) pr.evidence = evidence(pr);

  const rows = tasks.map(({ issue, labels, owners, progress, linked }) => {
    const blockers = issue.blockedBy.nodes.filter(dep => dep.state !== "CLOSED").map(dep => dep.url);
    const status = taskStatus(issue, labels, progress, blockers, linked);
    const current = linked.filter(pr => pr.state === "OPEN");
    const visible = current.length ? current : linked.filter(pr => pr.state === "MERGED");
    return { id: issue.id, title: issue.title, url: issue.url, fields: {
      Agent: owners.length === 1 ? owners[0] : "",
      Priority: issue.title.match(/^\[(P[012])\]/)?.[1] ?? "",
      Status: status,
      Dependencies: issue.blockedBy.nodes.map(dep => dep.url).join(" · "),
      Blocker: [progress.Blocker, ...blockers].filter(value => value && value !== "None").join(" · "),
      Branch: visible.map(pr => pr.headRefName).join(" · ")
        || (progress.Branch === "None" ? "" : progress.Branch) || "",
      Worktree: progress.Worktree === "None" ? "" : progress.Worktree
        || visible.map(pr => worktrees.get(pr.headRefName)).filter(Boolean).join(" · ") || undefined,
      "Pull Request": visible.map(pr => pr.url).join(" · "),
      "CI/CD": visible.map(pr => pr.evidence.details).join(" | "),
      "Last Activity": [issue.updatedAt, ...issue.comments.nodes.map(comment => comment.updatedAt),
        ...linked.map(pr => pr.evidence.activity)].sort().at(-1),
      "Next Action": ["Backlog", "Ready", "In Progress", "Blocked"].includes(status)
        ? progress["Next action"] || nextActions[status]
        : status === "In Review" && current.some(pr => pr.evidence.ci.startsWith("Failed"))
          ? "Fix failed CI and verify the new head" : nextActions[status],
    } };
  });
  for (const pr of relevant.values()) {
    const tasksForPr = tasks.filter(task => task.linked.includes(pr));
    const task = tasksForPr[0];
    const status = pr.state !== "OPEN" ? "Done" : taskStatus({ state: "OPEN" }, [], {}, [], [pr]);
    rows.push({ id: pr.id, title: pr.title, url: pr.url, fields: {
      Agent: task?.owners.length === 1 ? task.owners[0] : "",
      Priority: task?.issue.title.match(/^\[(P[012])\]/)?.[1] ?? "",
      Status: status,
      Branch: pr.headRefName,
      "Pull Request": pr.url,
      "CI/CD": pr.evidence.details,
      "Last Activity": pr.evidence.activity,
      "Next Action": task || pr.state !== "OPEN" ? (
        status === "In Review" && pr.evidence.ci.startsWith("Failed")
          ? "Fix failed CI and verify the new head" : nextActions[status]
      ) : "Link an engineering issue and confirm ownership",
    } });
  }
  return rows;
}

const selectFields = { Agent: Object.values(agents), Priority: priorities };
const textFields = ["Dependencies", "Blocker", "Branch", "Worktree", "Pull Request",
  "CI/CD", "Last Activity", "Next Action"];
const dateFields = ["Start Date", "Target Date"];
const trackedFields = ["Status", ...Object.keys(selectFields), ...textFields];
const fieldFragment = `id name dataType`;
const fieldQuery = `... on ProjectV2Field { ${fieldFragment} }
  ... on ProjectV2SingleSelectField { ${fieldFragment} options { id name color description } }`;
const getFields = id => collect(`query($id:ID!,$cursor:String) {
  node(id:$id) { ... on ProjectV2 { fields(first:50,after:$cursor) {
    ${pageInfo} nodes { ${fieldQuery} }
  } } }
}`, { id }, data => data.node.fields);

function setup(project, existing) {
  const colors = ["GRAY", "BLUE", "YELLOW", "RED", "PURPLE", "ORANGE", "PINK", "GREEN"];
  for (const [name, options] of Object.entries({ Status: statuses, ...selectFields,
    ...Object.fromEntries(textFields.map(name => [name, "TEXT"])),
    ...Object.fromEntries(dateFields.map(name => [name, "DATE"])),
  })) {
    const field = existing.find(field => field.name === name);
    const dataType = Array.isArray(options) ? "SINGLE_SELECT" : options;
    if (field && field.dataType !== dataType) throw new Error(`Field "${name}" must be ${dataType}`);
    const desired = Array.isArray(options) ? options.map((option, index) => {
      const current = field?.options.find(value => value.name.toLowerCase() === option.toLowerCase());
      return current ? { ...current, name: option } : { name: option, color: colors[index], description: "" };
    }) : undefined;
    if (!field) {
      mutate("createProjectV2Field", { projectId: project.id, name, dataType,
        singleSelectOptions: desired }, "projectV2Field { __typename }");
    } else if (desired) {
      // Retain any legacy options and their IDs so unrelated items keep existing values.
      const options = [...desired, ...field.options.filter(option => !desired.some(value => value.id === option.id))];
      if (JSON.stringify(options) !== JSON.stringify(field.options)) {
        mutate("updateProjectV2Field", { fieldId: field.id, singleSelectOptions: options },
          "projectV2Field { __typename }");
      }
    }
  }

  const fields = getFields(project.id);
  const views = collect(`query($id:ID!,$cursor:String) {
    node(id:$id) { ... on ProjectV2 { views(first:50,after:$cursor) {
      ${pageInfo}
      nodes { id name layout filter groupByFields(first:10) { nodes { ${fieldQuery} } } }
    } } }
  }`, { id: project.id }, data => data.node.views);
  const layout = "TABLE_LAYOUT";
  const specs = [
    ["All Engineering Tasks", layout, "is:issue"],
    ["Tasks by Agent", layout, "is:issue"],
    ["Kanban by Status", "BOARD_LAYOUT", "is:issue"],
    ["PRs Awaiting Review", layout, 'is:pr status:"In Review"'],
    ["Blocked Tasks", layout, "is:issue status:Blocked"],
    ["Development Roadmap", "ROADMAP_LAYOUT", "is:issue"],
  ];
  const common = ["Title", ...trackedFields, ...dateFields];
  const configuration = { visibleFieldIds: common.map(name => fields.find(field => field.name === name)?.id).filter(Boolean) };
  for (const [name, layout, filter] of specs) {
    const visible = layout === "ROADMAP_LAYOUT" ? undefined : configuration;
    const existing = views.find(view => view.name.toLowerCase() === name.toLowerCase());
    const view = existing ?? mutate("createProjectV2View",
      { projectId: project.id, name, layout, configuration: visible }, "projectV2View { id }").projectV2View;
    mutate("updateProjectV2View", { viewId: view.id, name, layout, filter, configuration: visible }, "projectV2View { id }");
  }
  const grouped = views.find(view => view.name === "Tasks by Agent")?.groupByFields.nodes.some(field => field.name === "Agent");
  if (!grouped) console.log('Set Group by → Agent in the Tasks by Agent view and save it.');
  return fields;
}

function sync(project, fields) {
  const schema = new Map(fields.map(field => [field.name, field]));
  for (const name of trackedFields) {
    if (!schema.has(name)) throw new Error(`Missing "${name}" on ${project.url}. Run CHECK with --setup first.`);
  }
  const existing = collect(`query($id:ID!,$cursor:String) {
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
  const items = new Map(existing.filter(item => item.content?.id).map(item => [item.content.id, item]));
  const rows = snapshot(new Set(items.keys()));
  // Validate all field values before touching any item.
  const planned = rows.filter(row => !items.get(row.id)?.isArchived).map(row => ({
    ...row,
    values: Object.entries(row.fields).filter(([, value]) => value !== undefined).map(([name, value]) => {
      const field = schema.get(name);
      if (field.dataType === "TEXT") return [field.id, "text", value.slice(0, 1000)];
      const option = field.options?.find(option => option.name === value);
      if (value && !option) throw new Error(`Missing option "${value}" on "${name}". Run setup first.`);
      return [field.id, "singleSelectOptionId", option?.id ?? ""];
    }),
  }));
  let added = 0;
  let changed = 0;
  for (const row of planned) {
    const old = items.get(row.id);
    const itemId = old?.id ?? mutate("addProjectV2ItemById", { projectId: project.id, contentId: row.id }, "item { id }").item.id;
    if (!old) added++;
    const current = new Map(old?.fieldValues.nodes.filter(value => value.field)
      .map(value => [value.field.id, value.text ?? value.optionId]));
    const changes = row.values.filter(([id, , desired]) => (current.get(id) ?? "") !== desired);
    if (!changes.length) continue;
    const declarations = [];
    const operations = [];
    const variables = {};
    for (const [index, [fieldId, type, desired]] of changes.entries()) {
      const input = { projectId: project.id, itemId, fieldId };
      const variable = `change${index}`;
      if (desired) {
        declarations.push(`$${variable}:UpdateProjectV2ItemFieldValueInput!`);
        operations.push(`${variable}:updateProjectV2ItemFieldValue(input:$${variable}) { projectV2Item { id } }`);
        variables[variable] = { ...input, value: { [type]: desired } };
      } else {
        declarations.push(`$${variable}:ClearProjectV2ItemFieldValueInput!`);
        operations.push(`${variable}:clearProjectV2ItemFieldValue(input:$${variable}) { projectV2Item { id } }`);
        variables[variable] = input;
      }
    }
    graphql(`mutation(${declarations.join(",")}) { ${operations.join("\n")} }`, variables);
    changed += changes.length;
  }
  console.log(`${project.url} · ${planned.length} items checked, ${added} added, ${changed} fields changed`);
}

try {
  if (args["dry-run"] && args.setup) throw new Error("Choose --dry-run or --setup.");
  if (args["dry-run"]) {
    console.log(JSON.stringify(snapshot(), null, 2));
  } else {
    const number = Number(args.project ?? process.env.KOSMOS_PROJECT_NUMBER ?? 1);
    if (!Number.isSafeInteger(number) || number < 1) {
      throw new Error("Set KOSMOS_PROJECT_NUMBER or pass --project <existing GitHub project number>.");
    }
    const { user } = graphql(`query($number:Int!) {
      user(login:"ibestdk") { projectV2(number:$number) { id title url closed } }
    }`, { number });
    const project = user.projectV2;
    if (!project || project.closed) throw new Error(`Open GitHub project #${number} was not found for ibestdk.`);
    let fields = getFields(project.id);
    if (args.setup) fields = setup(project, fields);
    sync(project, fields);
  }
} catch (error) {
  console.error(`CHECK failed: ${error.message}`);
  process.exitCode = 1;
}
