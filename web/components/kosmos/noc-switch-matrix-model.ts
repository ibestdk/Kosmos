export type PortLedState = "up" | "hot" | "down" | "empty";

export type SwitchInterfaceRecord = {
  id: string;
  title: string;
  site?: string;
  status: string;
  reference?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type SwitchPortSlot = {
  slot: number;
  kind: "rj45" | "sfp";
  label: string;
  ifName: string | null;
  state: PortLedState;
  speedMbps: number;
  speedLabel: string;
  inMbps: number;
  outMbps: number;
  utilPct: number;
  errors: number;
  vlan: string;
  peer: string;
};

export type SwitchFaceplate = {
  device: string;
  site: string;
  rj45Count: 24 | 48;
  rj45Ports: SwitchPortSlot[];
  sfpPorts: SwitchPortSlot[];
  summary: { up: number; hot: number; down: number; empty: number; totalInMbps: number; totalOutMbps: number };
};

export function formatSpeedLabel(speedMbps: number): string {
  if (speedMbps >= 100_000) return "100G";
  if (speedMbps >= 40_000) return "40G";
  if (speedMbps >= 25_000) return "25G";
  if (speedMbps >= 10_000) return "10G";
  if (speedMbps >= 2_500) return "2.5G";
  if (speedMbps >= 1_000) return "1G";
  if (speedMbps > 0) return `${speedMbps}M`;
  return "—";
}

export function classifyPortState(status: string, utilPct: number, errors: number): PortLedState {
  const s = status.toLowerCase();
  if (s === "down" || s === "offline" || s === "failed" || s === "degraded" || errors >= 10) return "down";
  if (utilPct >= 80) return "hot";
  if (s === "online" || s === "up" || s === "active" || s === "healthy") return "up";
  return "empty";
}

function extractPortNumber(ifName: string): number | null {
  const match = ifName.match(/(\d+)\s*$/);
  if (!match) return null;
  const n = Number.parseInt(match[1], 10);
  return Number.isFinite(n) && n >= 1 && n <= 64 ? n : null;
}

function isSfpInterface(ifName: string, speedMbps: number): boolean {
  const lower = ifName.toLowerCase();
  return lower.includes("sfp") || lower.includes("te") || lower.includes("xe") || lower.includes("uplink") || speedMbps >= 10_000;
}

export function buildSwitchFaceplates(records: SwitchInterfaceRecord[]): SwitchFaceplate[] {
  const byDevice = new Map<string, { site: string; items: SwitchInterfaceRecord[] }>();
  for (const rec of records) {
    const devRaw = typeof rec.metadata?.device === "string" && rec.metadata.device.trim()
      ? rec.metadata.device.trim()
      : rec.title.split(/\s+/)[0] || "switch-01";
    const entry = byDevice.get(devRaw) ?? { site: rec.site || "Default", items: [] };
    entry.items.push(rec);
    byDevice.set(devRaw, entry);
  }

  return [...byDevice.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([device, { site, items }]) => {
      let maxRj45 = 24;
      const rj45Map = new Map<number, SwitchPortSlot>();
      const sfpList: SwitchPortSlot[] = [];
      let nextAutoRj45 = 1;

      for (const rec of items) {
        const meta = rec.metadata ?? {};
        const ifName = typeof meta.ifName === "string" && meta.ifName.trim() ? meta.ifName.trim() : rec.title;
        const speedMbps = Number(meta.speedMbps) || 1000;
        const inMbps = Math.max(0, Number(meta.inMbps) || 0);
        const outMbps = Math.max(0, Number(meta.outMbps) || 0);
        const errors = Math.max(0, Number(meta.errors) || 0);
        const vlan = typeof meta.vlan === "string" || typeof meta.vlan === "number" ? String(meta.vlan) : "—";
        const peer = typeof meta.peer === "string" ? meta.peer : (rec.reference || "—");
        const utilPct = speedMbps > 0 ? Math.min(100, Math.round((Math.max(inMbps, outMbps) / speedMbps) * 1000) / 10) : 0;
        const state = classifyPortState(rec.status, utilPct, errors);

        if (isSfpInterface(ifName, speedMbps) && sfpList.length < 4) {
          const slot = sfpList.length + 1;
          sfpList.push({
            slot,
            kind: "sfp",
            label: `SFP+${slot}`,
            ifName,
            state,
            speedMbps,
            speedLabel: formatSpeedLabel(speedMbps),
            inMbps,
            outMbps,
            utilPct,
            errors,
            vlan,
            peer,
          });
          continue;
        }

        let num = extractPortNumber(ifName);
        if (!num || num > 48 || rj45Map.has(num)) {
          while (rj45Map.has(nextAutoRj45) && nextAutoRj45 <= 48) nextAutoRj45++;
          num = nextAutoRj45 <= 48 ? nextAutoRj45 : null;
        }
        if (num) {
          if (num > 24) maxRj45 = 48;
          rj45Map.set(num, {
            slot: num,
            kind: "rj45",
            label: `P${num}`,
            ifName,
            state,
            speedMbps,
            speedLabel: formatSpeedLabel(speedMbps),
            inMbps,
            outMbps,
            utilPct,
            errors,
            vlan,
            peer,
          });
        }
      }

      const rj45Count: 24 | 48 = maxRj45 > 24 ? 48 : 24;
      const rj45Ports: SwitchPortSlot[] = [];
      for (let i = 1; i <= rj45Count; i++) {
        rj45Ports.push(
          rj45Map.get(i) ?? {
            slot: i,
            kind: "rj45",
            label: `P${i}`,
            ifName: null,
            state: "empty",
            speedMbps: 0,
            speedLabel: "—",
            inMbps: 0,
            outMbps: 0,
            utilPct: 0,
            errors: 0,
            vlan: "—",
            peer: "Unpatched",
          },
        );
      }

      const sfpPorts: SwitchPortSlot[] = [];
      for (let i = 1; i <= 4; i++) {
        sfpPorts.push(
          sfpList[i - 1] ?? {
            slot: i,
            kind: "sfp",
            label: `SFP+${i}`,
            ifName: null,
            state: "empty",
            speedMbps: 0,
            speedLabel: "—",
            inMbps: 0,
            outMbps: 0,
            utilPct: 0,
            errors: 0,
            vlan: "—",
            peer: "Empty SFP+ cage",
          },
        );
      }

      const all = [...rj45Ports, ...sfpPorts];
      return {
        device,
        site,
        rj45Count,
        rj45Ports,
        sfpPorts,
        summary: {
          up: all.filter(p => p.state === "up").length,
          hot: all.filter(p => p.state === "hot").length,
          down: all.filter(p => p.state === "down").length,
          empty: all.filter(p => p.state === "empty").length,
          totalInMbps: Math.round(all.reduce((s, p) => s + p.inMbps, 0) * 10) / 10,
          totalOutMbps: Math.round(all.reduce((s, p) => s + p.outMbps, 0) * 10) / 10,
        },
      };
    });
}
