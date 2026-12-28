import { emptySnapshot, type AgentId, type DashboardData, type Snapshot } from "../model";
import { GithubError, GithubReader } from "./github";

const DEFAULT_POLL_MS = 30_000;
const MIN_MANUAL_REFRESH_MS = 5_000;

export type SnapshotListener = (snapshot: Snapshot) => void;

export interface DataReader {
  read(): Promise<DashboardData>;
}

export class CommandCenterStore {
  private snapshot: Snapshot;
  private readonly listeners = new Set<SnapshotListener>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<Snapshot> | null = null;
  private lastRefreshStartedAt = 0;
  private readonly reader: DataReader | null;
  private readonly pollIntervalMs: number;
  private started = false;

  constructor(options?: { reader?: DataReader | null; token?: string; pollIntervalMs?: number }) {
    this.pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_MS;
    if (options && "reader" in options) {
      this.reader = options.reader ?? null;
    } else {
      const token = (options?.token ?? process.env.KOSMOS_GITHUB_TOKEN ?? "").trim();
      this.reader = token ? new GithubReader(token) : null;
    }

    this.snapshot = this.reader
      ? { ...emptySnapshot, sync: { ...emptySnapshot.sync } }
      : {
          data: null,
          sync: {
            state: "unconfigured",
            lastSuccessAt: null,
            nextPollAt: null,
            message: "Set KOSMOS_GITHUB_TOKEN with read access to ibestdk/Kosmos and Project #1 to enable live sync.",
          },
          heartbeats: {},
        };
  }

  getSnapshot(): Snapshot {
    return this.snapshot;
  }

  start(): void {
    if (this.started || !this.reader) return;
    this.started = true;
    void this.refresh(true);
  }

  stop(): void {
    this.started = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    this.start();
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  recordHeartbeat(agent: AgentId, atIso = new Date().toISOString()): Snapshot {
    this.snapshot = {
      ...this.snapshot,
      heartbeats: { ...this.snapshot.heartbeats, [agent]: atIso },
    };
    this.emit();
    return this.snapshot;
  }

  async refresh(force = false): Promise<Snapshot> {
    if (!this.reader) return this.snapshot;
    if (this.inflight) return this.inflight;
    const now = Date.now();
    if (!force && now - this.lastRefreshStartedAt < MIN_MANUAL_REFRESH_MS) {
      return this.snapshot;
    }

    this.lastRefreshStartedAt = now;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    this.inflight = this.executeRead();
    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  private async executeRead(): Promise<Snapshot> {
    if (!this.reader) return this.snapshot;
    try {
      const data = await this.reader.read();
      const now = Date.now();
      const nextAt = now + this.pollIntervalMs;
      this.snapshot = {
        ...this.snapshot,
        data,
        sync: {
          state: "online",
          lastSuccessAt: new Date(now).toISOString(),
          nextPollAt: new Date(nextAt).toISOString(),
          message: null,
        },
      };
      this.emit();
      this.scheduleNext(this.pollIntervalMs);
    } catch (err) {
      const now = Date.now();
      const isLimit = err instanceof GithubError && err.retryAt !== null;
      const delayMs = isLimit
        ? Math.max(5_000, (err.retryAt ?? now + 60_000) - now)
        : Math.min(this.pollIntervalMs * 2, 60_000);
      this.snapshot = {
        ...this.snapshot,
        sync: {
          state: isLimit ? "backoff" : "error",
          lastSuccessAt: this.snapshot.sync.lastSuccessAt,
          nextPollAt: new Date(now + delayMs).toISOString(),
          message: err instanceof Error ? err.message : "Failed to synchronize with GitHub.",
        },
      };
      this.emit();
      this.scheduleNext(delayMs);
    }
    return this.snapshot;
  }

  private scheduleNext(delayMs: number): void {
    if (!this.started || !this.reader) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.refresh(true);
    }, delayMs);
    if (typeof this.timer === "object" && "unref" in this.timer && typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.snapshot);
      } catch {
        // Ignore broken client stream listener
      }
    }
  }
}

const globalForStore = globalThis as unknown as { __kosmosCommandCenterStore?: CommandCenterStore };

export function getCommandCenterStore(): CommandCenterStore {
  if (!globalForStore.__kosmosCommandCenterStore) {
    globalForStore.__kosmosCommandCenterStore = new CommandCenterStore();
  }
  return globalForStore.__kosmosCommandCenterStore;
}
