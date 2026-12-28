import type { Query } from "./api";

const alertFields: Record<string, string> = {
  q: "Search", site: "Site", severity: "Severity", status: "Source status", team: "Team status",
  agent: "Agent", rule: "Rule", hours: "Hours", sort: "Sort", page: "Page",
};
const networkFields: Record<string, string> = {
  hours: "Hours", firewall: "Firewall", sourceIp: "Source IP", destinationIp: "Destination IP", port: "Port",
  action: "Action", protocol: "Protocol", interface: "Interface", direction: "Direction", rule: "Rule",
  signature: "Signature", rangeFrom: "From", rangeUntil: "Until", until: "Window anchor",
  before: "Cursor timestamp", beforeId: "Cursor ID",
};

export function eventFilterLabels(network: boolean) {
  return network ? networkFields : alertFields;
}

export function eventFilters(query: Query, network: boolean): Query {
  return Object.fromEntries(Object.keys(eventFilterLabels(network)).flatMap(key => {
    const value = query[key];
    return value && value.length <= 512 ? [[key, value]] : [];
  }));
}
