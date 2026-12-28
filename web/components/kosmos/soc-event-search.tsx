import { Button } from "@/components/ui/button";
import { useRef } from "react";
import { levels, type Navigate, type Query } from "./api";
import { FirewallView } from "./firewall-view";
import { State } from "./shared";
import { eventFilterLabels, eventFilters } from "./soc-event-filters";
import { socHours } from "./soc-workspace";
import { queueContext } from "./soc-queue";
import { AlertList, type ViewProps } from "./views";

const feeds = [
  { key: "wazuh", label: "Wazuh alert groups" },
  { key: "firewall", label: "OPNsense firewall", kind: "Firewall" },
  { key: "suricata", label: "Suricata alerts", kind: "Suricata" },
] as const;

export function SocEventSearch({ query, navigate, user, revision }: ViewProps) {
  const { feed: selected, ...filters } = query;
  const feed = feeds.find(entry => entry.key === selected) ?? feeds[0];
  const network = "kind" in feed;
  const allowed = user.role !== "Viewer";
  const hours = network && filters.hours === "720" ? "720" : socHours(filters.hours);
  const remembered = useRef<Partial<Record<typeof feeds[number]["key"], Query>>>({});
  const currentFilters = eventFilters({ ...filters, hours }, network);
  const labels = eventFilterLabels(network);
  const removable = Object.keys(currentFilters).filter(key => !["hours", "sort", "page", "rangeFrom", "rangeUntil", "until", "before", "beforeId"].includes(key));

  function changeFilters(next: Query) {
    navigate("soc-event-search", { ...eventFilters(next, network), feed: feed.key, hours: next.hours || hours });
  }

  function clearFilter(key: string) {
    const next = { ...currentFilters, [key]: "", page: "", until: "", before: "", beforeId: "" };
    changeFilters(next);
  }

  const navigateSource: Navigate = (view, params) => {
    if (view === "soc" || view === "firewall") {
      changeFilters(params || {});
      return;
    }
    if (view === "alert") {
      navigate(view, { ...params, from: "soc-event-search", queue: "soc-event-search",
        queueFilters: queueContext({ ...filters, hours }, "alert") });
      return;
    }
    navigate(view, params);
  };

  return <div className="stack">
    <div className="page-heading"><div>
      <h1>Event Search</h1>
      <p>Search recorded security evidence by source. Authentication evidence remains in the administrator audit.</p>
    </div></div>
    <nav className="actions" aria-label="Security event sources">
      {feeds.filter(entry => entry.key === "wazuh" || allowed).map(entry => <Button type="button" key={entry.key}
        variant={feed.key === entry.key ? "secondary" : "outline"} aria-current={feed.key === entry.key ? "page" : undefined}
        onClick={() => {
          if (entry.key === feed.key) return;
          remembered.current[feed.key] = currentFilters;
          navigate("soc-event-search", { hours: hours === "720" && entry.key === "wazuh" ? "24" : hours,
            ...remembered.current[entry.key], feed: entry.key });
        }}>
        {entry.label}
      </Button>)}
    </nav>
    {(!network || allowed) && removable.length > 0 && <div className="actions" aria-label="Active evidence filters">
      {removable.map(key => <Button key={key} type="button" variant="outline" size="sm" onClick={() => clearFilter(key)}
        aria-label={`Remove ${labels[key]} filter`}>{labels[key]}: {key === "severity" ? levels[Number(currentFilters[key])] || currentFilters[key] : currentFilters[key]} ×</Button>)}
    </div>}
    {network ? !allowed ? <State error="Operator access required for firewall and Suricata evidence." /> : <>
      <p className="muted">The search window and result order use receive time. Rows show source time when available.</p>
      <FirewallView key={feed.key} navigate={navigateSource} query={{ ...currentFilters, kind: feed.kind }} evidenceSearch />
    </> : <>
      <p className="muted">The search window uses last seen. Alert groups can contain more than one occurrence.</p>
      <AlertList key={feed.key} query={currentFilters} navigate={navigateSource} revision={revision} user={user} source="wazuh" evidenceSearch />
    </>}
  </div>;
}
