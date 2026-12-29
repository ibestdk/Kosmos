"use client";

import { useCallback, useEffect, useRef, useState, useTransition, type CSSProperties, type FormEvent } from "react";
import { Activity, Bell, ChevronDown, Clock3, Globe2, LayoutDashboard, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, RadioTower, Pause, Play, Plug, RefreshCw, Search, ShieldCheck,
  Server, Settings, Shield, Sun, TriangleAlert, X } from "lucide-react";
import { HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, request, type Query, type User } from "./api";
import { State } from "./shared";
import { ConsoleErrorBoundary } from "./error-boundary";
import { BootstrapForm } from "./setup";
import { OperationsDesk } from "./operations";
import { ToastViewport } from "./toast";
import { Overview } from "./overview";
import { AlertDetail, AlertList, AssetDetail, AssetList, IncidentDetail, Incidents } from "./views";
import { Integrations, SettingsView, SitesPanel } from "./admin";
import { IpInvestigation } from "./investigation";
import { TrafficCountries } from "./traffic-countries";
import { TrafficTraceView } from "./traffic-trace";
import { IngressFleetView } from "./ingress-fleet";
import { NetBirdForensicsView } from "./netbird-forensics";
import { Iso27001ComplianceView } from "./iso27001-compliance";
import { FirewallView } from "./firewall-view";
import { SidebarResize, useSidebar } from "./sidebar";
import { ThreatIntelligence } from "./threat-intelligence";
import { ObservedWazuhRules, SocWorkspace } from "./soc-workspace";
import { SocEventSearch } from "./soc-event-search";
import { SocVulnerabilityView } from "./soc-vulnerability";
import { ServiceDependencyMap } from "./service-dependency-map";
import { ShiftHandoverView } from "./shift-handover";
import { LatencyPacketLossView } from "./latency-loss-view";
import { NocNetworkSectionView } from "./noc-network-views";
import { NocContainersView, NocInfrastructureView, NocServicesExtraView } from "./noc-infra-services-views";
import {
  NocAssetLifecycleView,
  NocAutomationView,
  NocBackupView,
  NocKnowledgeView,
  NocLogsView,
  NocOperationsGovernanceView,
} from "./noc-ops-backup-logs-views";
import { NocAiAssistantView, NocIntegrationsExtraView, NocReportsView } from "./noc-ai-reports-integrations-views";
import { canOpenNoc, nocDetail, nocDevices, nocHome, nocPages, nocTarget, type NocPage } from "./noc-routes";
import { NocSidebar } from "./noc-sidebar";
import { SOC_VIEWS, SocSidebar } from "./soc-sidebar";
import { NocCommandPalette } from "./noc-command-palette";
import { LoginCosmos } from "./login-cosmos";

const links = [
  { title: "Overview", view: "overview", icon: LayoutDashboard },
  { title: "NOC", view: "noc", icon: Server },
  { title: "SOC", view: "soc-dashboard", icon: Shield },
  { title: "Threat Intelligence", view: "threat-intelligence", icon: Globe2, operate: true },
  { title: "Firewall", view: "firewall", icon: ShieldCheck, operate: true },
  { title: "Traffic by country", view: "traffic-countries", icon: Globe2, operate: true },
  { title: "Traffic Trace", view: "traffic-trace", icon: Search, operate: true },
  { title: "Ingress Fleet", view: "ingress-fleet", icon: Server, operate: true },
  { title: "NetBird Forensics", view: "netbird-forensics", icon: Globe2, operate: true },
  { title: "IP Investigation", view: "investigation", icon: Search, operate: true },
  { title: "ISO 27001", view: "iso27001-compliance", icon: ShieldCheck, operate: true },
  { title: "Alerts", view: "alerts", icon: Bell },
  { title: "Operations desk", view: "operations", icon: RadioTower },
  { title: "Incidents", view: "incidents", icon: TriangleAlert },
  { title: "Integrations", view: "integrations", icon: Plug, admin: true },
  { title: "Settings", view: "settings", icon: Settings, admin: true },
];

const timeRangeViews = new Set(["overview", "alerts", "soc", "soc-dashboard", "soc-detections", "investigation", "threat-intelligence"]);

type Route = { view: string; query: Query; noc?: NocPage };

