import type { Query, User } from "./api";

type Destination = { view: string; query?: Query; access?: "operate" | "admin" };
const catalog: Record<string, Destination> = {
  "Overview": { view: "overview" },
  "NOC Dashboard": { view: "overview" },
  "TV / Wallboard Mode": { view: "overview" },
  "Custom Dashboard": { view: "overview" },
  "Active Alerts": { view: "alerts", query: { status: "Active" } },
  "Event History": { view: "alerts" },
  "Alert Correlation": { view: "operations", query: { tab: "Triage" } },
  "Suppressed Alerts": { view: "alerts", query: { team: "Suppressed" } },
  "Alert Rules": { view: "settings", query: { tab: "network-rules" }, access: "admin" },
  "All Incidents": { view: "incidents" },
  "My Incidents": { view: "incidents", query: { mine: "true" } },
  "Major Incidents": { view: "incidents", query: { minPriority: "3" } },
  "Root Cause Analysis": { view: "incidents", query: { mode: "rca" } },
  "Post-Incident Review": { view: "incidents", query: { status: "Closed" } },
  "Incident Reports": { view: "incidents", query: { mode: "reports" } },
  "Incident Timeline": { view: "incidents", query: { mode: "timeline" } },
  "Network Overview": { view: "noc-network", query: { section: "overview" } },
  "Network Topology": { view: "noc-network", query: { section: "topology" } },
  "Network Devices": { view: "noc" },
  "Interfaces & Ports": { view: "noc-network", query: { section: "interfaces" } },
  "Bandwidth & Traffic": { view: "noc", query: { metricsView: "traffic" } },
  "Latency & Packet Loss": { view: "latency-packet-loss" },
  "WAN & ISP": { view: "noc-network", query: { section: "wan" } },
  "Firewall & Gateway": { view: "firewall", access: "operate" },
  "VPN Monitoring": { view: "noc-network", query: { section: "vpn" }, access: "operate" },
  "VLAN & IPAM": { view: "noc-network", query: { section: "ipam" } },
  "Physical Servers": { view: "noc-infra", query: { section: "physical" } },
  "Hardware Health": { view: "noc", query: { metricsView: "hardware" } },
  "Virtualization": { view: "noc-infra", query: { section: "virtualization" } },
  "Virtual Machines": { view: "noc-infra", query: { section: "vms" } },
  "Operating Systems": { view: "noc-infra", query: { section: "os" } },
  "Storage & Ceph": { view: "noc-infra", query: { section: "storage" } },
  "Power & Environment": { view: "noc-infra", query: { section: "power" } },
  "Cluster Overview": { view: "noc-containers", query: { section: "clusters" } },
  "Nodes": { view: "noc-containers", query: { section: "nodes" } },
  "Namespaces": { view: "noc-containers", query: { section: "namespaces" } },
  "Workloads & Pods": { view: "noc-containers", query: { section: "workloads" } },
  "Ingress & Services": { view: "noc-containers", query: { section: "ingress" } },
  "Persistent Volumes": { view: "noc-containers", query: { section: "volumes" } },
  "Service Overview": { view: "operations", query: { tab: "Service health" } },
  "Website Monitoring": { view: "operations", query: { tab: "Service health", display: "uptime" }, access: "operate" },
  "API Monitoring": { view: "operations", query: { tab: "Service health", display: "uptime" }, access: "operate" },
  "Database Monitoring": { view: "noc-services", query: { section: "database" }, access: "operate" },
  "DNS Monitoring": { view: "noc-services", query: { section: "dns" } },
  "SSL Certificates": { view: "operations", query: { tab: "Service health", display: "uptime" }, access: "operate" },
  "Load Balancers": { view: "firewall", query: { kind: "HAProxy" }, access: "operate" },
  "Service Dependency Map": { view: "service-dependency-map" },
  "Backup Overview": { view: "noc-backup", query: { section: "overview" }, access: "operate" },
  "Backup Jobs": { view: "noc-backup", query: { section: "jobs" }, access: "operate" },
  "Backup History": { view: "noc-backup", query: { section: "history" }, access: "operate" },
  "Replication Status": { view: "noc-backup", query: { section: "replication" }, access: "operate" },
  "Restore Verification": { view: "noc-backup", query: { section: "restore" }, access: "operate" },
  "Disaster Recovery": { view: "noc-backup", query: { section: "dr" }, access: "operate" },
  "Log Explorer": { view: "noc-logs", query: { section: "explorer" }, access: "operate" },
  "System Logs": { view: "noc-logs", query: { section: "system" }, access: "operate" },
  "Network Logs": { view: "firewall", access: "operate" },
  "Application Logs": { view: "noc-logs", query: { section: "application" }, access: "operate" },
  "Saved Queries": { view: "noc-logs", query: { section: "saved" }, access: "operate" },
  "Asset Inventory": { view: "noc" },
  "Sites & Locations": { view: "sites", access: "admin" },
  "Rack Management": { view: "noc-assets", query: { section: "rack" } },
  "Warranty & Lifecycle": { view: "noc-assets", query: { section: "warranty" } },
  "Software Licenses": { view: "noc-assets", query: { section: "license" } },
  "Maintenance Calendar": { view: "noc-ops", query: { section: "maintenance" } },
  "Change Management": { view: "noc-ops", query: { section: "change" } },
  "Scheduled Tasks": { view: "noc-ops", query: { section: "scheduled" } },
  "Daily Checklist": { view: "shift-handover" },
  "Shift Handover": { view: "shift-handover" },
  "Operation Records": { view: "noc-ops", query: { section: "records" }, access: "operate" },
  "Workflows": { view: "noc-automation", query: { section: "workflows" }, access: "operate" },
  "Execution History": { view: "noc-automation", query: { section: "history" }, access: "operate" },
  "Auto Remediation": { view: "noc-automation", query: { section: "remediation" }, access: "operate" },
  "Approval Requests": { view: "noc-automation", query: { section: "approvals" }, access: "operate" },
  "AI Overview": { view: "noc-ai", query: { section: "overview" } },
  "Alert Analysis": { view: "noc-ai", query: { section: "alerts" } },
  "Incident Summary": { view: "noc-ai", query: { section: "summary" } },
  "Root Cause Suggestions": { view: "noc-ai", query: { section: "rca" } },
  "Anomaly Detection": { view: "noc-ai", query: { section: "anomaly" } },
  "Capacity Prediction": { view: "noc-ai", query: { section: "capacity" } },
  "Availability & Uptime": { view: "operations", query: { tab: "Service health" } },
  "SLA / SLO": { view: "noc-reports", query: { section: "slo" } },
  "Performance Reports": { view: "noc-reports", query: { section: "performance" } },
  "Capacity Planning": { view: "noc-reports", query: { section: "capacity" } },
  "Scheduled Reports": { view: "noc-reports", query: { section: "scheduled" }, access: "operate" },
  "Runbooks": { view: "runbooks" },
  "SOP": { view: "noc-knowledge", query: { section: "sop" } },
  "Troubleshooting Guides": { view: "noc-knowledge", query: { section: "troubleshooting" } },
  "Known Issues": { view: "noc-knowledge", query: { section: "known" } },
  "Contacts & Escalation": { view: "operations", query: { tab: "On call" } },
  "Data Sources": { view: "integrations", access: "admin" },
  "API Management": { view: "noc-integrations", query: { section: "api" }, access: "admin" },
  "Webhooks": { view: "noc-integrations", query: { section: "webhooks" }, access: "admin" },
  "Notification Channels": { view: "settings", query: { tab: "notifications" }, access: "admin" },
  "Integration Health": { view: "operations", query: { tab: "Pipeline health" }, access: "operate" },
  "Users & Teams": { view: "settings", query: { tab: "users" }, access: "admin" },
  "Roles & Permissions": { view: "noc-integrations", query: { section: "rbac" }, access: "admin" },
  "On-Call Schedule": { view: "operations", query: { tab: "On call" } },
  "Escalation Policies": { view: "operations", query: { tab: "On call" } },
  "Audit Logs": { view: "settings", query: { tab: "audit" }, access: "admin" },
  "System Health": { view: "operations", query: { tab: "Pipeline health" }, access: "operate" },
  "System Settings": { view: "settings", query: { tab: "system" }, access: "admin" },
};

