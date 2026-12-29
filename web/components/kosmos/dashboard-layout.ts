import { type ChartId, chartIds, charts, chartSpec } from "./chart-catalog";
import { type GraphWidgetId, graphWidgetAccess } from "./dashboard-graphs-model";

const titles = {
  incidents: "Open incidents",
  "active-alerts": "Active alerts",
  assets: "Monitored assets",
  availability: "Availability",
  "security-alerts": "Security alerts",
  map: "Connection origins",
  "map-wazuh": "Wazuh connection map",
  "map-opnsense": "OPNsense connection map",
  "map-haproxy": "HAProxy connection map",
  "map-suricata": "Suricata IDS connection map",
  "map-sign-ins": "Sign-in origins map",
  "map-other": "Other sources connection map",
  "ingress-flow": "Ingress traffic flow",
  "graph-timeline": "Event timeline",
  "graph-usage-timeline": "Resource usage timeline",
  "graph-bar-sites": "Site alerts & health (Bar graph)",
  "graph-line-latency": "Latency & packet loss (Line graph)",
  "graph-pie-severity": "Alert severity share (Pie chart)",
  "graph-area-traffic": "Firewall & traffic volume (Area graph)",
  "graph-neural-topology": "Neural network topology diagram",
  "graph-radar-posture": "NOC/SOC posture (Radar chart)",
  "graph-gauge-sla": "Fleet availability & SLA (Gauge)",
  "graph-treemap-sources": "Event concentration (Treemap)",
  trend: "Alert volume",
  severity: "Active alert severity",
  health: "Asset health",
  "affected-assets": "Top affected assets",
  "recent-incidents": "Recent incidents",
  integrations: "Integration health",
  ai: "AI usage today (UTC)",
  firewall: "OPNsense firewall",
  haproxy: "HAProxy traffic",
  "firewall-ports": "Top blocked destination ports",
  "ids-signatures": "Top Suricata signatures",
  "proxy-errors": "HAProxy errors by backend",
  "proxy-latency": "HAProxy backend latency",
  "wazuh-rules": "Most frequent Wazuh rules",
  "zabbix-sites": "Active Zabbix problems by site",
  "incident-queue": "Open incidents by status",
  "sign-in-outcomes": "Sign-in outcomes",
  "kosmos-host-health": "KOSMOS Host VM Health",
  "iso27001-readiness": "ISO 27001 Readiness",
  "host-cpu": "Host CPU Monitor",
  "host-ram": "Host Memory (RAM)",
  "host-disk": "Host Disk & Storage",
  "host-io": "Host Disk I/O",
  "host-network": "Host Network & Bandwidth",
  "log-write-rate": "Log Write Volume (1h–30d)",
  "disk-forecast": "Disk Exhaustion Forecast",
  "firewall-peak-traffic": "Firewall Peak Traffic (1h–24h)",
  "ingress-traffic-rank": "Ingress Traffic Rank",
} as const;

export type WidgetId = keyof typeof titles | ChartId;
export type Widget = { id: WidgetId; x: number; y: number; w: number; h: number };
export type DashboardLayout = { desktop: Widget[]; mobile: Widget[] };
export type Breakpoint = keyof DashboardLayout;
export const widgetTitles = { ...titles,
  ...Object.fromEntries(chartIds.map(id => [id, charts[id].title])) } as Record<WidgetId, string>;
export const columns = { desktop: 24, mobile: 12 };
export const maxRows = 600;
const compactTiles: WidgetId[] = ["incidents", "active-alerts", "assets", "availability", "security-alerts"];
export const mapWidgetIds = [
  "map",
  "map-wazuh",
  "map-opnsense",
  "map-haproxy",
  "map-suricata",
  "map-sign-ins",
  "map-other",
] as const;
const splitMapWidgetIds: WidgetId[] = ["map-wazuh", "map-opnsense", "map-haproxy", "map-suricata", "map-sign-ins", "map-other"];
const graphWidgetIds: WidgetId[] = [
  "graph-timeline",
  "graph-usage-timeline",
  "graph-bar-sites",
  "graph-line-latency",
  "graph-pie-severity",
  "graph-area-traffic",
  "graph-neural-topology",
  "graph-radar-posture",
  "graph-gauge-sla",
  "graph-treemap-sources",
];

const existingGroups = {
  "Graphs & Diagrams": [
    "graph-timeline",
    "graph-usage-timeline",
    "graph-bar-sites",
    "graph-line-latency",
    "graph-pie-severity",
    "graph-area-traffic",
    "graph-neural-topology",
    "graph-radar-posture",
    "graph-gauge-sla",
    "graph-treemap-sources",
  ],
  "Host & Capacity": [
    "kosmos-host-health",
    "host-cpu",
    "host-ram",
    "host-disk",
    "host-io",
    "host-network",
    "log-write-rate",
    "disk-forecast",
  ],
  "Connection Maps": ["map-wazuh", "map-opnsense", "map-haproxy", "map-suricata", "map-sign-ins", "map-other"],
  Overview: ["incidents", "active-alerts", "assets", "availability", "iso27001-readiness", "map", "trend", "severity", "integrations", "ai"],
  NOC: ["ingress-flow", "ingress-traffic-rank", "health", "affected-assets", "zabbix-sites"],
  SOC: ["security-alerts", "wazuh-rules", "ids-signatures"],
  OPNsense: ["firewall", "firewall-peak-traffic", "firewall-ports"],
  HAProxy: ["haproxy", "proxy-errors", "proxy-latency"],
  Incidents: ["recent-incidents", "incident-queue"],
  Authentication: ["sign-in-outcomes"],
} satisfies Record<string, WidgetId[]>;
export const widgetGroups = Object.fromEntries(Object.entries(existingGroups).map(([group, ids]) =>
  [group, [...ids, ...chartIds.filter(id => charts[id].group === group)]]));