function readView(): Route {
  const { view = "overview", detail, ...query } = Object.fromEntries(new URLSearchParams(window.location.search));
  const noc = nocPages.find(page => page.path === window.location.pathname.replace(/\/$/, ""))
    ?? (view === "noc" ? nocDevices : undefined);
  if (!noc) return { view, query };
  const target = noc.destination;
  return { noc, view: detail && Object.hasOwn(nocDetail, detail) && nocDetail[detail] === target?.view ? detail : target?.view || "planned",
    query: { ...query, ...target?.query } };
}

function Brand({ icon = true }: { icon?: boolean }) {
  return <div className="brand">{icon && <span className="brand-mark" aria-hidden="true"><i /></span>}<strong>KOSMOS <span>core</span></strong></div>;
}

function AppearanceToggle({ light, onToggle }: { light: boolean; onToggle: () => void }) {
  return <Button type="button" size="icon-sm" variant="outline" aria-label={light ? "Use dark theme" : "Use light theme"}
    onClick={onToggle}>{light ? <Moon /> : <Sun />}</Button>;
}

export function Console() {
  const [user, setUser] = useState<User | null>();
  const username = user?.username;
  const [failed, setFailed] = useState("");
  const [route, setRoute] = useState<Route>({ view: "overview", query: {} });
  const [online, setOnline] = useState(false);
  const [realtime, bump] = useState(0);
  const [light, setLight] = useState(false);
  const [demo, setDemo] = useState(false);
  const [scope, setScope] = useState("24");
  const [refreshSec, setRefreshSec] = useState("30");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [pending, transition] = useTransition();
  const main = useRef<HTMLElement>(null);
  const moveFocus = useRef(false);
  const navTrigger = useRef<HTMLButtonElement>(null);
  const mobileClose = useRef<HTMLButtonElement>(null);
  const sidebar = useSidebar();

  const changeRoute = useCallback((path: string, query: Query = {}) => {
    const current = readView();
    const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value));
    const next = path + (params.size ? "?" + params : "");
    if (next !== window.location.pathname + window.location.search) window.history.pushState(null, "", next);
    const route = readView();
    if (current.view !== route.view || current.noc !== route.noc || current.query.service !== route.query.service ||
      current.query.id !== route.query.id) moveFocus.current = true;
    setMobileMenu(false);
    transition(() => setRoute(route));
  }, []);

  const navigate = useCallback((view: string, query: Query = {}) => {
    const current = readView();
    const page = current.noc ? nocTarget(current.noc, view, query) : view === "noc" ? nocDevices : undefined;
    if (!page) { changeRoute("/", { ...query, view }); return; }
    const params = { ...query };
    for (const key of Object.keys(page.destination?.query ?? {})) delete params[key];
    if (Object.hasOwn(nocDetail, view)) params.detail = view;
    changeRoute(page.path, params);
  }, [changeRoute]);

  const loadUser = useCallback(async () => {
    try {
      const account = await request<User>("/auth/me");
      setUser(account);
      setFailed("");
      if (account.role === "Admin" && window.location.pathname === "/" && !window.location.search.includes("view=")) {
        const setup = await request<{ needsSetup: boolean }>("/setup/wizard").catch(() => undefined);
        if (setup?.needsSetup && window.location.pathname === "/" && !window.location.search.includes("view=")) navigate("settings", { tab: "setup" });
      }
    }
    catch (e) {
      if (e instanceof ApiError && e.status === 401) { setUser(null); setFailed(""); }
      else setFailed("Cannot reach the KOSMOS core API.");
    }
  }, [navigate]);

  useEffect(() => {
    const update = () => setRoute(readView());
    if (window.location.pathname === "/" && new URLSearchParams(window.location.search).get("view") === "noc") {
      const params = new URLSearchParams(window.location.search);
      params.delete("view");
      window.history.replaceState(null, "", nocDevices.path + (params.size ? "?" + params : ""));
    }
    update();
    window.addEventListener("popstate", update);
    queueMicrotask(() => {
      void loadUser();
      setLight(localStorage.getItem("kosmos.theme") === "light");
      setScope(localStorage.getItem("kosmos.hours") || "24");
      setRefreshSec(localStorage.getItem("kosmos.refreshSec") || "30");
    });
    return () => window.removeEventListener("popstate", update);
  }, [loadUser]);

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen(open => !open);
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, []);

  useEffect(() => {
    const sec = Number(refreshSec);
    if (!username || !Number.isFinite(sec) || sec <= 0 || sec === 30) return;
    const timer = window.setInterval(() => bump(x => x + 1), sec * 1000);
    return () => window.clearInterval(timer);
  }, [username, refreshSec]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", !light);
  }, [light]);

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    window.scrollTo({ top: 0, behavior: "instant" });
    main.current?.focus({ preventScroll: true });
  }, [route]);

  useEffect(() => {
    if (!mobileMenu) return;
    mobileClose.current?.focus();
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMobileMenu(false);
      navTrigger.current?.focus();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [mobileMenu]);

  useEffect(() => {
    if (!username) return;
    let active = true;
    let starting = false;
    let refresh: number | undefined;
    const connection = new HubConnectionBuilder().withUrl("/hubs/updates").withAutomaticReconnect()
      .configureLogging(LogLevel.None).build();
    const start = async () => {
      if (!active || starting || connection.state !== "Disconnected") return;
      starting = true;
      try { await connection.start(); if (active) setOnline(true); }
      catch { if (active) setOnline(false); }
      finally { starting = false; }
    };
    connection.on("changed", () => {
      if (!active || refresh != null) return;
      refresh = window.setTimeout(() => { refresh = undefined; bump(x => x + 1); }, 500);
    });
    connection.onreconnecting(() => { if (active) setOnline(false); });
    connection.onreconnected(() => { if (active) { setOnline(true); bump(x => x + 1); } });
    connection.onclose(() => { if (active) setOnline(false); });
    void start();
    const poll = window.setInterval(() => { void start(); bump(x => x + 1); void loadUser(); }, 30_000);
    return () => { active = false; window.clearTimeout(refresh); window.clearInterval(poll); void connection.stop(); };
  }, [username, loadUser]); // The hub follows the signed-in account, not each session refresh.

  useEffect(() => {
    if (!username) return;
    let active = true;
    request<{ demo: boolean }>("/overview?hours=1").then(x => { if (active) setDemo(x.demo); }).catch(() => {});
    return () => { active = false; };
  }, [realtime, username]);

  function range(value: string) {
    setScope(value);
    localStorage.setItem("kosmos.hours", value);
    if (timeRangeViews.has(route.view)) navigate(route.view, { ...route.query, hours: value, page: "" });
  }

  async function logout() {
    try { await request("/auth/logout", "POST"); setUser(null); changeRoute("/"); }
    catch (e) { setFailed(e instanceof Error ? e.message : "Logout failed."); }
  }

  function theme() {
    localStorage.setItem("kosmos.theme", light ? "dark" : "light");
    setLight(x => !x);
  }

  if (user === undefined) return <div className="splash"><Brand /><State error={failed || undefined} retry={loadUser}>Connecting to KOSMOS core…</State></div>;
  if (!user) return <Login onSignIn={loadUser} query={route.query} light={light} onToggleTheme={theme} />;
  const { view, query, noc } = route;
  const active = ({
    alert: "alerts", asset: "noc", incident: "incidents", soc: "soc-dashboard",
    "soc-event-search": "soc-dashboard", "soc-detections": "soc-dashboard",
    "soc-incident-analysis": "soc-dashboard", "soc-incident-review": "soc-dashboard", "soc-incident-reports": "soc-dashboard",
  } as Record<string, string>)[view] || view;
  const page = noc ?? links.find(x => x.view === active);
  const props = { query, navigate, revision: realtime, user, title: noc?.title };
  let content;
  if (noc && !canOpenNoc(noc, user.role)) content = <State error="This NOC section requires elevated access." />;
  else switch (view) {
    case "planned": content = <div className="page-heading"><div><h1>{noc?.title}</h1><p>Planned for a future release.</p></div></div>; break;
    case "sites": content = <><div className="page-heading"><h1>Sites &amp; Locations</h1></div><SitesPanel /></>; break;
    case "runbooks": content = <div className="stack"><div className="page-heading"><h1>Runbooks</h1></div>
      <div className="mini-list">
        <a href="https://docs.kosmoscore.app/">KOSMOS documentation</a>
        <a href="https://github.com/ibestdk/Kosmos/blob/main/docs/operations.md">Deployment, backup and recovery</a>
        <a href="https://github.com/ibestdk/Kosmos/blob/main/docs/operations-desk.md">Operations desk and incident response</a>
      </div></div>; break;
    case "noc": content = <AssetList {...props} />; break;
    case "asset": content = <AssetDetail {...props} />; break;
    case "soc-dashboard": content = <SocWorkspace {...props} query={{ hours: scope, ...query }} />; break;
    case "soc-event-search": content = <SocEventSearch {...props} query={{ hours: scope, ...query }} />; break;
    case "soc-detections": content = <div className="stack">
      <div className="page-heading"><div><h1>Observed Detections</h1><p>Inspect reported Wazuh rule activity. Configured rules are not listed here.</p></div></div>
      <ObservedWazuhRules hours={query.hours || scope} navigate={navigate} revision={realtime} />
    </div>; break;
    case "soc-vulnerabilities": content = user.role === "Viewer" ? <State error="Operator access required." /> :
      <SocVulnerabilityView {...props} />; break;
    case "soc": case "alerts": content = <AlertList key={view} {...props} source={view === "soc" ? "wazuh" : undefined} />; break;
    case "alert": content = <AlertDetail {...props} />; break;
    case "operations": content = <OperationsDesk {...props} />; break;
    case "service-dependency-map": content = <ServiceDependencyMap {...props} />; break;
    case "shift-handover": content = <ShiftHandoverView {...props} />; break;
    case "latency-packet-loss": content = <LatencyPacketLossView {...props} />; break;
    case "noc-network": content = <NocNetworkSectionView {...props} />; break;
    case "noc-infra": content = <NocInfrastructureView {...props} />; break;
    case "noc-containers": content = <NocContainersView {...props} />; break;
    case "noc-services": content = <NocServicesExtraView {...props} />; break;
    case "noc-backup": content = <NocBackupView {...props} />; break;
    case "noc-logs": content = <NocLogsView {...props} />; break;
    case "noc-assets": content = <NocAssetLifecycleView {...props} />; break;
    case "noc-ops": content = <NocOperationsGovernanceView {...props} />; break;
    case "noc-automation": content = <NocAutomationView {...props} />; break;
    case "noc-knowledge": content = <NocKnowledgeView {...props} />; break;
    case "noc-ai": content = <NocAiAssistantView {...props} />; break;
    case "noc-reports": content = <NocReportsView {...props} />; break;
    case "noc-integrations": content = <NocIntegrationsExtraView {...props} />; break;
    case "incidents": content = <Incidents {...props} preserveQueue={!noc} />; break;
    case "soc-incident-analysis": content = <Incidents {...props} title="Root Cause Analysis" destination={view} preserveQueue />; break;
    case "soc-incident-review": content = <Incidents {...props} title="Post-Incident Review" destination={view} fixedStatus="Closed" preserveQueue />; break;
    case "soc-incident-reports": content = <Incidents {...props} title="Incident Reports" destination={view} preserveQueue />; break;
    case "incident": content = <IncidentDetail {...props} />; break;
    case "firewall": content = user.role === "Viewer" ? <State error="Operator access required." /> :
      <FirewallView {...props} query={{ hours: scope, ...query }} />; break;
    case "traffic-countries": content = user.role === "Viewer" ? <State error="Operator access required." /> : <TrafficCountries {...props} />; break;
    case "traffic-trace": content = user.role === "Viewer" ? <State error="Operator access required." /> : <TrafficTraceView {...props} />; break;
    case "ingress-fleet": content = user.role === "Viewer" ? <State error="Operator access required." /> : <IngressFleetView {...props} />; break;
    case "netbird-forensics": content = user.role === "Viewer" ? <State error="Operator access required." /> : <NetBirdForensicsView {...props} />; break;
    case "iso27001-compliance": content = user.role === "Viewer" ? <State error="Operator access required." /> : <Iso27001ComplianceView {...props} />; break;
    case "investigation": content = user.role === "Viewer" ? <State error="Operator access required." /> :
      <IpInvestigation {...props} query={{ hours: scope, ...query }} />; break;
    case "threat-intelligence": content = user.role === "Viewer" ? <State error="Operator access required." /> :
      <ThreatIntelligence {...props} query={{ hours: scope, ...query }} />; break;
    case "integrations": content = user.role === "Admin" ? <Integrations {...props} /> : <State error="Administrator access required." />; break;
    case "settings": content = user.role === "Admin" ? <SettingsView {...props} /> : <State error="Administrator access required." />; break;
    default: content = <Overview hours={query.hours || scope} revision={realtime} navigate={navigate}
      admin={user.role === "Admin"} operate={user.role !== "Viewer"} mode={noc?.title} />;
  }
  const isSocWorkspace = !noc && (SOC_VIEWS.has(view) || query.soc === "1");
  return <div className={`console${sidebar.collapsed ? " sidebar-collapsed" : ""}${mobileMenu ? " mobile-menu-open" : ""}${noc || isSocWorkspace ? " noc-console" : ""}`}
    style={{ "--sidebar-width": sidebar.width + "px" } as CSSProperties}>
    <a className="skip-console" href="#console-main">Skip to content</a>
    {mobileMenu && <button type="button" tabIndex={-1} className="sidebar-backdrop" aria-label="Close navigation"
      onClick={() => { setMobileMenu(false); navTrigger.current?.focus(); }} />}
    <aside className="sidebar" id="console-sidebar">
      <div className="sidebar-header"><Brand />
        <Button ref={mobileClose} type="button" className="sidebar-mobile-close" size="icon-sm" variant="ghost" aria-label="Close navigation menu"
          onClick={() => { setMobileMenu(false); navTrigger.current?.focus(); }}><X /></Button>
        <Button className="sidebar-toggle" size="icon-sm" variant="ghost" aria-controls="console-sidebar"
          aria-expanded={!sidebar.collapsed} aria-label={sidebar.collapsed ? "Expand sidebar" : "Collapse sidebar"}
          onClick={sidebar.toggle}>{sidebar.collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}</Button>
      </div>
      {noc ? <NocSidebar active={noc} role={user.role} revision={realtime} openPage={page => changeRoute(page.path)} exit={() => changeRoute("/")}
        expand={() => sidebar.collapsed && window.matchMedia("(min-width: 911px)").matches ? sidebar.toggle() : setMobileMenu(true)} /> :
      isSocWorkspace ? <SocSidebar activeView={view} activeQuery={query} role={user.role} hours={query.hours || scope} revision={realtime}
        navigate={navigate} exit={() => changeRoute("/")}
        expand={() => sidebar.collapsed && window.matchMedia("(min-width: 911px)").matches ? sidebar.toggle() : setMobileMenu(true)} /> :
      <nav aria-label="Main navigation">{links.filter(x => (!x.admin || user.role === "Admin") &&
        (!x.operate || user.role !== "Viewer")).map(({ title, view, icon: Icon }) =>
        <Button key={view} variant="ghost" className="nav-link" title={title} aria-label={title} aria-current={view === active ? "page" : undefined}
          onClick={() => view === "noc" ? changeRoute(nocHome.path) : view === "soc-dashboard" ? changeRoute("/", { view, soc: "1" }) : changeRoute("/", { view })}><Icon size={17} /><span>{title}</span></Button>)}</nav>}
      <div className="sidebar-version-row" title={`KOSMOS core ${user.version ? `v${user.version}` : "v0.25.5"}`}>
        <span className="sidebar-version-label">KOSMOS core</span>
        <span className="version-chip" data-testid="kosmos-version-badge">v{user.version || "0.25.5"}</span>
      </div>
      <footer><div className="avatar" aria-hidden>{user.username[0]?.toUpperCase()}</div><div className="account"><strong>{user.username}</strong><span>{user.role}</span></div>
        <Button size="icon-sm" variant="ghost" aria-label="Sign out" onClick={logout}><LogOut /></Button></footer>
      {!sidebar.collapsed && <SidebarResize width={sidebar.width} onResize={sidebar.resize} />}
    </aside>
    <div className="workspace">
      <header className="toolbar" data-pending={pending}>
        <div className="crumb">
          <Button ref={navTrigger} type="button" className="sidebar-trigger" size="icon-sm" variant="outline"
            aria-label="Open navigation" aria-controls="console-sidebar" aria-expanded={mobileMenu}
            onClick={() => setMobileMenu(x => !x)}><Menu /></Button>
          <Activity size={16} /><span>{noc ? "NOC / " : isSocWorkspace ? "SOC / " : ""}{page?.title || "Overview"}</span>{demo && <span className="demo">Demo data</span>}</div>
        <div className="toolbar-actions">
          <Button type="button" size="sm" variant="outline" className="toolbar-global-search" aria-label="Quick navigation" onClick={() => setPaletteOpen(true)}>
            <Search size={14} aria-hidden="true" />
            <span className="toolbar-search-label">Search IPs, domains, users, alerts, pages…</span>
            <kbd>Ctrl+K</kbd>
          </Button>
          {timeRangeViews.has(view) && <label className="range"><Clock3 size={15} /><select aria-label="Time range" value={query.hours || scope} onChange={e => range(e.target.value)}>
            <option value="1">Last hour</option><option value="24">Last 24 hours</option><option value="72">Last 3 days</option><option value="168">Last 7 days</option><option value="720">Last 30 days</option>
          </select><ChevronDown size={13} /></label>}
          <label className="range" title="Auto-refresh interval">
            <RefreshCw size={14} aria-hidden="true" />
            <select
              aria-label="Auto-refresh interval"
              value={refreshSec}
              onChange={e => {
                setRefreshSec(e.target.value);
                try { localStorage.setItem("kosmos.refreshSec", e.target.value); } catch { /* ignore */ }
              }}
            >
              <option value="0">Manual</option>
              <option value="15">15s</option>
              <option value="30">30s</option>
              <option value="60">60s</option>
            </select>
            <ChevronDown size={13} />
          </label>
          <Button type="button" size="icon-sm" variant="outline" aria-label="Refresh now" title="Refresh now" onClick={() => bump(x => x + 1)}>
            <RefreshCw size={14} />
          </Button>
          <AppearanceToggle light={light} onToggle={theme} />
        </div>
      </header>
      <main className="workspace-body" id="console-main" tabIndex={-1} ref={main} aria-busy={pending}>
        <div className="connection" title="Live updates over SignalR"><span className={online ? "online" : ""} /><span role="status">{online ? "Live updates" : "Disconnected · polling"}</span><span className="timezone">Asia/Bangkok</span><span className="version-chip">v{user.version || "0.25.5"}</span></div>
        {failed && <State error={failed} retry={loadUser} />}
        <div className="console-page" key={(noc?.path ?? "/") + ":" + view}>
          <ConsoleErrorBoundary resetKey={(noc?.path ?? "/") + ":" + view}>{content}</ConsoleErrorBoundary>
        </div>
      </main>
    </div>
    <NocCommandPalette
      open={paletteOpen}
      onClose={() => setPaletteOpen(false)}
      role={user.role}
      openPage={p => changeRoute(p.path)}
      navigate={navigate}
    />
    <ToastViewport />
  </div>;
}

