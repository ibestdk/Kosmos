"use client";

import { useState } from "react";
import {
  ChevronDown,
  FileCheck2,
  Flame,
  List,
  MoveLeft,
  Radar,
  Search,
  Shield,
  ShieldAlert,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { searchString, useRead, type Navigate, type Query, type User } from "./api";

export type SocNavItem = {
  id: string;
  label: string;
  view: string;
  query?: Query;
  access?: "operate" | "admin";
  badgeKey?: "wazuh" | "incidents";
};

export type SocNavGroup = {
  title: string;
  icon: "overview" | "detect" | "threat" | "respond" | "audit";
  items: SocNavItem[];
};

export const SOC_VIEWS = new Set([
  "soc-dashboard",
  "soc",
  "soc-event-search",
  "soc-detections",
  "soc-vulnerabilities",
  "soc-incident-analysis",
  "soc-incident-review",
  "soc-incident-reports",
]);

export const socNavGroups: SocNavGroup[] = [
  {
    title: "Command Center",
    icon: "overview",
    items: [
      { id: "soc-dashboard", label: "SOC Dashboard", view: "soc-dashboard" },
    ],
  },
  {
    title: "Detection & Telemetry",
    icon: "detect",
    items: [
      { id: "wazuh-alerts", label: "Wazuh alerts", view: "soc", badgeKey: "wazuh" },
      { id: "event-search", label: "Event Search", view: "soc-event-search" },
      { id: "observed-detections", label: "Observed Detections", view: "soc-detections" },
      { id: "opnsense-fw", label: "OPNsense firewall events", view: "firewall", query: { kind: "Firewall" }, access: "operate" },
      { id: "suricata", label: "Suricata evidence", view: "firewall", query: { kind: "Suricata" }, access: "operate" },
      { id: "ingress-attacks", label: "Ingress Attack Logs", view: "ingress-fleet", query: { tab: "logs" }, access: "operate" },
    ],
  },
  {
    title: "Threat & Forensics",
    icon: "threat",
    items: [
      { id: "threat-intel", label: "Threat Intelligence & IOC", view: "threat-intelligence", access: "operate" },
      { id: "vuln-mgmt", label: "Vulnerability Management", view: "soc-vulnerabilities", access: "operate" },
      { id: "ip-investigation", label: "IP Investigation", view: "investigation", access: "operate" },
      { id: "netbird-forensics", label: "NetBird VPN Forensics", view: "netbird-forensics", access: "operate" },
      { id: "traffic-countries", label: "Traffic by country", view: "traffic-countries", access: "operate" },
    ],
  },
  {
    title: "Incident Response",
    icon: "respond",
    items: [
      { id: "incident-queue", label: "Incident queue", view: "incidents", badgeKey: "incidents" },
      { id: "triage", label: "Alert correlation & triage", view: "operations", query: { tab: "Triage" } },
      { id: "rca", label: "Root Cause & AI Analysis", view: "soc-incident-analysis" },
      { id: "pir", label: "Post-Incident Review", view: "soc-incident-review" },
      { id: "reports", label: "Incident Reports", view: "soc-incident-reports" },
    ],
  },
  {
    title: "Compliance & Audit",
    icon: "audit",
    items: [
      { id: "iso27001", label: "ISO 27001 Compliance", view: "iso27001-compliance", access: "operate" },
      { id: "login-audit", label: "Login audit", view: "settings", query: { tab: "auth" }, access: "admin" },
      { id: "activity-audit", label: "Activity audit", view: "settings", query: { tab: "audit" }, access: "admin" },
      { id: "sec-integrations", label: "Security integrations", view: "integrations", access: "admin" },
    ],
  },
];

const timeScopedViews = new Set(["soc", "soc-event-search", "soc-detections", "threat-intelligence", "investigation", "firewall"]);

export function canOpenSocItem(item: SocNavItem, role: User["role"]): boolean {
  if (!item.access) return true;
  if (role === "Admin") return true;
  return item.access === "operate" && role === "Operator";
}

function GroupIcon({ kind }: { kind: SocNavGroup["icon"] }) {
  switch (kind) {
    case "overview": return <Shield size={15} aria-hidden="true" />;
    case "detect": return <Radar size={15} aria-hidden="true" />;
    case "threat": return <ShieldAlert size={15} aria-hidden="true" />;
    case "respond": return <Flame size={15} aria-hidden="true" />;
    case "audit": return <FileCheck2 size={15} aria-hidden="true" />;
  }
}

export function SocSidebar({
  activeView,
  activeQuery,
  role,
  hours,
  revision = 0,
  navigate,
  exit,
  expand,
}: {
  activeView: string;
  activeQuery: Query;
  role: User["role"];
  hours: string;
  revision?: number;
  navigate: Navigate;
  exit: () => void;
  expand: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const wazuhCount = useRead<{ total: number }>("/alerts?" + searchString({ hours, team: "New", source: "wazuh" }), revision);
  const incCount = useRead<{ total: number }>("/incidents?status=Open", revision);

  const normalizedFilter = filter.trim().toLowerCase();

  function isActive(item: SocNavItem): boolean {
    if (item.view !== activeView) return false;
    if (!item.query) return true;
    return Object.entries(item.query).every(([k, v]) => activeQuery[k] === v);
  }

  function openItem(item: SocNavItem) {
    navigate(item.view, {
      ...item.query,
      ...(timeScopedViews.has(item.view) ? { hours } : {}),
      soc: "1",
    });
  }

  return (
    <nav className="noc-navigation soc-navigation" aria-label="SOC navigation">
      <Button variant="ghost" className="nav-link noc-back" title="Main menu" aria-label="Main menu" onClick={exit}>
        <MoveLeft /><span>Main menu</span>
      </Button>
      <Button variant="ghost" className="nav-link noc-expand" aria-label="Open SOC sections" onClick={expand}>
        <List />
      </Button>
      <div className="noc-groups">
        <div className="noc-sidebar-search">
          <Search size={13} aria-hidden="true" />
          <Input
            type="search"
            aria-label="Filter SOC menus"
            placeholder="Filter SOC menus…"
            value={filter}
            onChange={e => setFilter(e.target.value)}
          />
          {filter && (
            <button type="button" className="noc-pin-btn is-pinned" aria-label="Clear SOC filter" onClick={() => setFilter("")}>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>

        {socNavGroups.map(group => {
          const allowed = group.items.filter(item => canOpenSocItem(item, role));
          const items = normalizedFilter
            ? allowed.filter(item =>
                item.label.toLowerCase().includes(normalizedFilter)
                || group.title.toLowerCase().includes(normalizedFilter))
            : allowed;
          if (!items.length) return null;
          const isOpen = normalizedFilter ? true : !collapsedGroups[group.title];
          return (
            <details key={group.title} open={isOpen}>
              <summary
                onClick={e => {
                  e.preventDefault();
                  if (normalizedFilter) return;
                  setCollapsedGroups(prev => ({ ...prev, [group.title]: isOpen }));
                }}
              >
                <GroupIcon kind={group.icon} />
                <span>{group.title}</span>
                <ChevronDown size={14} aria-hidden="true" />
              </summary>
              {items.map(item => {
                const badge = item.badgeKey === "wazuh"
                  ? wazuhCount.value?.total
                  : item.badgeKey === "incidents"
                    ? incCount.value?.total
                    : undefined;
                return (
                  <div key={item.id} className="noc-menu-row">
                    <button
                      type="button"
                      className="noc-menu-item soc-menu-btn"
                      aria-current={isActive(item) ? "page" : undefined}
                      onClick={() => openItem(item)}
                    >
                      <span>{item.label}</span>
                    </button>
                    {badge != null && badge > 0 && (
                      <span className="noc-menu-badge" aria-hidden="true">
                        {badge > 99 ? "99+" : badge}
                      </span>
                    )}
                  </div>
                );
              })}
            </details>
          );
        })}
      </div>
    </nav>
  );
}
