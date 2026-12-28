export const repositoryUrl = "https://github.com/ibestdk/Kosmos";
export const projectUrl = "https://github.com/users/ibestdk/projects/1";
export const agents = [
  { id: "codex-plus", name: "Codex Plus", lane: "Architecture & integration" },
  { id: "opencode-business", name: "OpenCode Business", lane: "Backend & integrations" },
  { id: "antigravity", name: "Antigravity", lane: "Frontend & operator UX" },
] as const;
export const statuses = [
  "Backlog", "Ready", "In Progress", "Blocked", "In Review", "Changes Requested",
  "Ready to Merge", "Done", "Unclassified",
] as const;
export const priorities = ["P0", "P1", "P2"] as const;
export type AgentId = typeof agents[number]["id"];
export type TaskStatus = typeof statuses[number];
export type Priority = typeof priorities[number];
export type Filter = { agent: string; status: string; priority: string; search: string };
export type Dependency = { number: number; url: string; title: string; open: boolean };
export type Task = {
  number: number; title: string; url: string; status: TaskStatus; agent: AgentId | null;
  priority: Priority | null; dependencies: Dependency[]; moreDependencies: number;
  blocker: string | null; branch: string | null; worktree: string | null;
  pullRequests: { number: number; url: string }[]; nextAction: string | null;
  createdAt: string; updatedAt: string; closedAt: string | null;
  startDate: string | null; targetDate: string | null;
  boardTracked: boolean;
};
export type Pull = {
  number: number; title: string; url: string; agent: AgentId | null;
  issues: number[]; draft: boolean; status: TaskStatus | null; head: string;
  review: "Approval required" | "Changes requested" | "Approved" | "No decision" | "Draft";
  checks: "Passed" | "Failed" | "Pending" | "No checks";
  updatedAt: string; reviews: { at: string; state: string }[];
};
export type Pipeline = {
  id: number; name: string; url: string; head: string; pullNumbers: number[];
  status: string; conclusion: string | null; updatedAt: string;
};
export type Activity = {
  id: string; kind: "issue" | "pr" | "pipeline";
  event: string; title: string; url: string; at: string; agent: AgentId | null;
};
export type DashboardData = {
  tasks: Task[]; pulls: Pull[]; pipelines: Pipeline[]; activity: Activity[];
};
export type Snapshot = {
  data: DashboardData | null;
  sync: {
    state: "connecting" | "online" | "backoff" | "error" | "unconfigured";
    lastSuccessAt: string | null; nextPollAt: string | null; message: string | null;
  };
  heartbeats: Partial<Record<AgentId, string>>;
};

export const emptySnapshot: Snapshot = {
  data: null,
  sync: { state: "connecting", lastSuccessAt: null, nextPollAt: null, message: null },
  heartbeats: {},
};

export function heartbeatState(lastSeen: string | undefined, now: number) {
  if (!lastSeen) return "Unknown";
  return now - Date.parse(lastSeen) >= 90_000 ? "Stale" : "Verified";
}

export function filterTasks(tasks: Task[], filter: Filter) {
  const search = filter.search.trim().toLowerCase();
  return tasks.filter(task =>
    (!filter.agent || (task.agent ?? "unassigned") === filter.agent)
    && (!filter.priority || (task.priority ?? "unspecified") === filter.priority)
    && (!filter.status || task.status === filter.status)
    && (!search || [`#${task.number}`, task.title, task.branch, task.worktree,
      task.blocker, task.nextAction].some(field => field?.toLowerCase().includes(search))),
  );
}

export function isActiveTask(task: Task) {
  return ["In Progress", "Blocked", "In Review", "Changes Requested", "Ready to Merge"].includes(task.status);
}

export function progressByDay(tasks: Task[], now: number) {
  const midnight = new Date(now);
  midnight.setUTCHours(0, 0, 0, 0);
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(midnight.getTime() - (6 - index) * 86_400_000).toISOString().slice(0, 10);
    return {
      date,
      opened: tasks.filter(task => task.createdAt.startsWith(date)).length,
      closed: tasks.filter(task => task.closedAt?.startsWith(date)).length,
    };
  });
}
