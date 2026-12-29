"use client";

import { Fragment, useMemo, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  date,
  request,
  searchString,
  useRead,
  type Asset,
  type Integration,
  type Navigate,
  type Page,
  type Query,
  type User,
} from "./api";
import { IpWithFlag } from "./country";
import { ActionForm, Field, Panel, Pill, State, field } from "./shared";
import {
  correlateTrafficTraces,
  filterCorrelatedTraces,
  summarizeCorrelatedTraces,
  type Binding,
  type TraceAsset,
  type TraceData,
  type TraceFilter,
} from "./traffic-trace-match";

const FILTERS: { id: TraceFilter; label: string }[] = [
  { id: "all", label: "All requests" },
  { id: "matched-proxy", label: "HAProxy matched" },
  { id: "bound-asset", label: "Bound asset" },
  { id: "errors", label: "HTTP 4xx / 5xx" },
];

function Bindings({
  traceAssets,
  navigate,
  refresh,
}: {
  traceAssets: TraceAsset[];
  navigate: Navigate;
  refresh: () => void;
}) {
  const bindings = useRead<Binding[]>("/traffic-bindings");
  const integrations = useRead<Integration[]>("/integrations");
  const traefikIntegrations = useMemo(
    () => (integrations.value ?? []).filter(item => item.source === "traefik"),
    [integrations.value],
  );

  const [selectedIntegrationId, setSelectedIntegrationId] = useState("");
  const activeIntegration =
    traefikIntegrations.find(item => item.id === selectedIntegrationId) ?? traefikIntegrations[0];
  const site = activeIntegration?.site ?? "";

  const [assetQuery, setAssetQuery] = useState("");
  const [assetPage, setAssetPage] = useState(1);
  const [selectedAsset, setSelectedAsset] = useState<TraceAsset | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState("");

  const assetsPath = site
    ? "/assets?" + searchString({ site, q: assetQuery.trim(), page: String(assetPage) })
    : null;
  const siteAssets = useRead<Page<Asset>>(assetsPath);

  const knownAssets = useMemo(() => {
    const map = new Map<string, TraceAsset>();
    for (const asset of traceAssets) map.set(asset.id, asset);
    for (const asset of siteAssets.value?.items ?? []) map.set(asset.id, { id: asset.id, name: asset.name, site: asset.site });
    if (selectedAsset) map.set(selectedAsset.id, selectedAsset);
    return map;
  }, [traceAssets, siteAssets.value, selectedAsset]);

  const integrationById = useMemo(
    () => new Map(traefikIntegrations.map(item => [item.id, item])),
    [traefikIntegrations],
  );

  async function removeBinding(id: string) {
    if (removingId) return;
    setRemoveError("");
    setRemovingId(id);
    try {
      await request("/traffic-bindings/" + id, "DELETE");
      bindings.refresh();
      refresh();
    } catch (error) {
      setRemoveError(error instanceof Error ? error.message : "Could not remove binding.");
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <Panel title="Backend to Asset bindings">
      <div className="stack">
        <p className="muted">
          Use the exact backend address reported by Traefik. Assets and the Traefik source must belong to the same site.
        </p>
        {bindings.error && <State error={bindings.error} retry={bindings.refresh} />}
        {removeError && <State error={removeError} />}

        {bindings.value && bindings.value.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Traefik source</th>
                  <th>Backend address</th>
                  <th>Bound asset</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {bindings.value.map(binding => {
                  const source = integrationById.get(binding.integrationId);
                  const asset = knownAssets.get(binding.assetId);
                  return (
                    <tr key={binding.id}>
                      <td>
                        {source ? `${source.name} · ${source.site}` : binding.integrationId}
                      </td>
                      <td>{binding.backendAddress}</td>
                      <td>
                        {asset ? (
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => navigate("asset", { id: asset.id })}
                          >
                            {asset.name}
                          </button>
                        ) : (
                          <span className="muted">{binding.assetId}</span>
                        )}
                      </td>
                      <td>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={removingId === binding.id}
                          onClick={() => void removeBinding(binding.id)}
                        >
                          {removingId === binding.id ? "Removing…" : "Remove"}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!integrations.value ? (
          <State error={integrations.error} retry={integrations.refresh}>
            Loading Traefik integrations…
          </State>
        ) : !traefikIntegrations.length ? (
          <State>Configure a Traefik integration in Integrations before binding backends to assets.</State>
        ) : (
          <ActionForm
            submit="Bind backend"
            onSaved={() => {
              setSelectedAsset(null);
              bindings.refresh();
              refresh();
            }}
            onSubmit={form => {
              if (!activeIntegration) throw new Error("Choose a Traefik integration.");
              if (!selectedAsset || selectedAsset.site !== activeIntegration.site) {
                throw new Error("Choose an asset from the same site as the Traefik integration.");
              }
              return request("/traffic-bindings", "POST", {
                integrationId: activeIntegration.id,
                assetId: selectedAsset.id,
                backendAddress: field(form, "backendAddress"),
              });
            }}
          >
            <label className="field">
              <span>Traefik integration</span>
              <select
                name="integrationId"
                value={activeIntegration?.id ?? ""}
                onChange={event => {
                  setSelectedIntegrationId(event.target.value);
                  setAssetQuery("");
                  setAssetPage(1);
                  setSelectedAsset(null);
                }}
              >
                {traefikIntegrations.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name} · {item.site}
                  </option>
                ))}
              </select>
            </label>

            <Field label="Backend address" name="backendAddress" placeholder="10.0.0.2:8080" required />

            <label className="field">
              <span>Filter assets ({site})</span>
              <input
                type="search"
                className="setting-input"
                aria-label="Filter assets by name"
                value={assetQuery}
                maxLength={200}
                placeholder="Search host name…"
                onChange={event => {
                  setAssetQuery(event.target.value);
                  setAssetPage(1);
                }}
              />
            </label>

            <label className="field">
              <span>Target asset</span>
              <select
                aria-label="Target asset"
                value={selectedAsset?.site === site ? selectedAsset.id : ""}
                required
                onChange={event => {
                  const match = siteAssets.value?.items.find(item => item.id === event.target.value);
                  setSelectedAsset(match ? { id: match.id, name: match.name, site: match.site } : null);
                }}
              >
                <option value="">Choose an asset in {site}</option>
                {selectedAsset?.site === site &&
                  !siteAssets.value?.items.some(item => item.id === selectedAsset.id) && (
                    <option value={selectedAsset.id}>{selectedAsset.name}</option>
                  )}
                {(siteAssets.value?.items ?? []).map(asset => (
                  <option key={asset.id} value={asset.id}>
                    {asset.name} · {asset.environment}
                    {asset.demo ? " (Demo)" : ""}
                  </option>
                ))}
              </select>
            </label>

            {siteAssets.error && (
              <div className="wide">
                <State error={siteAssets.error} retry={siteAssets.refresh} />
              </div>
            )}

            {siteAssets.value && siteAssets.value.total > siteAssets.value.pageSize && (
              <div className="wide actions" aria-label="Asset picker pages">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={assetPage <= 1}
                  onClick={() => setAssetPage(p => p - 1)}
                >
                  Previous assets
                </Button>
                <span className="muted">
                  Page {siteAssets.value.page} of {Math.max(1, Math.ceil(siteAssets.value.total / siteAssets.value.pageSize))} (
                  {siteAssets.value.total.toLocaleString()} assets in {site})
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={assetPage * siteAssets.value.pageSize >= siteAssets.value.total}
                  onClick={() => setAssetPage(p => p + 1)}
                >
                  Next assets
                </Button>
              </div>
            )}
          </ActionForm>
        )}
      </div>
    </Panel>
  );
}

export function TrafficTraceView({ query, navigate, user }: { query: Query; navigate: Navigate; user: User }) {
  const [expanded, setExpanded] = useState("");
  const [filter, setFilter] = useState<TraceFilter>("all");
  const { value, error, refresh } = useRead<TraceData>("/traffic-trace?" + searchString({ q: query.q || "" }));

  const correlated = useMemo(() => (value ? correlateTrafficTraces(value) : []), [value]);
  const summary = useMemo(() => summarizeCorrelatedTraces(correlated), [correlated]);
  const visible = useMemo(() => filterCorrelatedTraces(correlated, filter), [correlated, filter]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    navigate("traffic-trace", { q: String(new FormData(event.currentTarget).get("q") || "").trim() });
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <h1>Traffic Trace</h1>
          <p>Find requests received by Traefik and correlate HAProxy, asset bindings, and application logs.</p>
        </div>
      </div>

      <div className="stack">
        <Panel title="Find traffic">
          <form className="filters" key={query.q || ""} onSubmit={submit}>
            <Field name="q" label="Request ID, client IP or hostname" value={query.q} />
            <Button type="submit">Search</Button>
            {query.q && (
              <Button type="button" variant="ghost" onClick={() => navigate("traffic-trace", {})}>
                Clear
              </Button>
            )}
            <Button type="button" variant="outline" onClick={refresh}>
              Refresh
            </Button>
          </form>
          <p className="muted">Latest 100 requests received in the last 24 hours.</p>
        </Panel>

        {user.role === "Admin" && (
          <Bindings traceAssets={value?.assets ?? []} navigate={navigate} refresh={refresh} />
        )}

        {value && correlated.length > 0 && (
          <div className="health-grid" aria-label="Traffic trace summary">
            <div>
              <span>Matching requests</span>
              <strong>{summary.total.toLocaleString()}</strong>
            </div>
            <div>
              <span>HAProxy matched</span>
              <strong>{summary.proxyMatched.toLocaleString()}</strong>
            </div>
            <div>
              <span>Bound to asset</span>
              <strong>{summary.assetBound.toLocaleString()}</strong>
            </div>
            <div>
              <span>App log matched</span>
              <strong>{summary.appMatched.toLocaleString()}</strong>
            </div>
            <div>
              <span>HTTP 4xx / 5xx</span>
              <strong>
                {summary.errors.toLocaleString()}
                {summary.serverErrors > 0 ? ` (${summary.serverErrors} 5xx)` : ""}
              </strong>
            </div>
          </div>
        )}

        <Panel
          title="Requests"
          action={
            correlated.length > 0 ? (
              <div className="actions" role="group" aria-label="Filter trace matches">
                {FILTERS.map(item => (
                  <Button
                    key={item.id}
                    type="button"
                    size="xs"
                    variant={filter === item.id ? "secondary" : "ghost"}
                    aria-pressed={filter === item.id}
                    onClick={() => setFilter(item.id)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            ) : undefined
          }
        >
          {!value ? (
            <State error={error} retry={refresh} />
          ) : !visible.length ? (
            <State>
              {correlated.length ? "No requests match the selected trace filter." : "No matching requests."}
            </State>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Client</th>
                    <th>Host</th>
                    <th>Backend / Asset</th>
                    <th>Status</th>
                    <th>Duration</th>
                    <th>Trace</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(item => {
                    const { trace, proxy, proxyState, asset, application, applicationState } = item;
                    const isOpen = expanded === trace.id;
                    return (
                      <Fragment key={trace.id}>
                        <tr>
                          <td>{date(trace.occurredAt)}</td>
                          <td>
                            <button
                              type="button"
                              className="ip-link"
                              onClick={() => navigate("investigation", { ip: trace.clientIp })}
                            >
                              <IpWithFlag ip={trace.clientIp} country={trace.clientCountry} />
                            </button>
                          </td>
                          <td>{trace.host}</td>
                          <td>
                            <div>{trace.backendAddress}</div>
                            {asset && (
                              <div className="muted">
                                <button
                                  type="button"
                                  className="link-button"
                                  onClick={() => navigate("asset", { id: asset.id })}
                                >
                                  {asset.name}
                                </button>{" "}
                                · {asset.site}
                              </div>
                            )}
                          </td>
                          <td>
                            <Pill>{String(trace.status)}</Pill>
                          </td>
                          <td>{trace.durationMs.toFixed(1)} ms</td>
                          <td>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-expanded={isOpen}
                              onClick={() => setExpanded(isOpen ? "" : trace.id)}
                            >
                              {isOpen ? "Hide" : "View"}
                            </Button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr>
                            <td colSpan={7}>
                              <div className="mini-list" aria-label={"Request hop trace " + trace.requestId}>
                                <div>
                                  <span>
                                    <strong>1. Request</strong> · {trace.requestId}
                                  </span>
                                  <small>
                                    HTTP {trace.status} · {trace.durationMs.toFixed(1)} ms
                                  </small>
                                </div>
                                <div>
                                  <span>
                                    <strong>2. OPNsense / HAProxy</strong> ·{" "}
                                    {proxy ? (
                                      [proxy.firewall, proxy.sourceIp, proxy.frontend, proxy.backend, proxy.backendServer]
                                        .filter(Boolean)
                                        .join(" → ")
                                    ) : proxyState === "ambiguous" ? (
                                      `Ambiguous (${item.proxyMatchCount} matching events within 2 min)`
                                    ) : (
                                      "No matching HAProxy event"
                                    )}
                                  </span>
                                  <Pill
                                    tone={
                                      proxyState === "matched"
                                        ? "healthy"
                                        : proxyState === "ambiguous"
                                          ? "medium"
                                          : "unknown"
                                    }
                                  >
                                    {proxyState === "matched"
                                      ? "Matched"
                                      : proxyState === "ambiguous"
                                        ? "Ambiguous"
                                        : "No match"}
                                  </Pill>
                                </div>
                                <div>
                                  <span>
                                    <strong>3. Traefik</strong> · {trace.router} → {trace.service} →{" "}
                                    {trace.backendAddress}
                                  </span>
                                  <Pill>{String(trace.status)}</Pill>
                                </div>
                                <div>
                                  <span>
                                    <strong>4. Asset</strong> ·{" "}
                                    {asset ? (
                                      <>
                                        <button
                                          type="button"
                                          className="link-button"
                                          onClick={() => navigate("asset", { id: asset.id })}
                                        >
                                          {asset.name}
                                        </button>{" "}
                                        · {asset.site}
                                      </>
                                    ) : (
                                      "No matching backend binding"
                                    )}
                                  </span>
                                  <Pill tone={asset ? "healthy" : "unknown"}>{asset ? "Bound" : "Unbound"}</Pill>
                                </div>
                                <div>
                                  <span>
                                    <strong>5. Application log</strong> ·{" "}
                                    {application ? (
                                      <>
                                        Received {date(application.occurredAt)}
                                        {application.status != null ? ` · HTTP ${application.status}` : ""}
                                      </>
                                    ) : applicationState === "ambiguous" ? (
                                      `Ambiguous (${item.applicationMatchCount} matching events within 2 min)`
                                    ) : applicationState === "unbound" ? (
                                      "Bind backend to an asset to correlate application logs"
                                    ) : (
                                      "No matching application event"
                                    )}
                                  </span>
                                  <Pill
                                    tone={
                                      applicationState === "matched"
                                        ? "healthy"
                                        : applicationState === "ambiguous"
                                          ? "medium"
                                          : "unknown"
                                    }
                                  >
                                    {applicationState === "matched"
                                      ? "Matched"
                                      : applicationState === "ambiguous"
                                        ? "Ambiguous"
                                        : applicationState === "unbound"
                                          ? "Unbound"
                                          : "No match"}
                                  </Pill>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>
    </>
  );
}
