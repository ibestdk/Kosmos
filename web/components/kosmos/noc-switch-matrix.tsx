"use client";

import { useMemo, useState } from "react";
import { Panel, Pill, State } from "./shared";
import {
  buildSwitchFaceplates,
  type SwitchInterfaceRecord,
  type SwitchPortSlot,
} from "./noc-switch-matrix-model";

export function NocSwitchPortMatrix({
  records,
  focusedDevice,
  title = "Interactive Switch Port Faceplate Matrix",
}: {
  records: SwitchInterfaceRecord[];
  focusedDevice?: string | null;
  title?: string;
}) {
  const faceplates = useMemo(() => buildSwitchFaceplates(records), [records]);
  const [selectedDevice, setSelectedDevice] = useState<string>("");
  const [activePortKey, setActivePortKey] = useState<string | null>(null);

  const effectiveDevice =
    (focusedDevice && faceplates.find(f => f.device.toLowerCase() === focusedDevice.toLowerCase())?.device) ||
    (selectedDevice && faceplates.find(f => f.device === selectedDevice)?.device) ||
    faceplates[0]?.device ||
    "";

  const current = faceplates.find(f => f.device === effectiveDevice) ?? null;

  const inspectedPort: SwitchPortSlot | null = useMemo(() => {
    if (!current) return null;
    const all = [...current.rj45Ports, ...current.sfpPorts];
    if (activePortKey) {
      const found = all.find(p => `${p.kind}-${p.slot}` === activePortKey);
      if (found) return found;
    }
    return all.find(p => p.state !== "empty") ?? all[0] ?? null;
  }, [current, activePortKey]);

  const topRow = current ? current.rj45Ports.filter(p => p.slot % 2 === 1) : [];
  const bottomRow = current ? current.rj45Ports.filter(p => p.slot % 2 === 0) : [];

  return (
    <Panel
      title={title}
      action={
        faceplates.length > 0 ? (
          <div className="actions">
            <select
              aria-label="Select switch device"
              className="noc-flow-select"
              value={effectiveDevice}
              onChange={e => {
                setSelectedDevice(e.target.value);
                setActivePortKey(null);
              }}
            >
              {faceplates.map(f => (
                <option key={f.device} value={f.device}>
                  {f.device} ({f.site})
                </option>
              ))}
            </select>
          </div>
        ) : undefined
      }
    >
      {!current ? (
        <State>No SNMP switch interfaces ingested yet. Push interface telemetry via the SNMP collector or register interfaces below to light up the interactive 24/48-port switch faceplate.</State>
      ) : (
        <div className="stack">
          <div className="noc-sw-chassis" role="region" aria-label={`Switch faceplate for ${current.device}`}>
            <div className="noc-sw-chassis-head">
              <div>
                <strong>{current.device}</strong>
                <span className="muted"> · {current.site} · {current.rj45Count}× RJ45 + 4× SFP+</span>
              </div>
              <div className="noc-sw-legend">
                <span className="noc-sw-dot" data-state="up">Up ({current.summary.up})</span>
                <span className="noc-sw-dot" data-state="hot">High ≥80% ({current.summary.hot})</span>
                <span className="noc-sw-dot" data-state="down">Down/Err ({current.summary.down})</span>
                <span className="noc-sw-dot" data-state="empty">Unused ({current.summary.empty})</span>
              </div>
            </div>

            <div className="noc-sw-faceplate">
              <div className="noc-sw-rj45-bank">
                <div className="noc-sw-row">
                  {topRow.map(port => {
                    const key = `${port.kind}-${port.slot}`;
                    const active = inspectedPort && `${inspectedPort.kind}-${inspectedPort.slot}` === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        className={`noc-sw-port${active ? " is-active" : ""}`}
                        data-state={port.state}
                        aria-label={`Port ${port.label} (${port.ifName || "Unused"}): ${port.state}`}
                        aria-pressed={Boolean(active)}
                        onClick={() => setActivePortKey(key)}
                      >
                        <span className="noc-sw-led" />
                        <span className="noc-sw-num">{port.slot}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="noc-sw-row">
                  {bottomRow.map(port => {
                    const key = `${port.kind}-${port.slot}`;
                    const active = inspectedPort && `${inspectedPort.kind}-${inspectedPort.slot}` === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        className={`noc-sw-port${active ? " is-active" : ""}`}
                        data-state={port.state}
                        aria-label={`Port ${port.label} (${port.ifName || "Unused"}): ${port.state}`}
                        aria-pressed={Boolean(active)}
                        onClick={() => setActivePortKey(key)}
                      >
                        <span className="noc-sw-led" />
                        <span className="noc-sw-num">{port.slot}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="noc-sw-sfp-bank" aria-label="SFP+ Uplink cages">
                {current.sfpPorts.map(port => {
                  const key = `${port.kind}-${port.slot}`;
                  const active = inspectedPort && `${inspectedPort.kind}-${inspectedPort.slot}` === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`noc-sw-port noc-sw-sfp${active ? " is-active" : ""}`}
                      data-state={port.state}
                      aria-label={`Uplink ${port.label} (${port.ifName || "Empty"}): ${port.state}`}
                      aria-pressed={Boolean(active)}
                      onClick={() => setActivePortKey(key)}
                    >
                      <span className="noc-sw-led" />
                      <span className="noc-sw-num">{port.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {inspectedPort && (
            <div className="noc-sw-inspector" role="region" aria-label="Selected switch port details">
              <div className="noc-sw-inspector-head">
                <div>
                  <strong>{inspectedPort.label}</strong>
                  <span className="muted"> · {inspectedPort.ifName || "Unpatched slot"}</span>
                </div>
                <div className="actions">
                  <Pill tone={inspectedPort.state === "up" ? "healthy" : inspectedPort.state === "hot" ? "medium" : inspectedPort.state === "down" ? "high" : undefined}>
                    {inspectedPort.state.toUpperCase()}
                  </Pill>
                  <Pill>{inspectedPort.speedLabel}</Pill>
                  <Pill>VLAN {inspectedPort.vlan}</Pill>
                </div>
              </div>
              <div className="health-grid">
                <div><span>RX Throughput</span><strong>{inspectedPort.inMbps.toFixed(1)} Mbps</strong></div>
                <div><span>TX Throughput</span><strong>{inspectedPort.outMbps.toFixed(1)} Mbps</strong></div>
                <div><span>Peak Utilization</span><strong>{inspectedPort.utilPct.toFixed(1)}%</strong></div>
                <div><span>Errors / Drops</span><strong>{inspectedPort.errors}</strong></div>
                <div><span>Connected Peer</span><strong>{inspectedPort.peer}</strong></div>
              </div>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
