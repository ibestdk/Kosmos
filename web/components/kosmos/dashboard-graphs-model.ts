export const WELL_KNOWN_PORTS: Record<number, string> = {
  20: "FTP-Data",
  21: "FTP",
  22: "SSH",
  23: "Telnet",
  25: "SMTP",
  53: "DNS",
  67: "DHCP",
  68: "DHCP",
  80: "HTTP",
  110: "POP3",
  123: "NTP",
  135: "RPC",
  137: "NetBIOS",
  138: "NetBIOS",
  139: "SMB",
  143: "IMAP",
  161: "SNMP",
  162: "SNMP-Trap",
  389: "LDAP",
  443: "HTTPS",
  445: "SMB",
  465: "SMTPS",
  500: "IKE/IPsec",
  514: "Syslog",
  587: "Submission",
  636: "LDAPS",
  993: "IMAPS",
  995: "POP3S",
  1194: "OpenVPN",
  1433: "MSSQL",
  1514: "Wazuh",
  1515: "Wazuh-Reg",
  1883: "MQTT",
  2022: "SSH-Alt",
  3000: "Web-App",
  3306: "MySQL",
  3389: "RDP",
  4500: "IPsec-NAT",
  5060: "SIP",
  5353: "mDNS",
  5355: "LLMNR",
  5432: "PostgreSQL",
  5678: "MNDP",
  5900: "VNC",
  6379: "Redis",
  6443: "Kubernetes",
  8080: "HTTP-Alt",
  8443: "HTTPS-Alt",
  9090: "Prometheus",
  9200: "OpenSearch",
  10050: "Zabbix-Agent",
  10051: "Zabbix-Server",
  17500: "Dropbox-LAN",
  21027: "Syncthing",
  51820: "WireGuard",
};

export function wellKnownPortService(port: number): string | null {
  return WELL_KNOWN_PORTS[port] ?? null;
}

export function computeBarPct(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0 || value <= 0) return 0;
  return Math.max(4, Math.min(100, (value / max) * 100));
}

export const GRAPH_WIDGET_IDS = [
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
] as const;

export type GraphWidgetId = (typeof GRAPH_WIDGET_IDS)[number];

export function graphWidgetAccess(id: GraphWidgetId, operate: boolean): boolean {
  if (id === "graph-area-traffic") return operate;
  return true;
}

export type PieSliceInput = { label: string; value: number; color: string };
export type PieSliceArc = {
  label: string;
  value: number;
  pct: number;
  color: string;
  path: string;
  startAngle: number;
  endAngle: number;
};

