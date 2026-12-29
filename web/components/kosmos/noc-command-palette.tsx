"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  Clock3,
  Compass,
  Globe2,
  Layers,
  Network,
  Route,
  Search,
  Server,
  Shield,
  ShieldAlert,
  TriangleAlert,
  UserCheck,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request, type Asset, type Incident, type Navigate, type Page, type User } from "./api";
import { canOpenNoc, nocGroups, type NocPage } from "./noc-routes";
import { canOpenSocItem, socNavGroups } from "./soc-sidebar";

type PaletteItem = {
  id: string;
  kind: "Quick Action" | "Menu" | "SOC" | "Ingress Route" | "Node" | "NetBird Peer" | "Alert" | "Asset" | "Service" | "Incident" | "CVE";
  title: string;
  subtitle: string;
  run: () => void;
};

type ServiceSummary = { service: { id: string; name: string; site: string; status: string } };

type GlobalSearchResponse = {
  query: string;
  alerts: { id: string; title: string; source: string; site: string; severity: number; ruleId?: string | null; sourceIp?: string | null; teamStatus: string }[];
  assets: { id: string; name: string; site: string; status: string; group?: string | null }[];
  incidents: { id: string; title: string; status: string; priority: number }[];
  routes: { id: string; provider: string; name: string; domains: string[]; projectGroup: string; status: string; nodeName: string }[];
  nodes: { id: string; nodeName: string; provider: string; site: string; status: string; routeCount: number; agentVersion: string }[];
  peers: { peerId: string; name: string; overlayIp: string; userEmail?: string | null; userName?: string | null; connected: boolean; os: string }[];
  vulnerabilities: { id: string; vulnerabilityId: string; package: string; version: string; severity?: string | null; baseScore?: number | null; site: string }[];
};

const RECENT_KEY = "kosmos.search.recent";
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE = /^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/;