export function widgetAccess(id: WidgetId, operate: boolean, admin: boolean) {
  if (Object.hasOwn(charts, id)) {
    const role = chartSpec(id as ChartId).role;
    return role === "admin" ? admin : role !== "operate" || operate;
  }
  if (graphWidgetIds.includes(id)) {
    return graphWidgetAccess(id as GraphWidgetId, operate);
  }
  if (id === "sign-in-outcomes" || id === "map-sign-ins") return admin;
  return operate || ![
    "firewall",
    "haproxy",
    "firewall-ports",
    "ids-signatures",
    "proxy-errors",
    "proxy-latency",
    "map-opnsense",
    "map-haproxy",
    "map-suricata",
    "kosmos-host-health",
    "iso27001-readiness",
    "host-cpu",
    "host-ram",
    "host-disk",
    "host-io",
    "host-network",
    "log-write-rate",
    "disk-forecast",
    "firewall-peak-traffic",
    "ingress-traffic-rank",
  ].includes(id);
}

export function minimum(id: WidgetId) {
  if (id === "map" || splitMapWidgetIds.includes(id)) return { w: 6, h: 10 };
  if (id === "graph-neural-topology") return { w: 8, h: 10 };
  if (compactTiles.includes(id)) return { w: 3, h: 3 };
  return { w: 5, h: 5 };
}

export const defaultLayout: DashboardLayout = {
  desktop: [
    { id: "incidents", x: 0, y: 0, w: 5, h: 4 },
    { id: "active-alerts", x: 5, y: 0, w: 5, h: 4 },
    { id: "assets", x: 10, y: 0, w: 5, h: 4 },
    { id: "availability", x: 15, y: 0, w: 4, h: 4 },
    { id: "security-alerts", x: 19, y: 0, w: 5, h: 4 },
    { id: "map", x: 0, y: 4, w: 24, h: 17 },
    { id: "trend", x: 0, y: 21, w: 14, h: 11 },
    { id: "severity", x: 14, y: 21, w: 10, h: 11 },
    { id: "health", x: 0, y: 32, w: 12, h: 8 },
    { id: "affected-assets", x: 12, y: 32, w: 12, h: 8 },
    { id: "recent-incidents", x: 0, y: 40, w: 12, h: 10 },
    { id: "integrations", x: 12, y: 40, w: 12, h: 10 },
    { id: "ai", x: 0, y: 50, w: 12, h: 8 },
  ],
  mobile: [
    { id: "incidents", x: 0, y: 0, w: 6, h: 4 },
    { id: "active-alerts", x: 6, y: 0, w: 6, h: 4 },
    { id: "assets", x: 0, y: 4, w: 6, h: 4 },
    { id: "availability", x: 6, y: 4, w: 6, h: 4 },
    { id: "security-alerts", x: 0, y: 8, w: 12, h: 4 },
    { id: "map", x: 0, y: 12, w: 12, h: 19 },
    { id: "trend", x: 0, y: 31, w: 12, h: 11 },
    { id: "severity", x: 0, y: 42, w: 12, h: 11 },
    { id: "health", x: 0, y: 53, w: 12, h: 10 },
    { id: "affected-assets", x: 0, y: 63, w: 12, h: 8 },
    { id: "recent-incidents", x: 0, y: 71, w: 12, h: 10 },
    { id: "integrations", x: 0, y: 81, w: 12, h: 10 },
    { id: "ai", x: 0, y: 91, w: 12, h: 8 },
  ],
};

export function fits(widget: Widget, layout: Widget[], width: number) {
  return withinGrid(widget, width) && !layout.some(other => other.id !== widget.id && overlaps(widget, other));
}

function withinGrid(widget: Widget, width: number) {
  const size = minimum(widget.id);
  return widget.w >= size.w && widget.h >= size.h && widget.h <= 60 &&
    widget.x >= 0 && widget.y >= 0 && widget.x + widget.w <= width && widget.y + widget.h <= maxRows;
}

function overlaps(a: Widget, b: Widget) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function insertWidget(moved: Widget, layout: Widget[], width: number) {
  if (!withinGrid(moved, width)) return null;
  const next = [moved];
  const others = layout.filter(item => item.id !== moved.id).sort((a, b) => a.y - b.y || a.x - b.x);
  for (const item of others) {
    let position = item;
    for (;;) {
      const covering = next.filter(other => overlaps(position, other));
      if (!covering.length) break;
      position = { ...position, y: Math.max(...covering.map(other => other.y + other.h)) };
    }
    if (position.y + position.h > maxRows) return null;
    next.push(position);
  }
  return next;
}

export function findPlace(id: WidgetId, layout: Widget[], breakpoint: Breakpoint) {
  const large = id === "firewall" || id === "haproxy" || id === "ingress-flow" || id === "graph-neural-topology";
  const splitMap = splitMapWidgetIds.includes(id);
  const template = defaultLayout[breakpoint].find(widget => widget.id === id) ?? {
    id, x: 0, y: layout.reduce((bottom, item) => Math.max(bottom, item.y + item.h), 0),
    w: large ? columns[breakpoint] : 12,
    h: id === "ingress-flow" || id === "graph-neural-topology"
      ? 14
      : splitMap
        ? (breakpoint === "desktop" ? 16 : 18)
        : large ? 18 : 12,
  };
  if (fits(template, layout, columns[breakpoint])) return template;
  for (let y = 0; y <= maxRows - template.h; y++) {
    for (let x = 0; x <= columns[breakpoint] - template.w; x++) {
      const candidate = { ...template, x, y };
      if (fits(candidate, layout, columns[breakpoint])) return candidate;
    }
  }
  return null;
}
