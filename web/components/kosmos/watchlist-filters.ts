import type { Query } from "./api";

export function watchlistFilters(query: Query): Query {
  return {
    hours: /^\d{1,3}$/.test(query.hours ?? "") ? query.hours : "",
    country: /^(?:[A-Z]{2}|unknown)$/.test(query.country ?? "") ? query.country : "",
    q: (query.q ?? "").slice(0, 160),
    matches: query.matches === "1" ? "1" : "",
    sort: query.sort === "recent" ? "recent" : "",
    source: /^(?:Firewall|Suricata|HAProxy|Wazuh)$/.test(query.source ?? "") ? query.source : "",
    page: /^[1-9]\d{0,3}$/.test(query.page ?? "") ? query.page : "",
  };
}