export function NocCommandPalette({
  open,
  onClose,
  role,
  openPage,
  navigate,
}: {
  open: boolean;
  onClose: () => void;
  role: User["role"];
  openPage: (page: NocPage) => void;
  navigate: Navigate;
}) {
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [liveResults, setLiveResults] = useState<GlobalSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [recentQueries, setRecentQueries] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => {
      setQuery("");
      setSelectedIdx(0);
      setLiveResults(null);
      try {
        const saved = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
        if (Array.isArray(saved)) setRecentQueries(saved.filter(x => typeof x === "string").slice(0, 5));
      } catch {
        // Ignore malformed local storage
      }
      inputRef.current?.focus();
    });
    let active = true;
    void Promise.all([
      request<Page<Asset>>("/assets?pageSize=40").catch(() => null),
      request<ServiceSummary[]>("/operations/services").catch(() => null),
      request<Page<Incident>>("/incidents?pageSize=25").catch(() => null),
    ]).then(([a, s, i]) => {
      if (!active) return;
      if (a?.items) setAssets(a.items);
      if (Array.isArray(s)) setServices(s);
      if (i?.items) setIncidents(i.items);
    });
    return () => { active = false; };
  }, [open]);

  // Debounced live global search across backend DB (routes, nodes, NetBird peers, alerts, assets, incidents, CVEs)
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      queueMicrotask(() => {
        setLiveResults(null);
        setSearching(false);
      });
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      void request<GlobalSearchResponse>("/search?" + new URLSearchParams({ q: trimmed }))
        .then(res => { if (!cancelled) setLiveResults(res); })
        .catch(() => { if (!cancelled) setLiveResults(null); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const staticItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      { id: "main:overview", kind: "Menu", title: "Overview Dashboard", subtitle: "Main › Executive & live dashboard", run: () => navigate("overview") },
      { id: "main:soc", kind: "SOC", title: "SOC Dashboard", subtitle: "SOC › Security Operations Command Center", run: () => navigate("soc-dashboard", { soc: "1" }) },
    ];
    if (role !== "Viewer") {
      items.push(
        { id: "main:ingress", kind: "Menu", title: "Ingress Fleet & Config Audit", subtitle: "Traefik · NPM · K3s · Drift & 30-day Logs", run: () => navigate("ingress-fleet") },
        { id: "main:netbird", kind: "Menu", title: "NetBird VPN Forensics", subtitle: "Pre-NAT User → VLAN / AWS RDS Activity & Dossier", run: () => navigate("netbird-forensics") },
        { id: "main:iso", kind: "Menu", title: "ISO 27001 Compliance", subtitle: "ISO/IEC 27001:2022 Readiness & Auditor Evidence Pack", run: () => navigate("iso27001-compliance") },
        { id: "main:countries", kind: "SOC", title: "Traffic by country", subtitle: "OPNsense GeoIP analytics & IP Alias export", run: () => navigate("traffic-countries") },
      );
    }
    if (role === "Admin") {
      items.push(
        { id: "main:integrations", kind: "Menu", title: "Integrations & Agent Versions", subtitle: "Admin › Ingestion keys & agent health", run: () => navigate("integrations") },
        { id: "main:settings", kind: "Menu", title: "System Settings", subtitle: "Admin › Sites, users, notifications & audit", run: () => navigate("settings") },
      );
    }

    for (const group of socNavGroups) {
      for (const item of group.items) {
        if (!canOpenSocItem(item, role) || item.view === "soc-dashboard") continue;
        items.push({
          id: "soc:" + item.id,
          kind: "SOC",
          title: item.label,
          subtitle: `SOC › ${group.title}`,
          run: () => navigate(item.view, { ...item.query, soc: "1" }),
        });
      }
    }

    for (const group of nocGroups) {
      for (const page of group.pages) {
        if (!canOpenNoc(page, role)) continue;
        items.push({
          id: "menu:" + page.path,
          kind: "Menu",
          title: page.title,
          subtitle: `NOC › ${group.title}`,
          run: () => openPage(page),
        });
      }
    }
    for (const asset of assets) {
      items.push({
        id: "asset:" + asset.id,
        kind: "Asset",
        title: asset.name,
        subtitle: `${asset.site} · ${asset.status}`,
        run: () => navigate("asset", { id: asset.id }),
      });
    }
    for (const row of services) {
      items.push({
        id: "svc:" + row.service.id,
        kind: "Service",
        title: row.service.name,
        subtitle: `${row.service.site} · ${row.service.status}`,
        run: () => navigate("operations", { tab: "Service health", service: row.service.id }),
      });
    }
    for (const inc of incidents) {
      items.push({
        id: "inc:" + inc.id,
        kind: "Incident",
        title: inc.title,
        subtitle: `${inc.status} · Priority ${inc.priority}`,
        run: () => navigate("incident", { id: inc.id }),
      });
    }
    return items;
  }, [role, assets, services, incidents, openPage, navigate]);

  const filtered = useMemo<PaletteItem[]>(() => {
    const trimmed = query.trim();
    const canOperate = role !== "Viewer";
    const dynamic: PaletteItem[] = [];

    // 1. Instant smart-intent shortcuts based on query pattern (IP, email, domain, alert text)
    if (trimmed.length >= 2) {
      if (canOperate && (IPV4_RE.test(trimmed) || IPV6_RE.test(trimmed))) {
        dynamic.push(
          { id: "intent:ip-inv", kind: "Quick Action", title: `Investigate IP ${trimmed}`, subtitle: "Cross-correlate OPNsense, Suricata, Traefik, NetBird & Wazuh", run: () => navigate("investigation", { ip: trimmed, hours: "720" }) },
          { id: "intent:ip-nb", kind: "Quick Action", title: `NetBird VPN Activity for ${trimmed}`, subtitle: "Search 30-day Pre-NAT VPN client flows", run: () => navigate("netbird-forensics", { tab: "flows", q: trimmed }) },
          { id: "intent:ip-fw", kind: "Quick Action", title: `OPNsense Firewall Events for ${trimmed}`, subtitle: "Filter firewall / Suricata / HAProxy events", run: () => navigate("firewall", { sourceIp: trimmed, kind: "all" }) },
        );
      } else if (canOperate && EMAIL_RE.test(trimmed)) {
        dynamic.push(
          { id: "intent:email-dossier", kind: "Quick Action", title: `Open Suspect User Dossier: ${trimmed}`, subtitle: "30-day NetBird VPN forensic profile & SHA-256 report", run: () => navigate("netbird-forensics", { tab: "dossier", q: trimmed }) },
          { id: "intent:email-flows", kind: "Quick Action", title: `NetBird VPN Flows for ${trimmed}`, subtitle: "Filter internal VLAN & external AWS RDS connections", run: () => navigate("netbird-forensics", { tab: "flows", q: trimmed }) },
        );
      } else if (canOperate && DOMAIN_RE.test(trimmed)) {
        dynamic.push(
          { id: "intent:domain-routes", kind: "Quick Action", title: `Search Web Catalog for ${trimmed}`, subtitle: "Find Traefik / NPM / K3s router & TLS status", run: () => navigate("ingress-fleet", { tab: "routes", q: trimmed }) },
          { id: "intent:domain-logs", kind: "Quick Action", title: `30-Day Forensic Logs for ${trimmed}`, subtitle: "Inspect full HTTP request history & attacks", run: () => navigate("ingress-fleet", { tab: "logs" }) },
        );
      }
      dynamic.push({
        id: "intent:search-alerts",
        kind: "Quick Action",
        title: `Search alerts for "${trimmed}"`,
        subtitle: "Open Alerts filtered by query text",
        run: () => navigate("alerts", { q: trimmed }),
      });
    }

    // 2. Live server-side entity matches from GET /api/v1/search
    if (liveResults && trimmed.length >= 2) {
      for (const peer of liveResults.peers) {
        dynamic.push({
          id: "peer:" + peer.peerId,
          kind: "NetBird Peer",
          title: peer.userEmail || peer.name,
          subtitle: `${peer.overlayIp} · ${peer.name}${peer.connected ? " · Connected" : " · Offline"}`,
          run: () => navigate("netbird-forensics", { tab: "dossier", q: peer.userEmail || peer.overlayIp }),
        });
      }
      for (const r of liveResults.routes) {
        dynamic.push({
          id: "route:" + r.id,
          kind: "Ingress Route",
          title: r.domains[0] || r.name,
          subtitle: `${r.provider} · ${r.nodeName || r.projectGroup} · ${r.status}`,
          run: () => navigate("ingress-fleet", { tab: "routes", provider: r.provider }),
        });
      }
      for (const n of liveResults.nodes) {
        dynamic.push({
          id: "node:" + n.id,
          kind: "Node",
          title: n.nodeName,
          subtitle: `${n.provider} · ${n.site} · ${n.routeCount} routes · v${n.agentVersion || "—"}`,
          run: () => navigate("ingress-fleet", { tab: "fleet", provider: n.provider }),
        });
      }
      for (const a of liveResults.alerts) {
        dynamic.push({
          id: "alert:" + a.id,
          kind: "Alert",
          title: a.title,
          subtitle: `${a.source} · ${a.site}${a.ruleId ? ` · Rule ${a.ruleId}` : ""}${a.sourceIp ? ` · ${a.sourceIp}` : ""}`,
          run: () => navigate("alert", { id: a.id }),
        });
      }
      for (const v of liveResults.vulnerabilities) {
        dynamic.push({
          id: "cve:" + v.id,
          kind: "CVE",
          title: `${v.vulnerabilityId} (${v.package} ${v.version})`,
          subtitle: `${v.site} · ${v.severity || "Unknown"}${v.baseScore != null ? ` · CVSS ${v.baseScore}` : ""}`,
          run: () => navigate("soc-vulnerabilities", { q: v.vulnerabilityId, soc: "1" }),
        });
      }
    }

    // 3. Static menus + cached assets/services/incidents
    const terms = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    const matchedStatic = !terms.length
      ? staticItems.slice(0, 20)
      : staticItems.filter(item => {
          const hay = `${item.title} ${item.subtitle} ${item.kind}`.toLowerCase();
          return terms.every(t => hay.includes(t));
        });

    const seen = new Set<string>();
    const combined: PaletteItem[] = [];
    for (const item of [...dynamic, ...matchedStatic]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      combined.push(item);
      if (combined.length >= 28) break;
    }
    return combined;
  }, [query, role, liveResults, staticItems, navigate]);

  const safeIdx = filtered.length ? Math.min(selectedIdx, filtered.length - 1) : 0;

  if (!open) return null;

  function choose(item: PaletteItem) {
    const trimmed = query.trim();
    if (trimmed.length >= 2) {
      const next = [trimmed, ...recentQueries.filter(x => x !== trimmed)].slice(0, 5);
      try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    }
    onClose();
    item.run();
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIdx(i => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIdx(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (event.key === "Enter" && filtered[safeIdx]) {
      event.preventDefault();
      choose(filtered[safeIdx]);
    }
  }

  const iconFor = (kind: PaletteItem["kind"]) => {
    switch (kind) {
      case "Quick Action": return <Search size={14} aria-hidden="true" />;
      case "SOC": return <Shield size={14} aria-hidden="true" />;
      case "Ingress Route": return <Route size={14} aria-hidden="true" />;
      case "Node": return <Network size={14} aria-hidden="true" />;
      case "NetBird Peer": return <UserCheck size={14} aria-hidden="true" />;
      case "Alert": return <Bell size={14} aria-hidden="true" />;
      case "CVE": return <ShieldAlert size={14} aria-hidden="true" />;
      case "Asset": return <Server size={14} aria-hidden="true" />;
      case "Service": return <Layers size={14} aria-hidden="true" />;
      case "Incident": return <TriangleAlert size={14} aria-hidden="true" />;
      default: return <Compass size={14} aria-hidden="true" />;
    }
  };

  return (
    <div className="noc-palette-backdrop" onClick={onClose}>
      <div
        className="noc-palette noc-palette-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Quick navigation"
        onClick={e => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="noc-palette-head">
          <Search size={16} aria-hidden="true" />
          <Input
            ref={inputRef}
            type="search"
            aria-label="Jump to NOC menu, asset, service, or incident"
            placeholder="Search IPs, domains, NetBird users, alerts, CVEs, or jump to any NOC/SOC page…"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
          />
          {searching && <span className="muted" style={{ fontSize: ".72rem", whiteSpace: "nowrap" }}>Searching…</span>}
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Close quick navigation" onClick={onClose}>
            <X size={15} />
          </Button>
        </div>

        {!query.trim() && recentQueries.length > 0 && (
          <div className="palette-recent-strip">
            <span className="muted"><Clock3 size={12} aria-hidden="true" /> Recent:</span>
            {recentQueries.map(q => (
              <button key={q} type="button" className="palette-recent-chip" onClick={() => setQuery(q)}>
                {q}
              </button>
            ))}
          </div>
        )}

        <div className="noc-palette-list" role="listbox" aria-label="Navigation results">
          {!filtered.length ? (
            <p className="muted noc-palette-empty">No matching menus, IPs, domains, users, alerts, or assets.</p>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === safeIdx}
                className={`noc-palette-item${idx === safeIdx ? " is-active" : ""}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => choose(item)}
              >
                <span className="noc-palette-icon">{iconFor(item.kind)}</span>
                <span className="noc-palette-text">
                  <strong>{item.title}</strong>
                  <small>{item.subtitle}</small>
                </span>
                <span className="noc-palette-kind" data-kind={item.kind.toLowerCase().replace(/\s+/g, "-")}>{item.kind}</span>
              </button>
            ))
          )}
        </div>
        <div className="noc-palette-foot">
          <span><kbd>↑</kbd> <kbd>↓</kbd> navigate · <kbd>Enter</kbd> open · <kbd>Esc</kbd> close</span>
          <span className="muted"><Globe2 size={11} style={{ display: "inline", verticalAlign: "-1px" }} /> Global Search + NOC/SOC Jump</span>
        </div>
      </div>
    </div>
  );
}
