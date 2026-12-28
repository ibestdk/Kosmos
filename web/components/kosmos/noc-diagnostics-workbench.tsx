"use client";

import { useState, type FormEvent } from "react";
import { Activity, Globe, Lock, Play, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, request, useRead, type User } from "./api";
import { Panel, Pill, State } from "./shared";
import { classifyTlsExpiry, type DiagnosticMode } from "./noc-diagnostics-model";

type LatencySample = { seq: number; ok: boolean; latencyMs: number; error?: string | null };
type LatencyResult = {
  resolvedIp: string;
  port: number;
  sent: number;
  received: number;
  lossPct: number;
  minMs?: number | null;
  avgMs?: number | null;
  maxMs?: number | null;
  jitterMs?: number | null;
  samples: LatencySample[];
};

type DnsResult = {
  hostname: string;
  canonicalName: string;
  lookupMs: number;
  ipv4: string[];
  ipv6: string[];
  aliases: string[];
  totalRecords: number;
};

type TlsResult = {
  hostname: string;
  resolvedIp: string;
  port: number;
  handshakeMs: number;
  protocol: string;
  cipherSuite: string;
  subject: string;
  issuer: string;
  thumbprint: string;
  serialNumber: string;
  notBefore: string;
  notAfter: string;
  daysRemaining: number;
  isExpired: boolean;
  isSelfSigned: boolean;
  chainValid: boolean;
  chainErrors: string[];
  sans: string[];
};

type DiagnosticRunResponse = {
  id: string;
  mode: DiagnosticMode;
  host: string;
  port: number;
  site: string;
  ok: boolean;
  status: string;
  summary: string;
  actor: string;
  executedAt: string;
  latency?: LatencyResult | null;
  dns?: DnsResult | null;
  tls?: TlsResult | null;
};

type DiagnosticHistoryItem = {
  id: string;
  mode: string;
  host: string;
  port: number;
  site: string;
  ok: boolean;
  status: string;
  title: string;
  summary: string;
  actor: string;
  executedAt: string;
};

