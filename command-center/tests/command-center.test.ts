import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { filterTasks, heartbeatState, progressByDay, type DashboardData, type Task } from "../lib/model";
import { authenticateHeartbeat, verifyWebhookSignature } from "../lib/server/auth";
import { GithubError, rateLimitRetry } from "../lib/server/github";
import { CommandCenterStore } from "../lib/server/store";

const sampleTask = (overrides: Partial<Task> = {}): Task => ({
  number: 64,
  title: "[P1] Build the standalone Engineering Command Center web app",
  url: "https://github.com/ibestdk/Kosmos/issues/64",
  status: "In Progress",
  agent: "codex-plus",
  priority: "P1",
  dependencies: [],
  moreDependencies: 0,
  blocker: null,
  branch: "codex/command-center-web",
  worktree: "Kosmos-command-center-web",
  pullRequests: [],
  nextAction: "Ship standalone shell",
  createdAt: "2026-12-27T08:00:00Z",
  updatedAt: "2026-12-28T04:00:00Z",
  closedAt: null,
  startDate: null,
  targetDate: null,
  boardTracked: true,
  ...overrides,
});

test("model helpers filter tasks, classify heartbeats, and compute 7-day velocity", () => {
  const tasks = [
    sampleTask({ number: 64, agent: "codex-plus", status: "In Progress", priority: "P1" }),
    sampleTask({ number: 110, agent: "opencode-business", status: "Blocked", priority: "P1", title: "[P1][SOC] Vulnerability inventory" }),
    sampleTask({ number: 182, agent: "antigravity", status: "Done", priority: "P2", closedAt: "2026-12-28T03:00:00Z" }),
  ];

  assert.equal(filterTasks(tasks, { agent: "codex-plus", status: "", priority: "", search: "" }).length, 1);
  assert.equal(filterTasks(tasks, { agent: "", status: "Blocked", priority: "", search: "vulnerability" }).length, 1);
  assert.equal(heartbeatState(undefined, Date.parse("2026-12-28T04:00:00Z")), "Unknown");
  assert.equal(heartbeatState("2026-12-28T03:59:30Z", Date.parse("2026-12-28T04:00:00Z")), "Verified");
  assert.equal(heartbeatState("2026-12-28T03:50:00Z", Date.parse("2026-12-28T04:00:00Z")), "Stale");

  const velocity = progressByDay(tasks, Date.parse("2026-12-28T10:00:00Z"));
  assert.equal(velocity.length, 7);
  assert.equal(velocity.at(-1)?.closed, 1);
});

test("rateLimitRetry computes backoff from x-ratelimit-reset and retry-after headers", () => {
  const now = 1_700_000_000_000;
  const h1 = new Headers({ "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(now / 1000) + 120) });
  assert.equal(rateLimitRetry(h1, 403, "API rate limit exceeded", now), (Math.floor(now / 1000) + 120) * 1000 + 1000);

  const h2 = new Headers({ "retry-after": "45" });
  assert.equal(rateLimitRetry(h2, 429, "Too many requests", now), now + 45_000);
  assert.equal(rateLimitRetry(new Headers(), 200, "ok", now), null);
});

test("verifyWebhookSignature enforces timing-safe HMAC-SHA256 and disabled state", () => {
  const payload = JSON.stringify({ action: "opened" });
  const secret = "test-webhook-secret";
  const sig = "sha256=" + createHmac("sha256", secret).update(payload, "utf8").digest("hex");

  assert.equal(verifyWebhookSignature(payload, sig, undefined), "disabled");
  assert.equal(verifyWebhookSignature(payload, sig, secret), "valid");
  assert.equal(verifyWebhookSignature(payload, "sha256=deadbeef", secret), "invalid");
  assert.equal(verifyWebhookSignature(payload, null, secret), "invalid");
});

test("authenticateHeartbeat validates per-agent tokens and rejects mismatches", () => {
  const secrets = {
    "codex-plus": "secret-codex",
    antigravity: "secret-anti",
  };
  assert.deepEqual(authenticateHeartbeat("Bearer secret-codex", "codex-plus", {}), { status: "disabled" });
  assert.deepEqual(authenticateHeartbeat("Bearer secret-codex", "codex-plus", secrets), { status: "valid", agent: "codex-plus" });
  assert.deepEqual(authenticateHeartbeat("Bearer secret-anti", undefined, secrets), { status: "valid", agent: "antigravity" });
  assert.deepEqual(authenticateHeartbeat("Bearer secret-anti", "codex-plus", secrets), { status: "invalid" });
  assert.deepEqual(authenticateHeartbeat("Basic nope", "codex-plus", secrets), { status: "invalid" });
});

test("CommandCenterStore broadcasts live snapshots, heartbeats, and backoff state to SSE subscribers", async () => {
  const data: DashboardData = {
    tasks: [sampleTask()],
    pulls: [],
    pipelines: [],
    activity: [],
  };
  let failOnce = false;
  const store = new CommandCenterStore({
    pollIntervalMs: 60_000,
    reader: {
      async read() {
        if (failOnce) throw new GithubError("GitHub rate limit reached.", Date.now() + 30_000);
        return data;
      },
    },
  });

  const received: string[] = [];
  const unsubscribe = store.subscribe(snap => {
    received.push(snap.sync.state);
  });

  await store.refresh(true);
  assert.equal(store.getSnapshot().sync.state, "online");
  assert.equal(store.getSnapshot().data?.tasks.length, 1);

  store.recordHeartbeat("antigravity", "2026-12-28T04:15:00Z");
  assert.equal(store.getSnapshot().heartbeats.antigravity, "2026-12-28T04:15:00Z");

  failOnce = true;
  await store.refresh(true);
  assert.equal(store.getSnapshot().sync.state, "backoff");
  assert(received.includes("online") && received.includes("backoff"));

  unsubscribe();
  store.stop();
});
