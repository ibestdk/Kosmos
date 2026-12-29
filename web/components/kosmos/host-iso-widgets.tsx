import { useEffect } from "react";
import { Cpu, Database, HardDrive, MemoryStick, Network, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { type Navigate, useRead } from "./api";
import { Panel, Pill, State } from "./shared";
import { buildSparklinePath, formatBytes, formatUptime, resourceTone } from "./v0250-models";

type HostHealthResponse = {
  sampledAtUtc: string;
  hostname: string;
  osDescription: string;
  kosmosVersion: string;
  cpuCores: number;
  cpuPct: number;
  loadAverage: { m1: number | null; m5: number | null; m15: number | null };
  memory: { usedGb: number; totalGb: number; pct: number };
  disk: { usedGb: number; totalGb: number; pct: number; mount: string };
  network: { rxMbps: number; txMbps: number; totalRxBytes: number; totalTxBytes: number };
  database: { sizeMb: number; activeConnections: number };
  uptimeSeconds: number;
  history: { at: string; cpuPct: number; ramPct: number; diskPct: number; netRxMbps: number; netTxMbps: number }[];
};

export function KosmosHostHealthWidget({ revision }: { revision: number }) {
  const { value, error, refresh } = useRead<HostHealthResponse>("/overview/host-health", revision);
  useEffect(() => {
    const timer = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return (
    <Panel
      title="KOSMOS Host VM Health"
      action={value ? <span className="muted">{value.hostname} · up {formatUptime(value.uptimeSeconds)}</span> : undefined}
    >
      {!value ? (
        <State error={error} retry={refresh}>Sampling KOSMOS VM telemetry…</State>
      ) : (
        <div className="host-vm-widget" aria-label="KOSMOS Host VM resource status">
          <div className="host-vm-grid">
            <VmGaugeCard
              icon={<Cpu size={15} />}
              label="CPU"
              primary={`${value.cpuPct.toFixed(1)}%`}
              detail={value.loadAverage.m1 != null ? `${value.cpuCores}c · load ${value.loadAverage.m1}` : `${value.cpuCores} cores`}
              pct={value.cpuPct}
              tone={resourceTone(value.cpuPct)}
              sparkline={buildSparklinePath(value.history.map(h => h.cpuPct), 120, 26, 100)}
              color="#38bdf8"
            />
            <VmGaugeCard
              icon={<MemoryStick size={15} />}
              label="RAM"
              primary={`${value.memory.pct.toFixed(1)}%`}
              detail={`${value.memory.usedGb} / ${value.memory.totalGb} GiB`}
              pct={value.memory.pct}
              tone={resourceTone(value.memory.pct)}
              sparkline={buildSparklinePath(value.history.map(h => h.ramPct), 120, 26, 100)}
              color="#a855f7"
            />
            <VmGaugeCard
              icon={<HardDrive size={15} />}
              label={`Disk (${value.disk.mount})`}
              primary={`${value.disk.pct.toFixed(1)}%`}
              detail={`${value.disk.usedGb} / ${value.disk.totalGb} GiB`}
              pct={value.disk.pct}
              tone={resourceTone(value.disk.pct)}
              sparkline={buildSparklinePath(value.history.map(h => h.diskPct), 120, 26, 100)}
              color="#f59e0b"
            />
            <VmGaugeCard
              icon={<Network size={15} />}
              label="Network"
              primary={`↓${value.network.rxMbps} ↑${value.network.txMbps} Mbps`}
              detail={`Total ↓${formatBytes(value.network.totalRxBytes)} ↑${formatBytes(value.network.totalTxBytes)}`}
              pct={Math.min(100, (value.network.rxMbps + value.network.txMbps) * 2)}
              tone="ok"
              sparkline={buildSparklinePath(value.history.map(h => h.netRxMbps + h.netTxMbps), 120, 26)}
              color="#10b981"
            />
          </div>
          <div className="host-vm-foot">
            <span><Database size={13} /> PostgreSQL: <strong>{value.database.sizeMb} MB</strong> ({value.database.activeConnections} conns)</span>
            <span className="muted">KOSMOS v{value.kosmosVersion} · {value.osDescription.split(" ").slice(0, 3).join(" ")}</span>
          </div>
        </div>
      )}
    </Panel>
  );
}

function VmGaugeCard({
  icon, label, primary, detail, pct, tone, sparkline, color,
}: {
  icon: React.ReactNode; label: string; primary: string; detail: string; pct: number;
  tone: "ok" | "warn" | "crit"; sparkline: string; color: string;
}) {
  return (
    <div className="host-vm-card" data-tone={tone}>
      <div className="host-vm-card-head">
        <span>{icon}{label}</span>
        <strong>{primary}</strong>
      </div>
      <div className="host-vm-bar-track" aria-hidden="true">
        <span className="host-vm-bar-fill" style={{ width: `${Math.max(3, Math.min(100, pct))}%`, background: color }} />
      </div>
      <div className="host-vm-card-foot">
        <small className="muted">{detail}</small>
        {sparkline && (
          <svg viewBox="0 0 120 26" className="host-vm-spark" aria-hidden="true">
            <path d={sparkline} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </div>
    </div>
  );
}

type IsoSummary = {
  standard: string;
  overallScore: number;
  passCount: number;
  attentionCount: number;
  actionRequiredCount: number;
  controls: { family: string; name: string; status: string; score: number }[];
};

export function Iso27001ReadinessWidget({ revision, navigate }: { revision: number; navigate: Navigate }) {
  const { value, error, refresh } = useRead<IsoSummary>("/compliance/iso27001/summary", revision);

  return (
    <Panel
      title="ISO/IEC 27001:2022 Readiness"
      action={<Button size="xs" variant="outline" onClick={() => navigate("iso27001-compliance")}>Open Compliance</Button>}
    >
      {!value ? (
        <State error={error} retry={refresh}>Evaluating ISO 27001 Annex A controls…</State>
      ) : (
        <div className="iso-widget" aria-label="ISO 27001 readiness summary">
          <div className="iso-widget-hero">
            <div className="iso-score-badge" data-tone={value.overallScore >= 85 ? "ok" : value.overallScore >= 65 ? "warn" : "crit"}>
              <ShieldCheck size={18} />
              <strong>{value.overallScore}%</strong>
            </div>
            <div className="iso-widget-counts">
              <span><strong>{value.passCount}</strong> Pass</span>
              <span><strong>{value.attentionCount}</strong> Attention</span>
              <span><strong>{value.actionRequiredCount}</strong> Action</span>
            </div>
          </div>
          <div className="iso-widget-controls">
            {value.controls.map(ctrl => (
              <div key={ctrl.family} className="iso-mini-row">
                <span><code>{ctrl.family}</code> {ctrl.name}</span>
                <Pill>{ctrl.status}</Pill>
              </div>
            ))}
          </div>
        </div>
      )}
    </Panel>
  );
}