const structure = [
  ["Dashboard", "Overview", "NOC Dashboard", "TV / Wallboard Mode", "Custom Dashboard"],
  ["Events & Alerts", "Active Alerts", "Event History", "Alert Correlation", "Suppressed Alerts", "Alert Rules"],
  ["Incident Management", "All Incidents", "My Incidents", "Major Incidents", "Incident Timeline", "Root Cause Analysis", "Post-Incident Review"],
  ["Network", "Network Overview", "Network Topology", "Network Devices", "Interfaces & Ports", "Bandwidth & Traffic", "Latency & Packet Loss", "WAN & ISP", "Firewall & Gateway", "VPN Monitoring", "VLAN & IPAM"],
  ["Infrastructure", "Physical Servers", "Hardware Health", "Virtualization", "Virtual Machines", "Operating Systems", "Storage & Ceph", "Power & Environment"],
  ["Containers", "Cluster Overview", "Nodes", "Namespaces", "Workloads & Pods", "Ingress & Services", "Persistent Volumes"],
  ["Services", "Service Overview", "Website Monitoring", "API Monitoring", "Database Monitoring", "DNS Monitoring", "SSL Certificates", "Load Balancers", "Service Dependency Map"],
  ["Backup & Recovery", "Backup Overview", "Backup Jobs", "Backup History", "Replication Status", "Restore Verification", "Disaster Recovery"],
  ["Logs", "Log Explorer", "System Logs", "Network Logs", "Application Logs", "Saved Queries"],
  ["Asset Management", "Asset Inventory", "Sites & Locations", "Rack Management", "Warranty & Lifecycle", "Software Licenses"],
  ["Operations", "Maintenance Calendar", "Change Management", "Scheduled Tasks", "Daily Checklist", "Shift Handover", "Operation Records"],
  ["Automation", "Workflows", "Execution History", "Auto Remediation", "Approval Requests"],
  ["AI Assistant", "AI Overview", "Alert Analysis", "Incident Summary", "Root Cause Suggestions", "Anomaly Detection", "Capacity Prediction"],
  ["Reports & Analytics", "Availability & Uptime", "SLA / SLO", "Incident Reports", "Performance Reports", "Capacity Planning", "Scheduled Reports"],
  ["Knowledge Base", "Runbooks", "SOP", "Troubleshooting Guides", "Known Issues", "Contacts & Escalation"],
  ["Integrations", "Data Sources", "API Management", "Webhooks", "Notification Channels", "Integration Health"],
  ["Administration", "Users & Teams", "Roles & Permissions", "On-Call Schedule", "Escalation Policies", "Audit Logs", "System Health", "System Settings"],
] as const;

