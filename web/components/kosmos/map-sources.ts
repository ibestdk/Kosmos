export type MapSource = "wazuh" | "opnsense" | "haproxy" | "suricata" | "sign-ins" | "other";

export type SplitMapWidgetId =
  | "map-wazuh"
  | "map-opnsense"
  | "map-haproxy"
  | "map-suricata"
  | "map-sign-ins"
  | "map-other";

export type MapSourceMeta = {
  id: MapSource;
  widgetId: SplitMapWidgetId;
  title: string;
  label: string;
  noun: string;
  badge: string;
  tone: string;
  role: "viewer" | "operate" | "admin";
};

export const MAP_SOURCES: Record<MapSource, MapSourceMeta> = {
  wazuh: {
    id: "wazuh",
    widgetId: "map-wazuh",
    title: "Wazuh connection map",
    label: "Wazuh",
    noun: "Wazuh alert groups",
    badge: "Wazuh SIEM",
    tone: "wazuh",
    role: "viewer",
  },
  opnsense: {
    id: "opnsense",
    widgetId: "map-opnsense",
    title: "OPNsense connection map",
    label: "OPNsense",
    noun: "inbound firewall records",
    badge: "OPNsense Firewall",
    tone: "opnsense",
    role: "operate",
  },
  haproxy: {
    id: "haproxy",
    widgetId: "map-haproxy",
    title: "HAProxy connection map",
    label: "HAProxy",
    noun: "HAProxy edge requests",
    badge: "HAProxy / LB",
    tone: "haproxy",
    role: "operate",
  },
  suricata: {
    id: "suricata",
    widgetId: "map-suricata",
    title: "Suricata IDS connection map",
    label: "Suricata",
    noun: "Suricata IDS alerts",
    badge: "Suricata IDS",
    tone: "suricata",
    role: "operate",
  },
  "sign-ins": {
    id: "sign-ins",
    widgetId: "map-sign-ins",
    title: "Sign-in origins map",
    label: "Sign-ins",
    noun: "sign-in attempts",
    badge: "Authentication",
    tone: "signins",
    role: "admin",
  },
  other: {
    id: "other",
    widgetId: "map-other",
    title: "Other sources connection map",
    label: "Other",
    noun: "other integration events",
    badge: "Traefik · NPM · Zabbix · Other",
    tone: "other",
    role: "viewer",
  },
};

export const SPLIT_MAP_WIDGET_IDS: SplitMapWidgetId[] = [
  "map-wazuh",
  "map-opnsense",
  "map-haproxy",
  "map-suricata",
  "map-sign-ins",
  "map-other",
];

export function mapSourceAccess(source: MapSource, operate: boolean, admin: boolean) {
  const role = MAP_SOURCES[source].role;
  if (role === "admin") return admin;
  if (role === "operate") return operate;
  return true;
}

export function splitMapWidgetAccess(id: SplitMapWidgetId, operate: boolean, admin: boolean) {
  const entry = Object.values(MAP_SOURCES).find(item => item.widgetId === id);
  return entry ? mapSourceAccess(entry.id, operate, admin) : false;
}