export function buildDonutSlices(
  slices: PieSliceInput[],
  cx: number,
  cy: number,
  outerRadius: number,
  innerRadius: number,
): PieSliceArc[] {
  const positive = slices.filter(s => s.value > 0);
  const total = positive.reduce((sum, s) => sum + s.value, 0);
  if (total <= 0) return [];

  let cursor = -Math.PI / 2;
  return positive.map(slice => {
    const share = slice.value / total;
    const sweep = share >= 0.9999 ? Math.PI * 1.9998 : share * Math.PI * 2;
    const startAngle = cursor;
    const endAngle = cursor + sweep;
    cursor = endAngle;

    const largeArc = sweep > Math.PI ? 1 : 0;
    const ox1 = cx + outerRadius * Math.cos(startAngle);
    const oy1 = cy + outerRadius * Math.sin(startAngle);
    const ox2 = cx + outerRadius * Math.cos(endAngle);
    const oy2 = cy + outerRadius * Math.sin(endAngle);
    const ix1 = cx + innerRadius * Math.cos(endAngle);
    const iy1 = cy + innerRadius * Math.sin(endAngle);
    const ix2 = cx + innerRadius * Math.cos(startAngle);
    const iy2 = cy + innerRadius * Math.sin(startAngle);

    const path = [
      `M ${ox1.toFixed(2)} ${oy1.toFixed(2)}`,
      `A ${outerRadius} ${outerRadius} 0 ${largeArc} 1 ${ox2.toFixed(2)} ${oy2.toFixed(2)}`,
      `L ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
      `A ${innerRadius} ${innerRadius} 0 ${largeArc} 0 ${ix2.toFixed(2)} ${iy2.toFixed(2)}`,
      "Z",
    ].join(" ");

    return {
      label: slice.label,
      value: slice.value,
      pct: Math.round(share * 1000) / 10,
      color: slice.color,
      path,
      startAngle,
      endAngle,
    };
  });
}

export type RadarAxisPoint = {
  label: string;
  score: number;
  x: number;
  y: number;
  labelX: number;
  labelY: number;
  axisX: number;
  axisY: number;
};

export function buildRadarGeometry(
  axes: { label: string; score: number }[],
  cx: number,
  cy: number,
  radius: number,
): { points: RadarAxisPoint[]; polygonPoints: string; rings: string[] } {
  const count = Math.max(3, axes.length);
  const points: RadarAxisPoint[] = axes.map((axis, idx) => {
    const angle = -Math.PI / 2 + (idx / count) * Math.PI * 2;
    const clamped = Math.max(0, Math.min(100, axis.score)) / 100;
    const r = radius * clamped;
    return {
      label: axis.label,
      score: Math.round(axis.score),
      x: cx + r * Math.cos(angle),
      y: cy + r * Math.sin(angle),
      axisX: cx + radius * Math.cos(angle),
      axisY: cy + radius * Math.sin(angle),
      labelX: cx + (radius + 22) * Math.cos(angle),
      labelY: cy + (radius + 18) * Math.sin(angle),
    };
  });

  const polygonPoints = points.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const rings = [0.25, 0.5, 0.75, 1].map(ratio =>
    Array.from({ length: count }, (_, idx) => {
      const angle = -Math.PI / 2 + (idx / count) * Math.PI * 2;
      return `${(cx + radius * ratio * Math.cos(angle)).toFixed(1)},${(cy + radius * ratio * Math.sin(angle)).toFixed(1)}`;
    }).join(" "),
  );

  return { points, polygonPoints, rings };
}

export type TreemapItem = { id: string; label: string; category: string; value: number };
export type TreemapRect = TreemapItem & { x: number; y: number; w: number; h: number; share: number };

export function buildTreemapRects(items: TreemapItem[], width: number, height: number): TreemapRect[] {
  const sorted = items.filter(i => i.value > 0).sort((a, b) => b.value - a.value).slice(0, 12);
  const total = sorted.reduce((sum, i) => sum + i.value, 0);
  if (total <= 0 || width <= 0 || height <= 0) return [];

  const result: TreemapRect[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let remaining = total;

  // Binary slice-and-dice split along the longer dimension for clean aspect ratios.
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    const ratio = remaining > 0 ? item.value / remaining : 0;
    const isLast = i === sorted.length - 1;
    if (w >= h) {
      const sliceW = isLast ? w : Math.max(24, w * ratio);
      const clampedW = Math.min(w, sliceW);
      result.push({ ...item, x, y, w: clampedW, h, share: (item.value / total) * 100 });
      x += clampedW;
      w = Math.max(0, w - clampedW);
    } else {
      const sliceH = isLast ? h : Math.max(22, h * ratio);
      const clampedH = Math.min(h, sliceH);
      result.push({ ...item, x, y, w, h: clampedH, share: (item.value / total) * 100 });
      y += clampedH;
      h = Math.max(0, h - clampedH);
    }
    remaining -= item.value;
  }

  return result;
}

export function buildGaugeArcPath(cx: number, cy: number, radius: number, pct: number): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const startAngle = Math.PI;
  const endAngle = Math.PI + (clamped / 100) * Math.PI;
  const x1 = cx + radius * Math.cos(startAngle);
  const y1 = cy + radius * Math.sin(startAngle);
  const x2 = cx + radius * Math.cos(endAngle);
  const y2 = cy + radius * Math.sin(endAngle);
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${radius} ${radius} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}
