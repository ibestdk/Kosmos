"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity as ActivityIcon,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  Kanban,
  Moon,
  Radio,
  RefreshCw,
  Search,
  Sun,
  Workflow,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  agents,
  filterTasks,
  heartbeatState,
  isActiveTask,
  priorities,
  progressByDay,
  projectUrl,
  repositoryUrl,
  statuses,
  type AgentId,
  type Filter,
  type Snapshot,
  type Task,
  type TaskStatus,
} from "@/lib/model";

type TabId = "board" | "pulls" | "pipelines" | "activity";

const BOARD_COLUMNS: TaskStatus[] = [
  "Blocked",
  "In Progress",
  "In Review",
  "Changes Requested",
  "Ready to Merge",
  "Ready",
  "Backlog",
  "Done",
];

function agentName(id: AgentId | null): string {
  return agents.find(a => a.id === id)?.name ?? "Unassigned";
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case "Done":
    case "Passed":
    case "Approved":
    case "Verified":
    case "online":
    case "success":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-400";
    case "Blocked":
    case "Failed":
    case "Changes Requested":
    case "Changes requested":
    case "error":
    case "failure":
      return "border-rose-500/40 bg-rose-500/10 text-rose-400";
    case "In Review":
    case "Ready to Merge":
    case "Pending":
    case "backoff":
    case "Stale":
      return "border-amber-500/40 bg-amber-500/10 text-amber-300";
    case "In Progress":
    case "Ready":
    case "connecting":
      return "border-sky-500/40 bg-sky-500/10 text-sky-300";
    default:
      return "border-border bg-muted/60 text-muted-foreground";
  }
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function CommandCenterApp({
  initialSnapshot,
  webhookEnabled,
}: {
  initialSnapshot: Snapshot;
  webhookEnabled: boolean;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>(initialSnapshot);
  const [sseConnected, setSseConnected] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [light, setLight] = useState(false);
  const [tab, setTab] = useState<TabId>("board");
  const [now, setNow] = useState(() => Date.now());
  const [filter, setFilter] = useState<Filter>({
    agent: "",
    status: "",
    priority: "",
    search: "",
  });

  useEffect(() => {
    document.documentElement.classList.toggle("light", light);
  }, [light]);

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(tick);
  }, []);

  useEffect(() => {
    const source = new EventSource("/api/stream");
    source.onopen = () => setSseConnected(true);
    source.onerror = () => setSseConnected(false);
    source.addEventListener("snapshot", event => {
      try {
        const next = JSON.parse((event as MessageEvent<string>).data) as Snapshot;
        setSnapshot(next);
        setSseConnected(true);
      } catch {
        // Ignore malformed SSE payload
      }
    });
    return () => {
      source.close();
    };
  }, []);

  async function manualRefresh() {
    setRefreshing(true);
    try {
      const res = await fetch("/api/refresh", { method: "POST" });
      if (res.ok) {
        const next = (await res.json()) as Snapshot;
        setSnapshot(next);
      }
    } finally {
      setRefreshing(false);
    }
  }

  const tasks = useMemo(() => snapshot.data?.tasks ?? [], [snapshot.data]);
  const pulls = useMemo(() => snapshot.data?.pulls ?? [], [snapshot.data]);
  const pipelines = useMemo(() => snapshot.data?.pipelines ?? [], [snapshot.data]);
  const activity = useMemo(() => snapshot.data?.activity ?? [], [snapshot.data]);

  const filteredTasks = useMemo(() => filterTasks(tasks, filter), [tasks, filter]);
  const velocity = useMemo(() => progressByDay(tasks, now), [tasks, now]);
  const maxVelocity = Math.max(1, ...velocity.flatMap(d => [d.opened, d.closed]));

  const kpis = useMemo(() => {
    const active = tasks.filter(isActiveTask).length;
    const blocked = tasks.filter(t => t.status === "Blocked").length;
    const inReview = tasks.filter(t => t.status === "In Review" || t.status === "Ready to Merge").length;
    const done = tasks.filter(t => t.status === "Done").length;
    const passingPrs = pulls.filter(p => p.checks === "Passed").length;
    const failingPrs = pulls.filter(p => p.checks === "Failed").length;
    return { active, blocked, inReview, done, passingPrs, failingPrs };
  }, [tasks, pulls]);

  const statusFilter = filter.status;
  const boardColumns = useMemo(() => {
    const grouped = new Map<TaskStatus, Task[]>();
    for (const col of BOARD_COLUMNS) grouped.set(col, []);
    for (const task of filteredTasks) {
      const col = grouped.has(task.status) ? task.status : "Backlog";
      grouped.get(col)!.push(task);
    }
    return BOARD_COLUMNS.map(col => ({ status: col, items: grouped.get(col) ?? [] }))
      .filter(c => !statusFilter || c.status === statusFilter);
  }, [filteredTasks, statusFilter]);

  return (
    <div className="mx-auto flex min-h-screen max-w-[1440px] flex-col gap-5 px-4 py-5 md:px-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight">KOSMOS Engineering Command Center</h1>
            <Badge className={statusBadgeClass(snapshot.sync.state)}>
              <Radio className="h-3 w-3" aria-hidden="true" />
              {snapshot.sync.state === "online" && sseConnected
                ? "Live SSE"
                : snapshot.sync.state}
            </Badge>
            {webhookEnabled && (
              <Badge className="border-sky-500/40 bg-sky-500/10 text-sky-300">Webhook Active</Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Read-only real-time mirror of{" "}
            <a href={repositoryUrl} target="_blank" rel="noreferrer" className="underline hover:text-foreground">
              ibestdk/Kosmos
            </a>{" "}
            &amp;{" "}
            <a href={projectUrl} target="_blank" rel="noreferrer" className="underline hover:text-foreground">
              Project #1
            </a>
            {snapshot.sync.lastSuccessAt && <> · Last synced {formatTime(snapshot.sync.lastSuccessAt)}</>}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" onClick={() => void manualRefresh()} disabled={refreshing}>
            <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
            {refreshing ? "Syncing…" : "Refresh"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            aria-label={light ? "Switch to dark mode" : "Switch to light mode"}
            onClick={() => setLight(v => !v)}
          >
            {light ? <Moon className="h-4 w-4" aria-hidden="true" /> : <Sun className="h-4 w-4" aria-hidden="true" />}
          </Button>
        </div>
      </header>

      {snapshot.sync.message && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <strong className="font-medium">Sync notice: </strong>
            <span>{snapshot.sync.message}</span>
            {snapshot.sync.nextPollAt && (
              <span className="ml-2 text-xs opacity-80">Next retry: {formatTime(snapshot.sync.nextPollAt)}</span>
            )}
          </div>
        </div>
      )}

      {/* Executive KPI + 7-day Velocity */}
      <section className="grid gap-3 md:grid-cols-2 lg:grid-cols-5" aria-label="Engineering KPIs">
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Active Tasks</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">{kpis.active}</div>
          <div className="mt-1 text-xs text-muted-foreground">{kpis.done} completed total</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Blocked</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-rose-400">{kpis.blocked}</div>
          <div className="mt-1 text-xs text-muted-foreground">Requires escalation / gate</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">In Review / Ready to Merge</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-300">{kpis.inReview}</div>
          <div className="mt-1 text-xs text-muted-foreground">{pulls.length} open pull requests</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">PR CI Posture</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-bold tabular-nums text-emerald-400">{kpis.passingPrs}</span>
            <span className="text-xs text-muted-foreground">pass</span>
            <span className="text-lg font-semibold tabular-nums text-rose-400">{kpis.failingPrs}</span>
            <span className="text-xs text-muted-foreground">fail</span>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">{pipelines.length} recent workflow runs</div>
        </Card>
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>7-Day Velocity</span>
            <span>Open / Closed</span>
          </div>
          <div className="mt-2 flex h-12 items-end gap-1.5" aria-label="7-day issue velocity">
            {velocity.map(day => (
              <div key={day.date} className="flex flex-1 flex-col items-center gap-0.5" title={`${day.date}: ${day.opened} opened, ${day.closed} closed`}>
                <div className="flex w-full items-end justify-center gap-0.5" style={{ height: 34 }}>
                  <div
                    className="w-1.5 rounded-t bg-sky-400/80"
                    style={{ height: `${Math.max(10, Math.round((day.opened / maxVelocity) * 100))}%` }}
                  />
                  <div
                    className="w-1.5 rounded-t bg-emerald-400/90"
                    style={{ height: `${Math.max(10, Math.round((day.closed / maxVelocity) * 100))}%` }}
                  />
                </div>
                <span className="text-[10px] text-muted-foreground">{day.date.slice(8)}</span>
              </div>
            ))}
          </div>
        </Card>
      </section>

      {/* Agent Lanes & Heartbeats */}
      <section className="grid gap-3 md:grid-cols-3" aria-label="Agent engineering lanes">
        {agents.map(agent => {
          const laneTasks = tasks.filter(t => t.agent === agent.id);
          const activeCount = laneTasks.filter(isActiveTask).length;
          const blockedCount = laneTasks.filter(t => t.status === "Blocked").length;
          const openPrCount = pulls.filter(p => p.agent === agent.id).length;
          const hbTime = snapshot.heartbeats[agent.id];
          const hbStatus = heartbeatState(hbTime, now);
          const selected = filter.agent === agent.id;

          return (
            <Card
              key={agent.id}
              className={`cursor-pointer p-4 transition-colors ${selected ? "border-sky-400 ring-1 ring-sky-400/40" : "hover:border-sky-500/50"}`}
              onClick={() => setFilter(f => ({ ...f, agent: f.agent === agent.id ? "" : agent.id }))}
            >
              <CardHeader>
                <div>
                  <h2 className="text-sm font-semibold">{agent.name}</h2>
                  <p className="text-xs text-muted-foreground">{agent.lane}</p>
                </div>
                <Badge className={statusBadgeClass(hbStatus)}>Heartbeat: {hbStatus}</Badge>
              </CardHeader>
              <CardContent className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                <span><strong className="tabular-nums">{activeCount}</strong> active</span>
                <span className={blockedCount > 0 ? "text-rose-400" : "text-muted-foreground"}>
                  <strong className="tabular-nums">{blockedCount}</strong> blocked
                </span>
                <span><strong className="tabular-nums">{openPrCount}</strong> open PRs</span>
                {hbTime && <span className="ml-auto text-muted-foreground">{formatTime(hbTime)}</span>}
              </CardContent>
            </Card>
          );
        })}
      </section>

      {/* Navigation Tabs + Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Command Center sections">
          {(
            [
              { id: "board", label: `Board (${filteredTasks.length})`, icon: Kanban },
              { id: "pulls", label: `Pull Requests (${pulls.length})`, icon: GitPullRequest },
              { id: "pipelines", label: `CI Pipelines (${pipelines.length})`, icon: Workflow },
              { id: "activity", label: `Activity (${activity.length})`, icon: ActivityIcon },
            ] as const
          ).map(item => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <Button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                variant={active ? "outline" : "ghost"}
                className={active ? "border-sky-400/60 bg-sky-500/10 text-sky-300" : ""}
                onClick={() => setTab(item.id)}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {item.label}
              </Button>
            );
          })}
        </div>

        {tab === "board" && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <Input
                aria-label="Search tasks"
                className="w-52 pl-8"
                placeholder="Search #id, title, branch…"
                value={filter.search}
                onChange={e => setFilter(f => ({ ...f, search: e.target.value }))}
              />
            </div>
            <select
              aria-label="Filter by status"
              className="h-9 rounded-md border border-border bg-background px-2.5 text-sm"
              value={filter.status}
              onChange={e => setFilter(f => ({ ...f, status: e.target.value }))}
            >
              <option value="">All statuses</option>
              {statuses.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <select
              aria-label="Filter by priority"
              className="h-9 rounded-md border border-border bg-background px-2.5 text-sm"
              value={filter.priority}
              onChange={e => setFilter(f => ({ ...f, priority: e.target.value }))}
            >
              <option value="">All priorities</option>
              {priorities.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
            {(filter.agent || filter.status || filter.priority || filter.search) && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setFilter({ agent: "", status: "", priority: "", search: "" })}
              >
                Clear
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Main Content */}
      <main className="flex-1">
        {tab === "board" && (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4" aria-label="Engineering task board">
            {boardColumns.map(col => (
              <Card key={col.status} className="flex flex-col gap-3 p-3.5">
                <div className="flex items-center justify-between border-b border-border pb-2">
                  <Badge className={statusBadgeClass(col.status)}>{col.status}</Badge>
                  <span className="text-xs font-medium tabular-nums text-muted-foreground">{col.items.length}</span>
                </div>
                <div className="flex max-h-[540px] flex-col gap-2.5 overflow-y-auto pr-0.5">
                  {col.items.length === 0 ? (
                    <p className="py-4 text-center text-xs text-muted-foreground">No tasks</p>
                  ) : (
                    col.items.slice(0, 30).map(task => (
                      <article key={task.number} className="rounded-lg border border-border bg-background/70 p-3 text-xs space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <a
                            href={task.url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium leading-snug hover:text-sky-300 hover:underline"
                          >
                            #{task.number} {task.title}
                          </a>
                          {task.priority && <Badge className="shrink-0 text-[10px]">{task.priority}</Badge>}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span>{agentName(task.agent)}</span>
                          {task.branch && (
                            <span className="inline-flex items-center gap-0.5 font-mono">
                              <GitBranch className="h-3 w-3" aria-hidden="true" />
                              {task.branch}
                            </span>
                          )}
                        </div>
                        {task.pullRequests.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {task.pullRequests.map(pr => (
                              <a
                                key={pr.number}
                                href={pr.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] text-sky-300 hover:underline"
                              >
                                PR #{pr.number}
                                <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                              </a>
                            ))}
                          </div>
                        )}
                        {task.blocker && (
                          <p className="rounded bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300">
                            Blocker: {task.blocker}
                          </p>
                        )}
                        {task.nextAction && (
                          <p className="text-[11px] text-muted-foreground">Next: {task.nextAction}</p>
                        )}
                      </article>
                    ))
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}

        {tab === "pulls" && (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3">Pull Request</th>
                    <th className="px-4 py-3">Agent</th>
                    <th className="px-4 py-3">Review</th>
                    <th className="px-4 py-3">CI Checks</th>
                    <th className="px-4 py-3">Linked Issues</th>
                    <th className="px-4 py-3">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {pulls.length === 0 ? (
                    <tr><td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">No open pull requests.</td></tr>
                  ) : (
                    pulls.map(pr => (
                      <tr key={pr.number} className="hover:bg-muted/20">
                        <td className="px-4 py-3">
                          <a href={pr.url} target="_blank" rel="noreferrer" className="font-medium hover:text-sky-300 hover:underline">
                            #{pr.number} {pr.title}
                          </a>
                          <div className="font-mono text-xs text-muted-foreground">{pr.head.slice(0, 7)}</div>
                        </td>
                        <td className="px-4 py-3 text-xs">{agentName(pr.agent)}</td>
                        <td className="px-4 py-3"><Badge className={statusBadgeClass(pr.review)}>{pr.review}</Badge></td>
                        <td className="px-4 py-3"><Badge className={statusBadgeClass(pr.checks)}>{pr.checks}</Badge></td>
                        <td className="px-4 py-3 text-xs">{pr.issues.length ? pr.issues.map(n => `#${n}`).join(", ") : "—"}</td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">{formatTime(pr.updatedAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        {tab === "pipelines" && (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3">Workflow</th>
                    <th className="px-4 py-3">Status / Conclusion</th>
                    <th className="px-4 py-3">PRs</th>
                    <th className="px-4 py-3">Commit</th>
                    <th className="px-4 py-3">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {pipelines.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">No workflow runs available.</td></tr>
                  ) : (
                    pipelines.map(run => (
                      <tr key={run.id} className="hover:bg-muted/20">
                        <td className="px-4 py-3">
                          <a href={run.url} target="_blank" rel="noreferrer" className="font-medium hover:text-sky-300 hover:underline">
                            {run.name} #{run.id}
                          </a>
                        </td>
                        <td className="px-4 py-3">
                          <Badge className={statusBadgeClass(run.conclusion ?? run.status)}>
                            {run.conclusion === "success"
                              ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              : <Clock className="h-3 w-3" aria-hidden="true" />}
                            {run.conclusion ?? run.status}
                          </Badge>
                        </td>
                        <td className="px-4 py-3 text-xs">{run.pullNumbers.length ? run.pullNumbers.map(n => `#${n}`).join(", ") : "main"}</td>
                        <td className="px-4 py-3 font-mono text-xs text-muted-foreground">{run.head.slice(0, 7)}</td>
                        <td className="px-4 py-3 text-xs text-muted-foreground">{formatTime(run.updatedAt)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        {tab === "activity" && (
          <Card className="divide-y divide-border">
            {activity.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-muted-foreground">No recent engineering activity recorded.</div>
            ) : (
              activity.map(item => (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge>{item.kind.toUpperCase()}</Badge>
                    <span className="font-medium">{item.event}</span>
                    <a href={item.url} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-sky-300 hover:underline">
                      {item.title}
                    </a>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    {item.agent && <span>{agentName(item.agent)}</span>}
                    <span>{formatTime(item.at)}</span>
                  </div>
                </div>
              ))
            )}
          </Card>
        )}
      </main>
    </div>
  );
}
