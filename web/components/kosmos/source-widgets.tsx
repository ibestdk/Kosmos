import { Button } from "@/components/ui/button";
import { type Navigate, useRead } from "./api";
import { type WidgetId, widgetTitles } from "./dashboard-layout";
import { Panel, State } from "./shared";

export const sourceWidgets = ["firewall-ports", "ids-signatures", "proxy-errors", "proxy-latency",
  "wazuh-rules", "zabbix-sites", "incident-queue", "sign-in-outcomes"] as const satisfies readonly WidgetId[];

type Row = { label: string; value: number; detail?: string; key?: string };

export function SourceWidget({ id, hours, revision, navigate }: {
  id: typeof sourceWidgets[number]; hours: number; revision: number; navigate: Navigate;
}) {
  const { value, error, refresh } = useRead<Row[]>(`/overview/source-widgets/${id}?hours=${hours}`, revision);
  const limit = id === "zabbix-sites" || id === "incident-queue" ? "Current" : `Last ${hours}h`;
  const max = Math.max(1, ...(value ?? []).map(row => row.value));
  return <Panel title={widgetTitles[id]} action={<Button size="sm" variant="ghost" onClick={refresh}>Refresh</Button>}>
    <p className="muted widget-chart-caption">{limit}</p>
    {!value ? <State error={error} retry={refresh} /> : value.length ? <div className="mini-list source-widget-rows">
      {value.map((row, index) => {
        const label = <span className="source-widget-label">{row.label}{row.detail && <small>{row.detail}</small>}</span>;
        const metric = <strong>{row.value.toLocaleString()}{id === "proxy-latency" ? " ms" : ""}</strong>;
        const bar = <span className="source-widget-track" aria-hidden><span className="source-widget-bar" style={{ width: `${row.value / max * 100}%` }} /></span>;
        const key = row.key || row.label + index;
        if (row.key && id === "wazuh-rules") return <button key={key} type="button"
          onClick={() => navigate("soc", { rule: row.key!, hours: String(hours) })}>{label}{metric}{bar}</button>;
        if (row.key && id === "zabbix-sites") return <button key={key} type="button"
          onClick={() => navigate("alerts", { source: "zabbix", site: row.key!, status: "Active" })}>{label}{metric}{bar}</button>;
        if (row.key && id === "incident-queue") return <button key={key} type="button"
          onClick={() => navigate("incidents", { status: row.key! })}>{label}{metric}{bar}</button>;
        return <div key={key}>{label}{metric}{bar}</div>;
      })}
    </div> : <State>No matching records.</State>}
  </Panel>;
}
