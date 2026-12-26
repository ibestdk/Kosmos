"use client";

import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, request, useRead } from "./api";
import { Panel, Pill, State } from "./shared";
import type { ViewProps } from "./views";
import {
  aggregateUptimeChecks,
  filterAggregatedChecks,
  summarizeAggregatedChecks,
  type ServiceRef,
  type UptimeCheckRecord,
  type UptimeFilter,
} from "./ssl-uptime-model";

type ServiceListRow = { service: ServiceRef };

const MAX_SERVICES = 25;
const FILTERS: { id: UptimeFilter; label: string }[] = [
  { id: "all", label: "All checks" },
  { id: "down", label: "Down / degraded" },
  { id: "expiring", label: "TLS expiring (≤ 30d)" },
  { id: "paused", label: "Paused" },
];

const MODE_COPY: Record<string, { heading: string; description: string }> = {
  ssl: {
    heading: "SSL Certificates",
    description: "Monitor HTTPS endpoints and TLS certificate expiration across monitored services.",
  },
  website: {
    heading: "Website Monitoring",
    description: "Track HTTP and HTTPS availability, response times, and probe status across sites.",
  },
  api: {
    heading: "API Monitoring",
    description: "Inspect API endpoint health checks, response latency, and TLS validity across services.",
  },
};