function Login({ onSignIn, query, light, onToggleTheme }: {
  onSignIn: () => Promise<void>; query: Query; light: boolean; onToggleTheme: () => void;
}) {
  const [options, setOptions] = useState({ local: true, authentik: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [motionPaused, setMotionPaused] = useState(false);
  const [setupAvailable, setSetupAvailable] = useState(false);
  const [setup, setSetup] = useState(false);
  useEffect(() => {
    if (window.location.protocol !== "https:") return;
    request<{ available: boolean }>("/setup/status").then(data => setSetupAvailable(data.available)).catch(() => {});
  }, []);
  useEffect(() => { request<typeof options>("/auth/options").then(setOptions).catch(() => {}); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await request("/auth/login", "POST", { username: form.get("username"), password: form.get("password"), deviceName: form.get("device") });
      await onSignIn();
    } catch (e) {
      setError(e instanceof ApiError && e.status === 401 ? "Invalid credentials or account locked." : e instanceof Error ? e.message : "Sign-in failed.");
    } finally { setBusy(false); }
  }
  return <main className="login">
    <LoginCosmos paused={motionPaused} />
    <div className="login-appearance">
      <Button className="login-motion" type="button" size="icon-sm" variant="outline"
        aria-label={motionPaused ? "Resume galaxy rotation" : "Pause galaxy rotation"}
        title={motionPaused ? "Resume galaxy rotation" : "Pause galaxy rotation"}
        onClick={() => setMotionPaused(paused => !paused)}>{motionPaused ? <Play /> : <Pause />}</Button>
      <AppearanceToggle light={light} onToggle={onToggleTheme} />
    </div>
    <section className="login-box">
      <Brand icon={false} />{setup ? <BootstrapForm onCancel={() => setSetup(false)} onDone={() => { setSetup(false); setSetupAvailable(false); }} /> : <>
      <h1>Sign in</h1><p>Security and network operations</p>
      {(error || query.auth) && <State error={error || (query.auth === "denied" ? "Your Authentik account has no assigned KOSMOS core role." : "Authentik sign-in could not complete.")} />}
      {options.local && <form onSubmit={submit}>
        <label className="field"><span>Username</span><Input name="username" autoComplete="username" maxLength={100} required /></label>
        <label className="field"><span>Password</span><Input name="password" type="password" maxLength={256} autoComplete="current-password" required /></label>
        <label className="field"><span>Device name <small>Optional</small></span><Input name="device" maxLength={128} placeholder="e.g. SOC workstation" /></label>
        <Button type="submit" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
      </form>}
      {options.authentik && <Button className="sso" variant="outline" render={<a href="/api/v1/auth/authentik" /> } nativeButton={false}>Continue with Authentik</Button>}
      {setupAvailable && <Button type="button" variant="outline" onClick={() => setSetup(true)}>Set up KOSMOS core</Button>}
      </>}
    </section>
  </main>;
}
