import { Button } from "@/components/ui/button";
import { type Navigate } from "./api";
import { FirewallView } from "./firewall-view";
import { State } from "./shared";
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

  const navigateSource: Navigate = (view, params) => {
    if (view === "soc" || view === "firewall") {
      navigate("soc-event-search", { ...params, feed: feed.key });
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
        onClick={() => navigate("soc-event-search", { feed: entry.key, hours: hours === "720" && entry.key === "wazuh" ? "24" : hours })}>
        {entry.label}
      </Button>)}
    </nav>
    {network ? !allowed ? <State error="Operator access required for firewall and Suricata evidence." /> : <>
      <p className="muted">The search window and result order use receive time. Rows show source time when available.</p>
      <FirewallView key={feed.key} navigate={navigateSource} query={{ ...filters, kind: feed.kind, hours }} evidenceSearch />
    </> : <>
      <p className="muted">The search window uses last seen. Alert groups can contain more than one occurrence.</p>
      <AlertList query={{ ...filters, hours }} navigate={navigateSource} revision={revision} user={user} source="wazuh" evidenceSearch />
    </>}
  </div>;
}
