import {
  agents, priorities, repositoryUrl, statuses, type Activity, type AgentId, type DashboardData,
  type Dependency, type Pipeline, type Pull, type Task,
} from "../model";

const endpoint = "https://api.github.com";
const repo = "ibestdk/Kosmos";
const pageInfo = "pageInfo { hasNextPage endCursor }";
const issueFragment = `number title url state createdAt updatedAt closedAt
  repository { nameWithOwner }
  labels(first:25) { nodes { name } }
  blockedBy(first:30) { totalCount nodes { number title url state } }`;
const boardQuery = `query CommandCenterBoard($cursor:String) {
  user(login:"ibestdk") { projectV2(number:1) {
    items(first:35,after:$cursor) {
      ${pageInfo}
      nodes { isArchived
        content {
          __typename
          ... on Issue { ${issueFragment} }
          ... on PullRequest { number repository { nameWithOwner } }
        }
        fieldValues(first:35) { nodes {
          ... on ProjectV2ItemFieldSingleSelectValue {
            name field { ... on ProjectV2SingleSelectField { name } }
          }
          ... on ProjectV2ItemFieldTextValue { text field { ... on ProjectV2Field { name } } }
          ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2Field { name } } }
        } }
      }
    }
  } }
}`;
const repoQuery = `query CommandCenterRepository($pullCursor:String,$issueCursor:String,$pulls:Boolean!,$issues:Boolean!) {
  repository(owner:"ibestdk",name:"Kosmos") {
    issues(first:35,after:$issueCursor,states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}) @include(if:$issues) {
      ${pageInfo} nodes { ${issueFragment} }
    }
    pullRequests(first:35,after:$pullCursor,states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}) @include(if:$pulls) {
      ${pageInfo}
      nodes { number title isDraft headRefOid updatedAt reviewDecision
        closingIssuesReferences(first:30) { nodes { number repository {nameWithOwner} } }
        commits(last:1) { nodes { commit { oid statusCheckRollup { state } } } }
        latestOpinionatedReviews(first:20) { nodes { submittedAt state } }
      }
    }
  }
}`;

type Page<T> = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: T[] };
type Field = { field?: { name: string }; name?: string; text?: string; date?: string };
type GithubIssue = {
  repository: { nameWithOwner: string }; number: number; title: string; state: string;
  createdAt: string; updatedAt: string; closedAt: string | null;
  labels: { nodes: { name: string }[] };
  blockedBy: { totalCount: number; nodes: (Omit<Dependency, "open"> & { state: string })[] };
};
type Item = {
  isArchived: boolean; fieldValues: { nodes: Field[] };
  content: ({ __typename: "Issue" } & GithubIssue)
    | { __typename: "PullRequest"; repository: { nameWithOwner: string }; number: number }
    | { __typename: "DraftIssue" } | null;
};
type GithubPull = {
  number: number; title: string; isDraft: boolean; headRefOid: string; updatedAt: string;
  reviewDecision: string | null;
  closingIssuesReferences: { nodes: { number: number; repository: { nameWithOwner: string } }[] };
  commits: { nodes: { commit: { oid: string; statusCheckRollup: { state: string } | null } }[] };
  latestOpinionatedReviews: { nodes: { submittedAt: string | null; state: string }[] };
};
type GithubRun = {
  id: number; name: string; head_sha: string; status: string; conclusion: string | null;
  updated_at: string; pull_requests: { number: number }[];
};

export class GithubError extends Error {
  constructor(message: string, readonly retryAt: number | null = null) {
    super(message);
  }
}

export function rateLimitRetry(headers: Headers, status: number, message: string, now: number) {
  const exhausted = headers.get("x-ratelimit-remaining") === "0";
  const limited = exhausted || status === 429 || /rate.?limit|abuse/i.test(message);
  if (!limited) return null;
  const reset = Number(headers.get("x-ratelimit-reset"));
  const after = Number(headers.get("retry-after"));
  if (exhausted && reset > now / 1000) return Math.max(reset * 1000 + 1000, now + after * 1000);
  return now + (after > 0 ? after * 1000 : 60_000);
}

function nameFields(fields: Field[]) {
  return new Map(fields.flatMap(value =>
    value.field ? [[value.field.name, value.name ?? value.text ?? value.date ?? ""] as const] : []));
}

const labelAgents = new Map<string, AgentId>([
  ["agent:codex-plus", "codex-plus"],
  ["agent:codex-business", "opencode-business"],
  ["agent:antigravity", "antigravity"],
]);
const byName = (name: string | undefined) => agents.find(agent => agent.name === name)?.id ?? null;
const asPriority = (value: string | undefined) => priorities.find(priority => priority === value) ?? null;
const asStatus = (value: string | undefined) => statuses.find(status => status === value) ?? null;
const pullLink = (number: number) => ({ number, url: repositoryUrl + "/pull/" + number });
const textField = (fields: Map<string, string>, name: string) => fields.get(name)?.trim() || null;