export function SslUptimeOverview({
  query,
  navigate,
  revision,
  user,
  title,
  embedded = false,
}: ViewProps & { embedded?: boolean }) {
  const canOperate = user.role !== "Viewer";
  const mode = query.mode || "";
  const copy = MODE_COPY[mode] ?? {
    heading: "Uptime & SSL certificates",
    description: "Consolidated HTTP/HTTPS uptime checks and TLS certificate expiration across monitored services.",
  };

  const services = useRead<ServiceListRow[]>(canOperate ? "/operations/services" : null, revision);
  const [localSite, setLocalSite] = useState(query.site ?? "");
  const [filter, setFilter] = useState<UptimeFilter>("all");
  const [httpsOnly, setHttpsOnly] = useState(mode === "ssl");
  const [search, setSearch] = useState("");
  const [reload, setReload] = useState(0);
  const [state, setState] = useState<{
    key: string;
    entries: { service: ServiceRef; checks: UptimeCheckRecord[] }[];
    failed: number;
    truncated: boolean;
    loadedAt: number;
  }>({ key: "", entries: [], failed: 0, truncated: false, loadedAt: 0 });

  const site = embedded ? localSite : (query.site ?? "").trim();

  const sites = useMemo(() => {
    const names = new Set((services.value ?? []).map(row => row.service.site));
    if (site) names.add(site);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [services.value, site]);

  const scopedServices = useMemo(() => {
    const list = (services.value ?? []).map(row => row.service);
    return site ? list.filter(item => item.site === site) : list;
  }, [services.value, site]);

  const targetServices = useMemo(() => scopedServices.slice(0, MAX_SERVICES), [scopedServices]);
  const fetchKey = `${revision}:${reload}:${targetServices.map(s => s.id).join(",")}`;
  const isTruncated = scopedServices.length > MAX_SERVICES;

  useEffect(() => {
    if (!canOperate || !services.value) return;
    if (!targetServices.length) return;
    const controller = new AbortController();
    Promise.all(
      targetServices.map(service =>
        request<UptimeCheckRecord[]>(`/operations/services/${service.id}/uptime`, "GET", undefined, controller.signal)
          .then(checks => ({ ok: true as const, service, checks }))
          .catch(() => ({ ok: false as const, service, checks: [] as UptimeCheckRecord[] })),
      ),
    ).then(results => {
      if (controller.signal.aborted) return;
      setState({
        key: fetchKey,
        entries: results.filter(r => r.ok).map(({ service, checks }) => ({ service, checks })),
        failed: results.filter(r => !r.ok).length,
        truncated: isTruncated,
        loadedAt: Date.now(),
      });
    });
    return () => controller.abort();
  }, [canOperate, services.value, targetServices, fetchKey, isTruncated]);

  const loading = canOperate && Boolean(services.value) && targetServices.length > 0 && state.key !== fetchKey;
  const rows = useMemo(() => {
    if (state.key !== fetchKey) return [];
    const all = aggregateUptimeChecks(state.entries, state.loadedAt);
    return httpsOnly ? all.filter(row => row.isHttps) : all;
  }, [state, fetchKey, httpsOnly]);
  const summary = useMemo(() => summarizeAggregatedChecks(rows), [rows]);
  const visible = useMemo(
    () => filterAggregatedChecks(rows, { site, filter, search }),
    [rows, site, filter, search],
  );

  function changeSite(nextSite: string) {
    if (embedded) {
      setLocalSite(nextSite);
    } else {
      navigate("ssl-uptime", { ...(mode ? { mode } : {}), site: nextSite });
    }
  }

  function handleRefresh() {
    services.refresh();
    setReload(x => x + 1);
  }

  if (!canOperate) {
    return (
      <Panel title={title || copy.heading}>
        <State error="Operator access required to view HTTP uptime checks and TLS certificate expiry." />
      </Panel>
    );
  }

  return (
    <div className="stack">
      {!embedded && (
        <div className="page-heading">
          <div>
            <h1>{title || copy.heading}</h1>
            <p>{copy.description}</p>
          </div>
          <div className="actions">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate("operations", { tab: "Service health" })}
            >
              Service health
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={handleRefresh}>
              <RefreshCw />
              Refresh
            </Button>
          </div>
        </div>
      )}

      <Panel
        title={embedded ? "Uptime & SSL certificates" : "Check filters"}
        action={
          embedded ? (
            <div className="actions">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => navigate("operations", { tab: "Service health" })}
              >
                Service list
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={handleRefresh}>
                <RefreshCw />
                Refresh
              </Button>
            </div>
          ) : undefined
        }
      >
        <div className="stack">
          {embedded && <p className="muted">{copy.description}</p>}
          <div className="filters">
            <label className="field">
              <span>Site</span>
              <select aria-label="Filter checks by site" value={site} onChange={event => changeSite(event.target.value)}>
                <option value="">All sites ({sites.length})</option>
                {sites.map(name => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Search endpoint or service</span>
              <input
                type="search"
                className="setting-input"
                value={search}
                maxLength={160}
                placeholder="Service, check name or URL…"
                onChange={event => setSearch(event.target.value)}
              />
            </label>
            <label className="session-switch">
              <input type="checkbox" checked={httpsOnly} onChange={event => setHttpsOnly(event.target.checked)} />
              HTTPS endpoints only
            </label>
          </div>
          <div className="actions" role="group" aria-label="Uptime check filter">
            {FILTERS.map(item => (
              <Button
                key={item.id}
                type="button"
                size="sm"
                variant={filter === item.id ? "secondary" : "outline"}
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
              </Button>
            ))}
          </div>
        </div>
      </Panel>

      {!services.value ? (
        <State error={services.error} retry={services.refresh}>
          Loading monitored services…
        </State>
      ) : !targetServices.length ? (
        <State>
          {site ? `No monitored services configured for ${site}.` : "No monitored services configured for this selection."}
        </State>
      ) : loading ? (
        <State>Loading uptime checks and TLS certificates…</State>
      ) : (
        <>
          <div className="health-grid" aria-label="Uptime and SSL summary">
            <div>
              <span>Total checks</span>
              <strong>{summary.total}</strong>
            </div>
            <div>
              <span>Up</span>
              <strong>{summary.up}</strong>
            </div>
            <div>
              <span>Down / degraded</span>
              <strong>{summary.down}</strong>
            </div>
            <div>
              <span>TLS expired</span>
              <strong>{summary.expiredTls}</strong>
            </div>
            <div>
              <span>TLS expiring ≤ 30d</span>
              <strong>{summary.expiringSoonTls}</strong>
            </div>
          </div>

          {state.truncated && (
            <p className="muted" role="status">
              Showing checks from the first {MAX_SERVICES} services in this scope. Select a specific site to narrow results.
            </p>
          )}
          {state.failed > 0 && (
            <p className="error" role="alert">
              Could not load uptime checks for {state.failed} service{state.failed > 1 ? "s" : ""}.
            </p>
          )}

          <Panel title={mode === "ssl" ? "TLS certificates" : "Configured checks & certificates"}>
            {!visible.length ? (
              <State>
                {rows.length ? "No uptime checks match the current filters." : "No matching HTTP/HTTPS uptime checks configured yet."}
              </State>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Service / Check</th>
                      <th>Endpoint</th>
                      <th>Status</th>
                      <th>TLS certificate</th>
                      <th>Latest response</th>
                      <th>Last checked</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map(row => (
                      <tr key={row.serviceId + ":" + row.check.id}>
                        <td>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() =>
                              navigate("operations", {
                                tab: "Service health",
                                service: row.serviceId,
                                uptime: row.check.id,
                              })
                            }
                          >
                            {row.check.name}
                          </button>
                          <div className="muted">
                            {row.serviceName} · {row.site}
                          </div>
                        </td>
                        <td className="uptime-url">{row.check.url}</td>
                        <td>
                          <Pill tone={row.health === "up" ? "healthy" : row.health === "down" ? "problem" : "medium"}>
                            {row.effectiveState}
                          </Pill>
                        </td>
                        <td>
                          <Pill tone={row.tlsTone}>{row.tlsLabel}</Pill>
                          {row.certificateUntil && <div className="muted">{date(row.certificateUntil)}</div>}
                        </td>
                        <td>
                          {row.check.latest
                            ? row.check.latest.statusCode != null
                              ? `HTTP ${row.check.latest.statusCode} · ${row.check.latest.durationMs} ms`
                              : row.check.latest.reason || row.check.latest.outcome
                            : "—"}
                        </td>
                        <td>{date(row.check.lastCheckedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}
