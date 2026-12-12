const titles = {
  incidents: "Open incidents",
  "active-alerts": "Active alerts",
  assets: "Monitored assets",
  availability: "Availability",
  "security-alerts": "Security alerts",
  map: "Connection origins",
  trend: "Alert volume",
  severity: "Active alert severity",
  health: "Asset health",
  "affected-assets": "Top affected assets",
  "recent-incidents": "Recent incidents",
  integrations: "Integration health",
  ai: "AI usage today (UTC)",
  firewall: "OPNsense firewall",
  haproxy: "HAProxy traffic",
} as const;

export type WidgetId = keyof typeof titles;
export type Widget = { id: WidgetId; x: number; y: number; w: number; h: number };
export type DashboardLayout = { desktop: Widget[]; mobile: Widget[] };
export type Breakpoint = keyof DashboardLayout;
export const widgetTitles = titles;
export const widgetIds = Object.keys(titles) as WidgetId[];
export const columns = { desktop: 24, mobile: 12 };
export const maxRows = 300;

export function minimum(id: WidgetId) {
  if (id === "map") return { w: 6, h: 10 };
  if (widgetIds.indexOf(id) < 5) return { w: 3, h: 3 };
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
  const size = minimum(widget.id);
  return widget.w >= size.w && widget.h >= size.h && widget.h <= 60 &&
    widget.x >= 0 && widget.y >= 0 && widget.x + widget.w <= width && widget.y + widget.h <= maxRows &&
    !layout.some(other => other.id !== widget.id &&
      widget.x < other.x + other.w && widget.x + widget.w > other.x &&
      widget.y < other.y + other.h && widget.y + widget.h > other.y);
}

export function findPlace(id: WidgetId, layout: Widget[], breakpoint: Breakpoint) {
  const template = id === "firewall" || id === "haproxy"
    ? { id, x: 0, y: breakpoint === "desktop" ? 58 : 99, w: columns[breakpoint], h: 18 }
    : defaultLayout[breakpoint].find(widget => widget.id === id)!;
  if (fits(template, layout, columns[breakpoint])) return template;
  for (let y = 0; y <= maxRows - template.h; y++) {
    for (let x = 0; x <= columns[breakpoint] - template.w; x++) {
      const candidate = { ...template, x, y };
      if (fits(candidate, layout, columns[breakpoint])) return candidate;
    }
  }
  return null;
}
