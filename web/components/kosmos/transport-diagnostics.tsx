"use client";

import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, useRead, type Navigate } from "./api";
import { Fields, Panel, Pill, State } from "./shared";

type SyslogStatus = {
  enabled: boolean;
  lastReceived?: string | null;
};

type OpenVpnStatus = {
  state: string;
  sessions: number;
  usableSessions: number;
  checkedAt: string;
};

function openVpnTone(state: string): string | undefined {
  if (state === "Connected") return "healthy";
  if (state === "Not configured") return undefined;
  return "high";
}

function syslogTone(status: SyslogStatus): { label: string; tone?: string } {
  if (!status.enabled) return { label: "Disabled" };
  if (status.lastReceived) return { label: "Active", tone: "healthy" };
  return { label: "Awaiting events", tone: "medium" };
}

export function TransportDiagnostics({
  revision,
  navigate,
}: {
  revision: number;
  navigate: Navigate;
}) {
  const syslog = useRead<SyslogStatus>("/integrations/syslog-status", revision);
  const openvpn = useRead<OpenVpnStatus>("/integrations/openvpn-status", revision);

  function refreshAll() {
    syslog.refresh();
    openvpn.refresh();
  }

  return (
    <Panel
      title="Transport diagnostics"
      action={
        <div className="actions">
          <Button type="button" size="sm" variant="outline" onClick={() => navigate("integrations")}>
            Integrations
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={() => navigate("settings", { tab: "audit" })}>
            Login audit
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={refreshAll}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      }
    >
      <p className="description">
        Live Admin diagnostics for OPNsense syslog ingestion and OpenVPN login attribution.
      </p>
      <div className="detail-grid">
        <div className="stack">
          <h3>OPNsense Syslog listener</h3>
          {!syslog.value ? (
            <State error={syslog.error} retry={syslog.refresh}>
              Checking syslog listener…
            </State>
          ) : (
            <>
              <div className="actions">
                <Pill tone={syslogTone(syslog.value).tone}>{syslogTone(syslog.value).label}</Pill>
              </div>
              <Fields
                entries={[
                  ["Listener enabled", syslog.value.enabled ? "Yes" : "No"],
                  [
                    "Last firewall event",
                    syslog.value.lastReceived ? date(syslog.value.lastReceived) : "No events received yet",
                  ],
                ]}
              />
            </>
          )}
        </div>

        <div className="stack">
          <h3>OPNsense OpenVPN audit</h3>
          {!openvpn.value ? (
            <State error={openvpn.error} retry={openvpn.refresh}>
              Checking OpenVPN audit…
            </State>
          ) : (
            <>
              <div className="actions">
                <Pill tone={openVpnTone(openvpn.value.state)}>{openvpn.value.state}</Pill>
              </div>
              <Fields
                entries={[
                  ["Active client sessions", String(openvpn.value.sessions)],
                  ["Usable sessions", String(openvpn.value.usableSessions)],
                  ["Last checked", date(openvpn.value.checkedAt)],
                ]}
              />
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}