export function NocDiagnosticsWorkbench({
  user,
  revision,
  defaultMode = "latency",
}: {
  user: User;
  revision: number;
  defaultMode?: DiagnosticMode;
}) {
  const canOperate = user.role !== "Viewer";
  const [mode, setMode] = useState<DiagnosticMode>(defaultMode);
  const [target, setTarget] = useState("cloudflare.com");
  const [port, setPort] = useState(defaultMode === "dns" ? "53" : "443");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DiagnosticRunResponse | null>(null);
  const [histRev, setHistRev] = useState(0);

  const history = useRead<{ items: DiagnosticHistoryItem[] }>(
    canOperate ? "/noc/diagnostics/history?limit=15" : null,
    revision + histRev,
  );

  function selectMode(next: DiagnosticMode) {
    setMode(next);
    if (next === "dns" && port === "443") setPort("53");
    if (next !== "dns" && port === "53") setPort("443");
    setError("");
  }

  async function executeProbe(e?: FormEvent, override?: { mode?: DiagnosticMode; target?: string; port?: number }) {
    e?.preventDefault();
    if (!canOperate) return;
    const runMode = override?.mode ?? mode;
    const runTarget = (override?.target ?? target).trim();
    const parsedPort = override?.port ?? (port.trim() ? Number(port.trim()) : undefined);
    if (!runTarget) {
      setError("Enter a target hostname, IP, or URL.");
      return;
    }
    setRunning(true);
    setError("");
    try {
      const res = await request<DiagnosticRunResponse>("/noc/diagnostics/run", "POST", {
        mode: runMode,
        target: runTarget,
        port: parsedPort && Number.isFinite(parsedPort) ? parsedPort : undefined,
      });
      setResult(res);
      setHistRev(x => x + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Diagnostic probe failed.");
    } finally {
      setRunning(false);
    }
  }

  if (!canOperate) {
    return (
      <Panel title="Live Network Diagnostics & TLS Inspector">
        <State>Operator or Admin role is required to execute live latency, DNS, and TLS probes.</State>
      </Panel>
    );
  }

  const tlsHealth = result?.tls
    ? classifyTlsExpiry(result.tls.daysRemaining, result.tls.isExpired, result.tls.chainValid)
    : null;

  const maxSampleMs = Math.max(
    1,
    ...(result?.latency?.samples.map(s => s.latencyMs) ?? [1]),
  );

  return (
    <Panel
      title="Live Network Diagnostics & TLS Inspector"
      action={
        <Button type="button" size="xs" variant="ghost" onClick={() => setHistRev(x => x + 1)}>
          <RefreshCw size={12} aria-hidden="true" />
          Refresh log
        </Button>
      }
    >
      <div className="stack">
        <div className="noc-diag-tabs" role="tablist" aria-label="Diagnostic probe mode">
          <Button
            type="button"
            size="sm"
            role="tab"
            aria-selected={mode === "latency"}
            variant={mode === "latency" ? "secondary" : "outline"}
            onClick={() => selectMode("latency")}
          >
            <Activity size={13} aria-hidden="true" />
            Latency &amp; Jitter
          </Button>
          <Button
            type="button"
            size="sm"
            role="tab"
            aria-selected={mode === "dns"}
            variant={mode === "dns" ? "secondary" : "outline"}
            onClick={() => selectMode("dns")}
          >
            <Globe size={13} aria-hidden="true" />
            DNS Lookup
          </Button>
          <Button
            type="button"
            size="sm"
            role="tab"
            aria-selected={mode === "tls"}
            variant={mode === "tls" ? "secondary" : "outline"}
            onClick={() => selectMode("tls")}
          >
            <Lock size={13} aria-hidden="true" />
            TLS Inspector
          </Button>
        </div>

        <form className="filters" onSubmit={executeProbe} aria-label="Run live network diagnostic">
          <label className="field">
            <span>Target host or URL</span>
            <Input
              name="diagTarget"
              value={target}
              onChange={e => setTarget(e.target.value)}
              placeholder="e.g. api.example.org or 1.1.1.1"
              required
            />
          </label>
          {mode !== "dns" && (
            <label className="field" style={{ maxWidth: 110 }}>
              <span>Port</span>
              <Input
                name="diagPort"
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={e => setPort(e.target.value)}
              />
            </label>
          )}
          <Button type="submit" size="sm" disabled={running}>
            <Play size={13} aria-hidden="true" />
            {running ? "Probing…" : `Run ${mode === "latency" ? "Latency" : mode === "dns" ? "DNS" : "TLS"} probe`}
          </Button>
        </form>

        {error && <p className="error" role="alert">{error}</p>}

        {result && (
          <div className="noc-diag-result" aria-label="Diagnostic probe result">
            <div className="noc-diag-result-head">
              <div>
                <strong>{result.mode.toUpperCase()} · {result.host}:{result.port}</strong>
                <div className="muted">{result.summary}</div>
              </div>
              <Pill tone={result.ok ? "healthy" : "high"}>{result.status}</Pill>
            </div>

            {result.latency && (
              <div className="stack">
                <div className="health-grid" aria-label="Latency statistics">
                  <div><span>Resolved IP</span><strong>{result.latency.resolvedIp}</strong></div>
                  <div><span>Avg / Min / Max</span><strong>{result.latency.avgMs ?? "—"} / {result.latency.minMs ?? "—"} / {result.latency.maxMs ?? "—"} ms</strong></div>
                  <div><span>Jitter</span><strong>{result.latency.jitterMs == null ? "—" : `${result.latency.jitterMs} ms`}</strong></div>
                  <div><span>Packet loss</span><strong>{result.latency.lossPct}% ({result.latency.received}/{result.latency.sent})</strong></div>
                </div>
                <div className="noc-diag-bars" aria-label="Per-probe latency bars">
                  {result.latency.samples.map(s => {
                    const heightPct = Math.max(12, Math.round((s.latencyMs / maxSampleMs) * 100));
                    return (
                      <div key={s.seq} className="noc-diag-bar-col">
                        <span className="noc-diag-bar-val">{s.ok ? `${s.latencyMs}ms` : "ERR"}</span>
                        <div className="noc-diag-bar-track">
                          <div
                            className={`noc-diag-bar-fill ${s.ok ? "ok" : "fail"}`}
                            style={{ height: `${heightPct}%` }}
                            title={s.ok ? `Probe #${s.seq}: ${s.latencyMs} ms` : `Probe #${s.seq} failed: ${s.error}`}
                          />
                        </div>
                        <span className="muted">#{s.seq}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {result.dns && (
              <div className="stack">
                <div className="health-grid" aria-label="DNS statistics">
                  <div><span>Canonical name</span><strong>{result.dns.canonicalName}</strong></div>
                  <div><span>Lookup time</span><strong>{result.dns.lookupMs} ms</strong></div>
                  <div><span>IPv4 (A)</span><strong>{result.dns.ipv4.length}</strong></div>
                  <div><span>IPv6 (AAAA)</span><strong>{result.dns.ipv6.length}</strong></div>
                </div>
                <div className="noc-diag-san-list">
                  {result.dns.ipv4.map(ip => <Pill key={`v4-${ip}`} tone="healthy">A · {ip}</Pill>)}
                  {result.dns.ipv6.map(ip => <Pill key={`v6-${ip}`} tone="info">AAAA · {ip}</Pill>)}
                  {result.dns.aliases.map(alias => <Pill key={`cn-${alias}`} tone="neutral">CNAME · {alias}</Pill>)}
                </div>
              </div>
            )}

            {result.tls && tlsHealth && (
              <div className="stack">
                <div className="health-grid" aria-label="TLS certificate summary">
                  <div>
                    <span>Certificate posture</span>
                    <strong>
                      <Pill tone={tlsHealth.tone}>
                        {result.tls.chainValid && !result.tls.isExpired
                          ? <ShieldCheck size={12} aria-hidden="true" />
                          : <ShieldAlert size={12} aria-hidden="true" />}
                        {" "}{tlsHealth.label}
                      </Pill>
                    </strong>
                  </div>
                  <div><span>Protocol / Handshake</span><strong>{result.tls.protocol} · {result.tls.handshakeMs} ms</strong></div>
                  <div><span>Valid from</span><strong>{date(result.tls.notBefore)}</strong></div>
                  <div><span>Expires</span><strong>{date(result.tls.notAfter)}</strong></div>
                </div>

                <dl className="noc-diag-cert-grid">
                  <div><dt>Subject</dt><dd><code>{result.tls.subject}</code></dd></div>
                  <div><dt>Issuer</dt><dd><code>{result.tls.issuer}</code></dd></div>
                  <div><dt>Cipher suite</dt><dd><code>{result.tls.cipherSuite}</code></dd></div>
                  <div><dt>Thumbprint (SHA-1)</dt><dd><code>{result.tls.thumbprint}</code></dd></div>
                </dl>

                {result.tls.sans.length > 0 && (
                  <div>
                    <div className="muted" style={{ marginBottom: 6 }}>Subject Alternative Names ({result.tls.sans.length})</div>
                    <div className="noc-diag-san-list">
                      {result.tls.sans.map(san => <Pill key={san} tone="neutral">{san}</Pill>)}
                    </div>
                  </div>
                )}

                {result.tls.chainErrors.length > 0 && (
                  <p className="error">Chain warnings: {result.tls.chainErrors.join(" · ")}</p>
                )}
              </div>
            )}
          </div>
        )}

        <div>
          <div className="muted" style={{ marginBottom: 6 }}>Recent diagnostic runs</div>
          {!history.value ? (
            <State error={history.error} retry={history.refresh}>Loading diagnostic history…</State>
          ) : !history.value.items.length ? (
            <State>No live diagnostics executed yet. Run a Latency, DNS, or TLS probe above.</State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Probe</th>
                    <th scope="col">Status</th>
                    <th scope="col">Summary</th>
                    <th scope="col">Actor</th>
                    <th scope="col">Time</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {history.value.items.slice(0, 8).map(item => (
                    <tr key={item.id}>
                      <td><strong>{item.mode.toUpperCase()}</strong> · <code>{item.host}:{item.port}</code></td>
                      <td><Pill tone={item.ok ? "healthy" : "high"}>{item.status}</Pill></td>
                      <td>{item.summary}</td>
                      <td>{item.actor}</td>
                      <td>{date(item.executedAt)}</td>
                      <td>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={running}
                          onClick={() => {
                            const m = (item.mode === "dns" || item.mode === "tls" ? item.mode : "latency") as DiagnosticMode;
                            setMode(m);
                            setTarget(item.host);
                            setPort(String(item.port));
                            void executeProbe(undefined, { mode: m, target: item.host, port: item.port });
                          }}
                        >
                          Re-run
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </Panel>
  );
}
