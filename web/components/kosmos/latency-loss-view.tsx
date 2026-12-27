"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { date, searchString, useRead, type Asset, type Page, type Query } from "./api";
import { TimeChart } from "./chart-widget";
import { Fields, Panel, Pill, State } from "./shared";
import type { ViewProps } from "./views";
import {
  buildTelemetryCharts,
  buildTelemetryWindow,
  formatLatencyMs,
  formatPacketLossPct,
  resolveRange,
  seriesKey,
  seriesLabel,
  TELEMETRY_RANGES,
  type AssetTelemetryResponse,
} from "./latency-loss-model";

export function LatencyPacketLossView({ query, navigate, revision, user, title }: ViewProps) {
  const activeSite = (query.site ?? "").trim();
  const activeRange = resolveRange(query.hours);
  const [assetSearch, setAssetSearch] = useState("");
  const [assetPage, setAssetPage] = useState(1);
  const [selectedSeries, setSelectedSeries] = useState("");
  const [showTable, setShowTable] = useState(false);
  const [anchorMs, setAnchorMs] = useState(() => Date.now());

  const configuredSites = useRead<{ name: string }[]>(user.role === "Admin" ? "/sites" : null, revision);
  const assetsPath = "/assets?" + searchString({
    site: activeSite,
    q: assetSearch.trim(),
    page: String(assetPage),
  });
  const assets = useRead<Page<Asset>>(assetsPath, revision);

  const sites = useMemo(() => {
    const names = new Set<string>();
    for (const site of configuredSites.value ?? []) names.add(site.name);
    for (const asset of assets.value?.items ?? []) names.add(asset.site);
    if (activeSite) names.add(activeSite);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [configuredSites.value, assets.value, activeSite]);

  const assetItems = useMemo(() => assets.value?.items ?? [], [assets.value]);
  const selectedAssetId = useMemo(() => {
    if (query.asset && assetItems.some(item => item.id === query.asset)) return query.asset;
    if (query.asset && !assetItems.length) return query.asset;
    return assetItems[0]?.id ?? "";
  }, [query.asset, assetItems]);

  const selectedAsset = useMemo(
    () => assetItems.find(item => item.id === selectedAssetId) ?? null,
    [assetItems, selectedAssetId],
  );

  const windowSpec = useMemo(
    () => buildTelemetryWindow(activeRange, anchorMs),
    [activeRange, anchorMs],
  );

  const telemetryPath = selectedAssetId
    ? `/assets/${selectedAssetId}/telemetry?` + searchString({
        site: activeSite,
        from: windowSpec.from,
        until: windowSpec.until,
        bucketMinutes: String(windowSpec.bucketMinutes),
      })
    : null;
  const telemetry = useRead<AssetTelemetryResponse>(telemetryPath, revision);

  const activeSeriesKey = useMemo(() => {
    if (!selectedSeries) return "";
    return telemetry.value?.series.some(item => seriesKey(item) === selectedSeries) ? selectedSeries : "";
  }, [selectedSeries, telemetry.value]);

  const charts = useMemo(
    () => buildTelemetryCharts(telemetry.value, activeSeriesKey || undefined),
    [telemetry.value, activeSeriesKey],
  );

  function updateQuery(patch: Query) {
    navigate("latency-packet-loss", {
      site: activeSite,
      hours: activeRange.id,
      asset: selectedAssetId,
      ...patch,
    });
  }

  function refreshAll() {
    setAnchorMs(Date.now());
    assets.refresh();
    telemetry.refresh();
  }

  const primarySeries = charts.visibleSeries[0] ?? null;

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>{title || "Latency & Packet Loss"}</h1>
          <p>
            Inspect per-asset ICMP latency (ms) and packet loss (%) over a bounded UTC window without conflating
            missing samples with zero loss.
          </p>
        </div>
        <div className="actions">
          {selectedAssetId && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate("asset", { id: selectedAssetId })}
            >
              Open asset detail
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={refreshAll}>
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      <Panel
        title="Scope & time window"
        action={
          <div className="actions">
            <Button
              type="button"
              size="sm"
              variant={!showTable ? "secondary" : "ghost"}
              aria-pressed={!showTable}
              onClick={() => setShowTable(false)}
            >
              Charts
            </Button>
            <Button
              type="button"
              size="sm"
              variant={showTable ? "secondary" : "ghost"}
              aria-pressed={showTable}
              onClick={() => setShowTable(true)}
            >
              Table
            </Button>
          </div>
        }
      >
        <div className="dep-map-toolbar">
          <label className="field">
            <span>Site</span>
            <select
              aria-label="Filter by site"
              value={activeSite}
              onChange={event => {
                setAssetPage(1);
                setSelectedSeries("");
                updateQuery({ site: event.target.value, asset: "" });
              }}
            >
              <option value="">All sites ({sites.length})</option>
              {sites.map(site => (
                <option key={site} value={site}>
                  {site}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Time range</span>
            <select
              aria-label="Telemetry time range"
              value={activeRange.id}
              onChange={event => {
                setAnchorMs(Date.now());
                updateQuery({ hours: event.target.value });
              }}
            >
              {TELEMETRY_RANGES.map(option => (
                <option key={option.id} value={option.id}>
                  {option.label} ({option.bucketMinutes}m buckets)
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Search assets</span>
            <Input
              type="search"
              aria-label="Search assets"
              placeholder="Hostname or router…"
              value={assetSearch}
              maxLength={120}
              onChange={event => {
                setAssetSearch(event.target.value);
                setAssetPage(1);
              }}
            />
          </label>
        </div>
      </Panel>

      <div className="detail-grid">
        <Panel
          title={activeSite ? `Assets · ${activeSite}` : "Network assets"}
          action={
            assets.value && (
              <span className="muted">
                {assets.value.total.toLocaleString()} total
              </span>
            )
          }
        >
          {!assets.value ? (
            <State error={assets.error} retry={assets.refresh}>
              Loading assets…
            </State>
          ) : !assetItems.length ? (
            <State>
              {activeSite
                ? `No assets found in ${activeSite}.`
                : "No assets match the current filter."}
            </State>
          ) : (
            <div className="stack">
              <div className="mini-list" role="list" aria-label="Selectable assets">
                {assetItems.map(asset => {
                  const selected = asset.id === selectedAssetId;
                  return (
                    <button
                      key={asset.id}
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      onClick={() => {
                        setSelectedSeries("");
                        updateQuery({ asset: asset.id });
                      }}
                    >
                      <span>
                        <strong>{asset.name}</strong>
                        <small>
                          {asset.site} · {asset.status}
                        </small>
                      </span>
                      <Pill tone={asset.status === "Healthy" ? "healthy" : asset.status === "Problem" ? "high" : undefined}>
                        {asset.metrics?.latencyMs != null
                          ? formatLatencyMs(asset.metrics.latencyMs)
                          : asset.metrics?.packetLossPct != null
                            ? formatPacketLossPct(asset.metrics.packetLossPct)
                            : asset.status}
                      </Pill>
                    </button>
                  );
                })}
              </div>
              {assets.value.total > assets.value.pageSize && (
                <div className="actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={assetPage <= 1}
                    onClick={() => setAssetPage(p => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={assetPage * assets.value.pageSize >= assets.value.total}
                    onClick={() => setAssetPage(p => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              )}
            </div>
          )}
        </Panel>

        <div className="stack">
          {!selectedAssetId ? (
            <Panel title="Telemetry history">
              <State>Select an asset to inspect latency and packet loss history.</State>
            </Panel>
          ) : !telemetry.value ? (
            <Panel title={selectedAsset ? `Telemetry · ${selectedAsset.name}` : "Telemetry history"}>
              <State error={telemetry.error} retry={telemetry.refresh}>
                Loading telemetry history…
              </State>
            </Panel>
          ) : !telemetry.value.series.length ? (
            <Panel title={`Telemetry · ${telemetry.value.asset.name}`}>
              <State>
                No ICMP latency or packet-loss samples were reported for {telemetry.value.asset.name} in the selected{" "}
                {activeRange.label.toLowerCase()} window. Missing samples are shown as absent rather than zero.
              </State>
            </Panel>
          ) : (
            <>
              <div className="health-grid" aria-label="Telemetry summary">
                <div>
                  <span>Latest latency</span>
                  <strong>{formatLatencyMs(primarySeries?.latestLatencyMs)}</strong>
                  <small>
                    {primarySeries?.latestLatencyAt
                      ? date(primarySeries.latestLatencyAt)
                      : "No latency sample in window"}
                  </small>
                </div>
                <div>
                  <span>Latest packet loss</span>
                  <strong>{formatPacketLossPct(primarySeries?.latestPacketLossPct)}</strong>
                  <small>
                    {primarySeries?.latestPacketLossAt
                      ? date(primarySeries.latestPacketLossAt)
                      : "No packet-loss sample in window"}
                  </small>
                </div>
                <div>
                  <span>Reported samples</span>
                  <strong>
                    {charts.totalLatencySamples} / {charts.totalPacketLossSamples}
                  </strong>
                  <small>Latency / Packet-loss observations</small>
                </div>
                <div>
                  <span>Series &amp; buckets</span>
                  <strong>
                    {telemetry.value.series.length} {telemetry.value.series.length === 1 ? "series" : "series"}
                  </strong>
                  <small>
                    {telemetry.value.bucketCount} × {telemetry.value.bucketMinutes}m UTC buckets
                  </small>
                </div>
              </div>

              {telemetry.value.series.length > 1 && (
                <Panel title="Probe / target series">
                  <div className="actions" role="group" aria-label="Select telemetry series">
                    <Button
                      type="button"
                      size="sm"
                      variant={!activeSeriesKey ? "secondary" : "outline"}
                      aria-pressed={!activeSeriesKey}
                      onClick={() => setSelectedSeries("")}
                    >
                      All series ({telemetry.value.series.length})
                    </Button>
                    {telemetry.value.series.map(item => {
                      const key = seriesKey(item);
                      return (
                        <Button
                          key={key}
                          type="button"
                          size="sm"
                          variant={activeSeriesKey === key ? "secondary" : "outline"}
                          aria-pressed={activeSeriesKey === key}
                          onClick={() => setSelectedSeries(key)}
                        >
                          {seriesLabel(item)}
                        </Button>
                      );
                    })}
                  </div>
                </Panel>
              )}

              {charts.unavailableLossBuckets > 0 && (
                <div className="dep-map-banner dep-map-banner-warn" role="status">
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>
                    {charts.unavailableLossBuckets} bucket{charts.unavailableLossBuckets === 1 ? "" : "s"} contained
                    multiple packet-loss windows without packet counts and are marked unavailable rather than averaged.
                    Switch to Last 1 hour or Last 6 hours (1m buckets) to view raw per-window loss observations.
                  </span>
                </div>
              )}

              <Panel title={`Telemetry · ${telemetry.value.asset.name}`}>
                <p className="muted">
                  Latency uses mean of reported window averages ({telemetry.value.latencyAggregation}). Packet loss
                  preserves raw single-window observations ({telemetry.value.packetLossAggregation}). Empty buckets
                  remain gaps and are never rendered as zero.
                </p>

                {showTable ? (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">Bucket start (Bangkok)</th>
                          <th scope="col">Series</th>
                          <th scope="col">Latency</th>
                          <th scope="col">Packet loss</th>
                          <th scope="col">Samples (lat / loss)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {charts.visibleSeries.flatMap(series => {
                          const label = seriesLabel(series);
                          return series.buckets
                            .filter(b => b.latencySamples > 0 || b.packetLossSamples > 0)
                            .slice(-100)
                            .reverse()
                            .map(bucket => (
                              <tr key={seriesKey(series) + ":" + bucket.start}>
                                <td>{date(bucket.start)}</td>
                                <td>{label}</td>
                                <td>{formatLatencyMs(bucket.latencyMs)}</td>
                                <td>{formatPacketLossPct(bucket.packetLossPct, bucket.packetLossUnavailable)}</td>
                                <td>
                                  {bucket.latencySamples} / {bucket.packetLossSamples}
                                </td>
                              </tr>
                            ));
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="impact-charts">
                    <Panel title="Latency history (ms)">
                      {charts.latencyChart ? (
                        <TimeChart
                          data={charts.latencyChart}
                          display="line"
                          gaps
                          unit="ms"
                          fixedPercentage={false}
                          title="ICMP latency history in milliseconds"
                        />
                      ) : (
                        <State>No latency samples reported in this time range.</State>
                      )}
                    </Panel>
                    <Panel title="Packet loss history (%)">
                      {charts.packetLossChart ? (
                        <TimeChart
                          data={charts.packetLossChart}
                          display="line"
                          gaps
                          unit="%"
                          fixedPercentage
                          title="ICMP packet loss history in percent"
                        />
                      ) : (
                        <State>
                          {charts.unavailableLossBuckets > 0
                            ? "Packet-loss buckets in this range contain multiple windows without packet counts. Select Last 1 hour or Last 6 hours to inspect raw per-window loss."
                            : "No packet-loss samples reported in this time range."}
                        </State>
                      )}
                    </Panel>
                  </div>
                )}

                {primarySeries && (
                  <Fields
                    entries={[
                      ["Site", telemetry.value.asset.site],
                      ["Probe / target", seriesLabel(primarySeries)],
                      ["Source items", primarySeries.sourceKeys.join(", ") || "Not reported"],
                      ["Window (UTC)", `${telemetry.value.from} → ${telemetry.value.until}`],
                    ]}
                  />
                )}
              </Panel>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
