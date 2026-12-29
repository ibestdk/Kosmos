"use client";

import { useMemo, useState } from "react";
import { Check, Copy, Download, EyeOff, Globe2, Search, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Country, IpWithFlag, countryName } from "./country";
import { copyToClipboard } from "./clipboard";
import { type Navigate, type Query, date, searchString, useRead } from "./api";
import { Panel, Pill, State } from "./shared";
import { notifyError, notifySuccess } from "./toast";

type CountrySource = { country?: string; source?: string; secondaryCountry?: string; secondarySource?: string };
type CountryData = {
  summaries: { country?: string; count: number; addresses: number }[];
  items: { ip: string; country?: string; total: number; blocked: number; last: string; countrySources?: CountrySource }[];
  page: number;
  totalAddresses: number;
  hasDatabase: boolean;
  maxMindAttribution: boolean;
  dbIpAttribution: boolean;
};

function isLocalOrPrivateIp(ip: string): boolean {
  const s = ip.trim().toLowerCase();
  if (s.startsWith("fe80:") || s.startsWith("fc") || s.startsWith("fd") || s === "::1") return true;
  if (s.startsWith("10.") || s.startsWith("192.168.") || s.startsWith("127.") || s.startsWith("169.254.")) return true;
  if (s.startsWith("172.")) {
    const second = Number.parseInt(s.split(".")[1] || "0", 10);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

export function TrafficCountries({ query, navigate }: { query: Query; navigate: Navigate }) {
  const { value, error, refresh } = useRead<CountryData>(
    "/traffic-countries?" + searchString({ country: query.country || "", page: query.page || "" }),
  );
  const [countrySearch, setCountrySearch] = useState("");
  const [showAllCountries, setShowAllCountries] = useState(false);
  const [hideLocal, setHideLocal] = useState(true);
  const [copiedIp, setCopiedIp] = useState("");
  const [copyingAll, setCopyingAll] = useState(false);

  const selected = query.country && query.country !== "unknown";
  const activeCountry = query.country || "";

  const analytics = useMemo(() => {
    const summaries = value?.summaries ?? [];
    const totalEvents = summaries.reduce((acc, s) => acc + s.count, 0);
    const knownCountries = summaries.filter(s => Boolean(s.country));
    const top10 = (hideLocal ? knownCountries : summaries).slice(0, 10);
    const maxTop = Math.max(1, top10[0]?.count ?? 1);
    const term = countrySearch.trim().toLowerCase();
    const filteredSummaries = (hideLocal ? knownCountries : summaries).filter(item => {
      if (!term) return true;
      const code = (item.country || "unknown").toLowerCase();
      const name = item.country ? countryName(item.country).toLowerCase() : "unknown private";
      return code.includes(term) || name.includes(term);
    });
    const visibleItems = (value?.items ?? []).filter(row => {
      if (!hideLocal || activeCountry === "unknown") return true;
      return !isLocalOrPrivateIp(row.ip);
    });
    const pageEvents = visibleItems.reduce((acc, r) => acc + r.total, 0);
    const pageBlocked = visibleItems.reduce((acc, r) => acc + r.blocked, 0);
    const blockRate = pageEvents > 0 ? Math.round((pageBlocked / pageEvents) * 1000) / 10 : 0;
    const topCountry = knownCountries[0];

    return { totalEvents, knownCount: knownCountries.length, top10, maxTop, filteredSummaries, visibleItems, blockRate, topCountry };
  }, [value, hideLocal, countrySearch, activeCountry]);

  async function copyAddresses() {
    if (!query.country) return;
    setCopyingAll(true);
    try {
      const response = await fetch("/api/v1/traffic-countries/export?" + new URLSearchParams({ country: query.country }), { credentials: "same-origin" });
      if (!response.ok) throw new Error("Could not retrieve IP addresses.");
      const text = await response.text();
      const ok = await copyToClipboard(text);
      if (!ok) throw new Error("Clipboard unavailable. Use Download instead.");
      notifySuccess(`Copied all public IPs for ${countryName(query.country)}.`);
    } catch (reason) {
      notifyError(reason instanceof Error ? reason.message : "Copy failed.");
    } finally {
      setCopyingAll(false);
    }
  }

  async function handleCopyIp(ip: string) {
    const ok = await copyToClipboard(ip);
    if (ok) {
      setCopiedIp(ip);
      notifySuccess(`Copied ${ip}`);
      window.setTimeout(() => setCopiedIp(cur => (cur === ip ? "" : cur)), 1600);
    } else {
      notifyError("Clipboard copy failed.");
    }
  }

  const displayedChips = countrySearch.trim() || showAllCountries
    ? analytics.filteredSummaries
    : analytics.filteredSummaries.slice(0, 15);

  return (
    <div className="stack">
      <div className="page-heading">
        <div>
          <h1>Traffic by country</h1>
          <p>Inbound OPNsense firewall traffic by GeoIP origin · last 24 hours</p>
        </div>
        <div className="actions">
          <Button
            type="button"
            size="sm"
            variant={hideLocal ? "secondary" : "outline"}
            onClick={() => setHideLocal(v => !v)}
          >
            <EyeOff size={14} aria-hidden="true" />
            {hideLocal ? "Hiding private / fe80::" : "Showing private / fe80::"}
          </Button>
          {selected && (
            <>
              <Button type="button" size="sm" variant="outline" disabled={copyingAll} onClick={() => void copyAddresses()}>
                <Copy size={14} aria-hidden="true" />
                {copyingAll ? "Copying…" : "Copy all IPs (Alias)"}
              </Button>
              <Button
                variant="outline"
                size="sm"
                nativeButton={false}
                render={<a href={"/api/v1/traffic-countries/export?" + new URLSearchParams({ country: query.country })} />}
              >
                <Download size={14} aria-hidden="true" /> Download IPs
              </Button>
            </>
          )}
        </div>
      </div>

      {!value ? (
        <Panel title="Inbound firewall traffic · last 24 hours"><State error={error} retry={refresh} /></Panel>
      ) : (
        <>
          {!value.hasDatabase && <State error="Configure a GeoIP database to identify countries." />}

          <div className="kpis">
            <div className="metric-card"><span>Inbound events (24h)</span><strong>{analytics.totalEvents.toLocaleString()}</strong></div>
            <div className="metric-card"><span>Unique source IPs</span><strong>{value.totalAddresses.toLocaleString()}</strong></div>
            <div className="metric-card"><span>Observed countries</span><strong>{analytics.knownCount.toLocaleString()}</strong></div>
            <div className="metric-card">
              <span>Top origin / page block %</span>
              <strong>
                {analytics.topCountry?.country ? countryName(analytics.topCountry.country) : "—"}
                <small className="muted" style={{ fontSize: ".75rem", marginLeft: ".4rem" }}>{analytics.blockRate}% blocked</small>
              </strong>
            </div>
          </div>

          <div className="country-analytics-grid">
            <Panel title="Top 10 origin countries" action={<span className="muted">Click bar to filter</span>}>
              {analytics.top10.length === 0 ? (
                <State>No country traffic observed in the last 24 hours.</State>
              ) : (
                <div className="country-bar-list">
                  {analytics.top10.map(item => {
                    const key = item.country || "unknown";
                    const pct = Math.max(2, Math.round((item.count / analytics.maxTop) * 100));
                    const isActive = activeCountry === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        className={`country-bar-row${isActive ? " is-active" : ""}`}
                        onClick={() => navigate("traffic-countries", isActive ? {} : { country: key })}
                      >
                        <span className="country-bar-label"><Country code={item.country} unknown="Unknown / private" /></span>
                        <span className="country-bar-track"><span className="country-bar-fill" style={{ width: `${pct}%` }} /></span>
                        <strong className="cell-nowrap">{item.count.toLocaleString()}</strong>
                      </button>
                    );
                  })}
                </div>
              )}
            </Panel>

            <Panel
              title="Filter by country"
              action={
                activeCountry ? (
                  <Button type="button" size="xs" variant="ghost" onClick={() => navigate("traffic-countries")}>
                    Reset filter
                  </Button>
                ) : (
                  <span className="muted">{analytics.filteredSummaries.length} countries</span>
                )
              }
            >
              <div className="filter-bar-compact" style={{ marginBottom: ".65rem" }}>
                <Search size={14} className="muted" aria-hidden="true" />
                <Input
                  type="search"
                  value={countrySearch}
                  onChange={e => setCountrySearch(e.target.value)}
                  placeholder="Search country name or code (e.g. Germany, US)…"
                  aria-label="Search countries"
                />
              </div>
              <div className="country-chip-grid">
                <button
                  type="button"
                  className={`country-chip${!activeCountry ? " is-active" : ""}`}
                  onClick={() => navigate("traffic-countries")}
                >
                  <Globe2 size={13} aria-hidden="true" />
                  <span>All countries</span>
                  <span className="country-chip-count">{analytics.totalEvents.toLocaleString()}</span>
                </button>
                {displayedChips.map(item => {
                  const key = item.country || "unknown";
                  const isActive = activeCountry === key;
                  return (
                    <button
                      type="button"
                      key={key}
                      className={`country-chip${isActive ? " is-active" : ""}`}
                      onClick={() => navigate("traffic-countries", { country: key })}
                    >
                      <Country code={item.country} unknown="Unknown / private" />
                      <span className="country-chip-count">{item.count.toLocaleString()}</span>
                    </button>
                  );
                })}
              </div>
              {!countrySearch.trim() && analytics.filteredSummaries.length > 15 && (
                <div style={{ marginTop: ".6rem" }}>
                  <Button type="button" size="xs" variant="outline" onClick={() => setShowAllCountries(s => !s)}>
                    {showAllCountries ? "Show top 15" : `Show all ${analytics.filteredSummaries.length} countries`}
                  </Button>
                </div>
              )}
            </Panel>
          </div>

          <Panel
            title={activeCountry ? `Observed IPs · ${activeCountry === "unknown" ? "Unknown / private" : countryName(activeCountry)}` : "Observed source IP addresses"}
            action={
              <span className="muted">
                Showing {analytics.visibleItems.length.toLocaleString()} of {value.totalAddresses.toLocaleString()} addresses · page {value.page}
              </span>
            }
          >
            {analytics.visibleItems.length === 0 ? (
              <State>No matching IP addresses on this page. Try disabling the private/fe80:: filter or choosing another country.</State>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Source IP</th>
                      <th>Country / GeoIP</th>
                      <th>Events</th>
                      <th>Blocked &amp; Rate</th>
                      <th>Last seen</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analytics.visibleItems.map(row => {
                      const pct = row.total > 0 ? Math.round((row.blocked / row.total) * 100) : 0;
                      const barTone = pct >= 90 ? "#fb7185" : pct > 0 ? "#fbbf24" : "#34d399";
                      return (
                        <tr key={row.ip}>
                          <td className="cell-nowrap">
                            <div className="actions" style={{ gap: ".35rem" }}>
                              <IpWithFlag ip={row.ip} country={row.country} />
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                aria-label={`Copy ${row.ip}`}
                                onClick={() => void handleCopyIp(row.ip)}
                              >
                                {copiedIp === row.ip ? <Check size={12} /> : <Copy size={12} />}
                              </Button>
                            </div>
                          </td>
                          <td>
                            <Country code={row.country} unknown="Unknown / private" />
                            {row.countrySources?.source && <div className="muted">{row.countrySources.source}</div>}
                            {row.countrySources?.secondaryCountry && row.countrySources.secondarySource && (
                              <div className="muted">{row.countrySources.secondarySource} · <Country code={row.countrySources.secondaryCountry} /></div>
                            )}
                          </td>
                          <td className="cell-nowrap"><strong>{row.total.toLocaleString()}</strong></td>
                          <td className="cell-nowrap">
                            <div className="block-rate-cell">
                              <Pill tone={row.blocked ? "blocked" : "passed"}>{row.blocked.toLocaleString()}</Pill>
                              <span className="block-rate-bar">
                                <span style={{ width: `${pct}%`, background: barTone }} />
                              </span>
                              <small className="muted">{pct}%</small>
                            </div>
                          </td>
                          <td className="cell-nowrap">{date(row.last)}</td>
                          <td className="cell-nowrap">
                            <Button type="button" size="xs" variant="outline" onClick={() => navigate("investigation", { ip: row.ip })}>
                              <ShieldAlert size={12} aria-hidden="true" /> Investigate IP
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="actions" style={{ marginTop: ".75rem", justifyContent: "space-between" }}>
              <div className="actions">
                <Button variant="outline" size="sm" disabled={value.page <= 1} onClick={() => navigate("traffic-countries", { country: query.country || "", page: String(value.page - 1) })}>Previous</Button>
                <Button variant="outline" size="sm" disabled={value.page * 500 >= value.totalAddresses} onClick={() => navigate("traffic-countries", { country: query.country || "", page: String(value.page + 1) })}>Next</Button>
              </div>
              <div className="muted" style={{ fontSize: ".74rem" }}>
                {value.maxMindAttribution && <span>GeoLite2 by <a href="https://www.maxmind.com">MaxMind</a> · </span>}
                {value.dbIpAttribution && <a href="https://db-ip.com/">IP Geolocation by DB-IP</a>}
              </div>
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}
