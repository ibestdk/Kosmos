import type { Query } from "./api";

const alertKeys = ["q", "site", "severity", "status", "team", "agent", "rule", "hours", "sort", "page"];
const incidentKeys = ["q", "status", "mine", "minPriority", "demo", "from", "until", "page"];
const incidentViews = new Set(["incidents", "soc-incident-analysis", "soc-incident-review", "soc-incident-reports"]);

export function queueContext(query: Query, kind: "alert" | "incident") {
  const keys = kind === "alert" ? alertKeys : incidentKeys;
  return new URLSearchParams(keys.flatMap(key => query[key] ? [[key, query[key].slice(0, 200)]] : [])).toString();
}

export function returnToQueue(detail: Query, kind: "alert" | "incident") {
  const allowed = kind === "alert"
    ? detail.queue === "soc" || (detail.queue === "soc-event-search" && detail.from === "soc-event-search")
    : incidentViews.has(detail.queue);
  if (!allowed) return null;
  const keys = kind === "alert" ? alertKeys : incidentKeys;
  const params = new URLSearchParams(detail.queueFilters || "");
  return {
    view: detail.queue,
    query: Object.fromEntries(keys.flatMap(key => {
      const value = params.get(key);
      return value && value.length <= 200 ? [[key, value]] : [];
    })),
  };
}