const slug = (label: string) => label.toLowerCase().replaceAll("&", "and").replace(/[^a-z0-9]+/g, "-").replace(/-$/, "");
export type NocPage = { title: string; path: string; destination?: Destination };
export const nocGroups = structure.map(([title, ...items]) => ({
  title, pages: items.map((item): NocPage => ({
    title: item, path: item === "Overview" ? "/noc" : "/noc/" + slug(title) + "/" + slug(item), destination: catalog[item],
  })),
}));
export const nocPages = nocGroups.flatMap(group => group.pages);
export const nocHome = nocPages[0];
export const nocDevices = nocPages.find(page => page.title === "Network Devices")!;
export const canOpenNoc = (page: NocPage, role: User["role"]) =>
  page.destination?.access === "admin" ? role === "Admin" : page.destination?.access !== "operate" || role !== "Viewer";

export const nocDetail: Record<string, string> = { alert: "alerts", incident: "incidents", asset: "noc" };

export function nocTarget(current: NocPage, view: string, query: Query) {
  const matches = (page: NocPage) => {
    const dest = page.destination;
    return dest?.view === view
      && Object.entries(dest.query ?? {}).every(([key, value]) =>
        key === "display" ? query[key] === value : (query[key] == null || query[key] === value))
      && (query.tab == null || query.tab === dest.query?.tab);
  };
  if (query.display && current.destination?.query?.display === query.display && matches(current)) return current;
  if (query.display) {
    const displayMatch = nocPages.find(page => matches(page) && page.destination?.query?.display === query.display && page.title === "SSL Certificates")
      ?? nocPages.find(page => matches(page) && page.destination?.query?.display === query.display);
    if (displayMatch) return displayMatch;
  }
  if (matches(current) || nocDetail[view] === current.destination?.view && view in nocDetail) return current;
  if (view === "asset") return nocDevices;
  if (view === "alert") return nocPages.find(page => page.title === "Event History");
  if (view === "incident") return nocPages.find(page => page.title === "All Incidents");
  if (view === "noc") return nocDevices;
  const exact = nocPages.find(page => matches(page) &&
    Object.entries(query).some(([key, value]) => value && page.destination?.query?.[key] === value));
  return exact ?? nocPages.find(page => matches(page) && (view === "operations" || !page.destination?.query));
}