function mapIssue(issue: GithubIssue, fields: Map<string, string>, boardTracked: boolean): Task {
  const labels = issue.labels.nodes.map(label => label.name);
  const owners = labels.map(label => labelAgents.get(label)).filter((id): id is AgentId => !!id);
  const dependencies = issue.blockedBy.nodes.map(dependency => ({
    number: dependency.number,
    title: dependency.title,
    url: dependency.url,
    open: dependency.state === "OPEN",
  }));
  const links = [...(fields.get("Pull Request") ?? "").matchAll(/https:\/\/github\.com\/ibestdk\/Kosmos\/pull\/(\d+)/gi)];
  return {
    number: issue.number,
    title: issue.title,
    url: repositoryUrl + "/issues/" + issue.number,
    status: asStatus(fields.get("Status")) ?? (issue.state === "CLOSED" ? "Done"
      : labels.includes("status:blocked") || dependencies.some(item => item.open) ? "Blocked" : "Unclassified"),
    agent: byName(fields.get("Agent")) ?? (owners.length === 1 ? owners[0] : null),
    priority: asPriority(fields.get("Priority")) ?? asPriority(/^\[(P[012])\]/.exec(issue.title)?.[1]),
    dependencies,
    moreDependencies: Math.max(0, issue.blockedBy.totalCount - dependencies.length),
    blocker: textField(fields, "Blocker"),
    branch: textField(fields, "Branch"),
    worktree: textField(fields, "Worktree"),
    pullRequests: [...new Set(links.map(match => Number(match[1])))].map(pullLink),
    nextAction: textField(fields, "Next Action"),
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    closedAt: issue.closedAt,
    startDate: textField(fields, "Start Date"),
    targetDate: textField(fields, "Target Date"),
    boardTracked,
  };
}

function mapPull(pr: GithubPull, fields: Map<string, string>, tasks: Task[]): Pull {
  const refs = pr.closingIssuesReferences.nodes.filter(ref => ref.repository.nameWithOwner === repo).map(ref => ref.number);
  const linked = tasks.filter(task => refs.includes(task.number) || task.pullRequests.some(link => link.number === pr.number));
  linked.forEach(task => {
    if (!task.pullRequests.some(link => link.number === pr.number)) task.pullRequests.push(pullLink(pr.number));
  });
  const owners = new Set(linked.map(task => task.agent).filter(Boolean));
  const commit = pr.commits.nodes.at(-1)?.commit;
  const check = commit?.oid === pr.headRefOid ? commit.statusCheckRollup?.state : null;
  const checks = check === "SUCCESS" ? "Passed" : check === "FAILURE" || check === "ERROR" ? "Failed"
    : check === "PENDING" || check === "EXPECTED" ? "Pending" : "No checks";
  return {
    ...pullLink(pr.number),
    title: pr.title,
    agent: byName(fields.get("Agent")) ?? (owners.size === 1 ? linked.find(task => task.agent)?.agent ?? null : null),
    issues: [...new Set([...refs, ...linked.map(task => task.number)])],
    draft: pr.isDraft,
    status: asStatus(fields.get("Status")),
    review: pr.isDraft ? "Draft" : pr.reviewDecision === "APPROVED" ? "Approved"
      : pr.reviewDecision === "REVIEW_REQUIRED" ? "Approval required"
      : pr.reviewDecision === "CHANGES_REQUESTED" ? "Changes requested" : "No decision",
    head: pr.headRefOid,
    checks,
    updatedAt: pr.updatedAt,
    reviews: pr.latestOpinionatedReviews.nodes.flatMap(review =>
      review.submittedAt ? [{ at: review.submittedAt, state: review.state }] : []),
  };
}

function buildActivity(tasks: Task[], pulls: Pull[], pipelines: Pipeline[]): Activity[] {
  const activity: Activity[] = [];
  for (const task of tasks) {
    const base = { kind: "issue" as const, title: task.title, url: task.url, agent: task.agent };
    activity.push({ ...base, id: "issue-open-" + task.number, event: "Issue opened", at: task.createdAt });
    if (task.closedAt) activity.push({ ...base, id: "issue-closed-" + task.number, event: "Issue closed", at: task.closedAt });
    if (task.updatedAt !== task.createdAt && task.updatedAt !== task.closedAt) {
      activity.push({ ...base, id: "issue-update-" + task.number, event: "Issue updated", at: task.updatedAt });
    }
  }
  for (const pr of pulls) {
    const base = { kind: "pr" as const, title: pr.title, url: pr.url, agent: pr.agent };
    activity.push({ ...base, id: "pr-update-" + pr.number, event: "Pull request updated", at: pr.updatedAt });
    pr.reviews.forEach((review, index) => activity.push({
      ...base, id: `pr-review-${pr.number}-${index}`,
      event: review.state === "APPROVED" ? "PR approved"
        : review.state === "CHANGES_REQUESTED" ? "PR changes requested" : "PR review updated",
      at: review.at,
    }));
  }
  for (const run of pipelines) activity.push({
    id: "pipeline-" + run.id, kind: "pipeline", event: "Workflow " + (run.conclusion ?? run.status).replaceAll("_", " "),
    title: run.name + " #" + run.id, url: run.url, at: run.updatedAt, agent: null,
  });
  return activity.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 25);
}

