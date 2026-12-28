"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { searchString, useRead } from "./api";
import { Panel, Pill, State } from "./shared";
import { parseIpv4Cidr } from "./noc-ipam-model";

type IpSlot = {
  offset: number;
  ip: string;
  octet: number;
  state: "reserved" | "allocated" | "observed" | "conflict" | "free";
  role?: string | null;
  allocations: string[];
  observations: string[];
};

type SubnetMapData = {
  cidr: string;
  prefix: number;
  network: string;
  broadcast: string;
  netmask: string;
  firstUsable: string;
  lastUsable: string;
  totalAddresses: number;
  usableCount: number;
  displayedSlots: number;
  truncated: boolean;
  utilizationPct: number;
  exhaustionWarning: boolean;
  summary: { reserved: number; allocated: number; observed: number; conflict: number; free: number };
  savedSubnets: { id: string; title: string; site: string; cidr: string; status: string }[];
  slots: IpSlot[];
};

const PRESETS = ["10.20.100.0/24", "192.168.10.0/24", "172.16.0.0/24", "10.0.0.0/26"];

export function NocIpamMapPanel({ revision }: { revision: number }) {
  const [inputCidr, setInputCidr] = useState("10.20.100.0/24");
  const [activeCidr, setActiveCidr] = useState("10.20.100.0/24");
  const [selectedIp, setSelectedIp] = useState<string | null>(null);

  const preview = parseIpv4Cidr(inputCidr);
  const map = useRead<SubnetMapData>(
    "/noc/ipam/subnet-map?" + searchString({ cidr: activeCidr }),
    revision,
  );
  const data = map.value;
  const inspected = data?.slots.find(s => s.ip === selectedIp)
    ?? data?.slots.find(s => s.state === "conflict")
    ?? data?.slots.find(s => s.state === "allocated" || s.state === "observed")
    ?? data?.slots[0]
    ?? null;

  function applyCidr(next: string) {
    const parsed = parseIpv4Cidr(next);
    if (!parsed) return;
    setInputCidr(parsed.normalized);
    setActiveCidr(parsed.normalized);
    setSelectedIp(null);
  }

  return (
    <Panel
      title="Visual IPAM & Subnet Utilization Map"
      action={
        <div className="actions">
          <form
            className="actions"
            onSubmit={e => {
              e.preventDefault();
              applyCidr(inputCidr);
            }}
          >
            <input
              type="text"
              aria-label="IPv4 CIDR subnet"
              className="noc-flow-select"
              style={{ width: "10.5rem" }}
              value={inputCidr}
              onChange={e => setInputCidr(e.target.value)}
              placeholder="10.20.100.0/24"
            />
            <Button type="submit" size="xs" variant="secondary" disabled={!preview}>
              Inspect CIDR
            </Button>
          </form>
          <Button type="button" size="xs" variant="ghost" aria-label="Refresh IPAM map" onClick={map.refresh}>
            <RefreshCw size={12} aria-hidden="true" />
          </Button>
        </div>
      }
    >
      <div className="stack">
        <div className="actions">
          {PRESETS.map(p => (
            <Button key={p} type="button" size="xs" variant={activeCidr === p ? "secondary" : "outline"} onClick={() => applyCidr(p)}>
              {p}
            </Button>
          ))}
          {(data?.savedSubnets ?? []).slice(0, 6).map(sub => (
            <Button key={sub.id} type="button" size="xs" variant={activeCidr === sub.cidr ? "secondary" : "outline"} onClick={() => applyCidr(sub.cidr)}>
              {sub.title} ({sub.cidr})
            </Button>
          ))}
        </div>

        {!data ? (
          <State error={map.error} retry={map.refresh}>Calculating subnet allocation map…</State>
        ) : (
          <>
            <div className="health-grid" aria-label="Subnet CIDR summary">
              <div><span>Network / Mask</span><strong>{data.network} / {data.prefix}</strong><small className="muted">{data.netmask}</small></div>
              <div><span>Usable Range</span><strong>{data.firstUsable} – {data.lastUsable}</strong><small className="muted">{data.usableCount} usable hosts</small></div>
              <div>
                <span>Utilization</span>
                <strong>{data.utilizationPct.toFixed(1)}%</strong>
                <small className="muted">{data.exhaustionWarning ? "Exhaustion warning (≥80%)" : "Healthy headroom"}</small>
              </div>
              <div><span>Conflicts</span><strong>{data.summary.conflict}</strong><small className="muted">{data.summary.allocated} allocated · {data.summary.observed} observed</small></div>
            </div>

            <div className="noc-sw-legend">
              <span className="noc-ipam-dot" data-state="allocated">Allocated ({data.summary.allocated})</span>
              <span className="noc-ipam-dot" data-state="observed">Active Observed ({data.summary.observed})</span>
              <span className="noc-ipam-dot" data-state="conflict">Conflict ({data.summary.conflict})</span>
              <span className="noc-ipam-dot" data-state="reserved">Reserved ({data.summary.reserved})</span>
              <span className="noc-ipam-dot" data-state="free">Free ({data.summary.free})</span>
            </div>

            <div className="noc-ipam-grid" role="region" aria-label={`IPv4 utilization grid for ${data.cidr}`}>
              {data.slots.map(slot => (
                <button
                  key={slot.ip}
                  type="button"
                  className={`noc-ipam-cell${inspected?.ip === slot.ip ? " is-active" : ""}`}
                  data-state={slot.state}
                  aria-label={`${slot.ip} (${slot.state})`}
                  title={`${slot.ip} · ${slot.state.toUpperCase()}${slot.role ? ` (${slot.role})` : ""}`}
                  onClick={() => setSelectedIp(slot.ip)}
                >
                  .{slot.octet}
                </button>
              ))}
            </div>

            {inspected && (
              <div className="noc-sw-inspector" role="region" aria-label="Selected IP address details">
                <div className="noc-sw-inspector-head">
                  <div>
                    <strong>{inspected.ip}</strong>
                    {inspected.role && <span className="muted"> · {inspected.role}</span>}
                  </div>
                  <Pill tone={inspected.state === "conflict" ? "high" : inspected.state === "allocated" ? "healthy" : inspected.state === "observed" ? "medium" : undefined}>
                    {inspected.state.toUpperCase()}
                  </Pill>
                </div>
                <div className="health-grid">
                  <div>
                    <span>IPAM / Inventory Allocations</span>
                    <strong>{inspected.allocations.length > 0 ? inspected.allocations.join(" · ") : "None"}</strong>
                  </div>
                  <div>
                    <span>Live Telemetry Observations</span>
                    <strong>{inspected.observations.length > 0 ? inspected.observations.join(", ") : "No recent traffic"}</strong>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}
