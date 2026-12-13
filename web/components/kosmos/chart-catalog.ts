type Display = "line" | "area" | "stacked" | "lollipop" | "heatmap" | "donut" | "waffle" | "meter" | "columns" | "bars" | "table";
type ChartSpec = { title: string; group: string; display: Display; role?: "operate" | "admin"; unit?: string;
  current?: boolean; gaps?: boolean; severity?: boolean; description?: string };

export const charts = {
  "fw-volume": { title: "Firewall pass and block trend", group: "OPNsense", display: "stacked", role: "operate" },
  "fw-actions": { title: "Firewall action share", group: "OPNsense", display: "donut", role: "operate" },
  "fw-protocols": { title: "Firewall protocol mix", group: "OPNsense", display: "waffle", role: "operate" },
  "fw-interfaces": { title: "Firewall events by interface", group: "OPNsense", display: "bars", role: "operate" },
  "fw-directions": { title: "Inbound vs outbound firewall events", group: "OPNsense", display: "meter", role: "operate" },
  "fw-block-heatmap": { title: "Firewall blocks by day and hour", group: "OPNsense", display: "heatmap", role: "operate" },
  "ids-volume": { title: "Suricata alert timeline", group: "SOC", display: "lollipop", role: "operate" },
  "ids-protocols": { title: "Suricata alerts by protocol", group: "SOC", display: "table", role: "operate" },
  "proxy-volume": { title: "HAProxy request volume", group: "HAProxy", display: "area", role: "operate" },
  "proxy-status": { title: "HAProxy HTTP status families", group: "HAProxy", display: "donut", role: "operate" },
  "proxy-p95-trend": { title: "HAProxy p95 latency trend", group: "HAProxy", display: "line", role: "operate", gaps: true, unit: "ms" },
  "proxy-frontends": { title: "HAProxy requests by frontend", group: "HAProxy", display: "bars", role: "operate" },
  "wazuh-severity-chart": { title: "Wazuh alert groups by severity", group: "SOC", display: "columns", severity: true },
  "wazuh-mitre": { title: "Wazuh MITRE technique coverage", group: "SOC", display: "bars",
    description: "Alert groups by technique. One group can match several techniques." },
  "wazuh-trend-chart": { title: "Wazuh alert deliveries", group: "SOC", display: "area" },
  "zabbix-trend-chart": { title: "Zabbix problem deliveries", group: "NOC", display: "line" },
  "zabbix-severity-chart": { title: "Active Zabbix severity mix", group: "NOC", display: "donut", current: true, severity: true },
  "assets-resource-chart": { title: "Mean sampled CPU and RAM usage", group: "NOC", display: "line", gaps: true, unit: "%",
    description: "Mean of received samples across assets." },
  "incident-lifecycle": { title: "Incidents opened vs resolved", group: "Incidents", display: "stacked",
    description: "Grouped by open time and recorded resolution or closure time." },
  "sign-in-failures-chart": { title: "Failed and denied sign-ins", group: "Authentication", display: "area", role: "admin" },
} as const satisfies Record<string, ChartSpec>;

export type ChartId = keyof typeof charts;
export const chartIds = Object.keys(charts) as ChartId[];
export const chartSpec = (id: ChartId): ChartSpec => charts[id];