export class GithubReader {
  private runCache: { etag: string | null; runs: GithubRun[] } | null = null;
  private retryAt = 0;

  constructor(private readonly token: string, private readonly request = globalThis.fetch) {}

  private async reply(path: string, init: RequestInit, excludedError?: number) {
    if (this.retryAt > Date.now()) throw new GithubError("GitHub rate limit reached.", this.retryAt);
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + this.token);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("X-GitHub-Api-Version", "2026-03-10");
    const response = await this.request(endpoint + path, {
      ...init, headers, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000),
    });
    if (response.status === excludedError) return { response, body: null };
    const body = await response.json().catch(() => null);
    const message = [body?.message, ...(body?.errors ?? []).map((error: { message: string }) => error.message)].join(" ");
    const limited = rateLimitRetry(response.headers, response.status, message, Date.now());
    if (limited) {
      this.retryAt = limited;
      throw new GithubError("GitHub rate limit reached.", limited);
    }
    if (!response.ok || !body || body.errors?.length) {
      const denied = [401, 403, 404].includes(response.status) || /forbidden|permission|scope|resource not accessible/i.test(message);
      throw new GithubError(denied
        ? "GitHub rejected access. Check the token and Project read permission."
        : "GitHub could not return the engineering data (" + response.status + ").");
    }
    const remaining = response.headers.get("x-ratelimit-remaining");
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    if (remaining && Number(remaining) <= 10 && reset * 1000 > Date.now()) this.retryAt = reset * 1000 + 1000;
    return { response, body };
  }

  private async graph<T>(query: string, variables: object): Promise<T> {
    const { body } = await this.reply("/graphql", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }),
    });
    return body.data;
  }

  async read(): Promise<DashboardData> {
    const tasks = new Map<number, Task>();
    const projectPulls = new Map<number, Map<string, string>>();
    const archived = new Set<number>();
    let cursor: string | null = null;
    do {
      const result: { user: { projectV2: { items: Page<Item> } | null } | null } =
        await this.graph(boardQuery, { cursor });
      const page = result.user?.projectV2?.items;
      if (!page) throw new GithubError("The private Kosmos Project is unavailable. Check Project read access.");
      for (const item of page.nodes) {
        const content = item.content;
        if (!content || content.__typename === "DraftIssue" || content.repository.nameWithOwner !== repo) continue;
        if (item.isArchived) {
          if (content.__typename === "Issue") archived.add(content.number);
          continue;
        }
        const fields = nameFields(item.fieldValues.nodes);
        if (content.__typename === "Issue") tasks.set(content.number, mapIssue(content, fields, true));
        else projectPulls.set(content.number, fields);
      }
      cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
    } while (cursor);

    const repoPulls: GithubPull[] = [];
    let pullCursor: string | null = null;
    let issueCursor: string | null = null;
    let readPulls = true;
    let readIssues = true;
    do {
      const result: { repository: { issues?: Page<GithubIssue>; pullRequests?: Page<GithubPull> } | null } =
        await this.graph(repoQuery, { pullCursor, issueCursor, pulls: readPulls, issues: readIssues });
      if (!result.repository) throw new GithubError("The Kosmos repository is unavailable.");
      const { issues, pullRequests } = result.repository;
      for (const issue of issues?.nodes ?? []) {
        if (tasks.has(issue.number) || archived.has(issue.number)) continue;
        const engineering = /^\[P[012]\]/.test(issue.title)
          || issue.labels.nodes.some(label => /^(agent|area):/.test(label.name));
        if (engineering) tasks.set(issue.number, mapIssue(issue, new Map(), false));
      }
      repoPulls.push(...pullRequests?.nodes ?? []);
      readIssues = !!issues?.pageInfo.hasNextPage;
      readPulls = !!pullRequests?.pageInfo.hasNextPage;
      issueCursor = issues?.pageInfo.endCursor ?? null;
      pullCursor = pullRequests?.pageInfo.endCursor ?? null;
    } while (readIssues || readPulls);
    const dashboardTasks = [...tasks.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const pulls = repoPulls.map(pr => mapPull(pr, projectPulls.get(pr.number) ?? new Map(), dashboardTasks));

    const headers = new Headers();
    if (this.runCache?.etag) headers.set("If-None-Match", this.runCache.etag);
    const { response, body } = await this.reply("/repos/" + repo + "/actions/runs?per_page=40", { headers }, 304);
    if (response.status !== 304) {
      this.runCache = { etag: response.headers.get("etag"), runs: body.workflow_runs as GithubRun[] };
    }
    const pipelines = (this.runCache?.runs ?? []).map(run => ({
      id: run.id, name: run.name, url: repositoryUrl + "/actions/runs/" + run.id,
      head: run.head_sha, pullNumbers: run.pull_requests.map(pr => pr.number),
      status: run.status, conclusion: run.conclusion, updatedAt: run.updated_at,
    })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    return { tasks: dashboardTasks, pulls, pipelines, activity: buildActivity(dashboardTasks, pulls, pipelines) };
  }
}
