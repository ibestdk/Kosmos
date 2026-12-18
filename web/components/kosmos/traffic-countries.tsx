import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Country } from "./country";
import { type Navigate, type Query, date, searchString, useRead } from "./api";
import { Panel, Pill, State } from "./shared";

type CountrySource = { country?: string; source?: string; secondaryCountry?: string; secondarySource?: string };
type CountryData = { summaries: { country?: string; count: number; addresses: number }[];
  items: { ip: string; country?: string; total: number; blocked: number; last: string; countrySources?: CountrySource }[];
  page: number; totalAddresses: number; hasDatabase: boolean; maxMindAttribution: boolean; dbIpAttribution: boolean };

export function TrafficCountries({ query, navigate }: { query: Query; navigate: Navigate }) {
  const { value, error, refresh } = useRead<CountryData>("/traffic-countries?" + searchString({ country: query.country || "", page: query.page || "" }));
  const [copyStatus, setCopyStatus] = useState("");
  async function copyAddresses() {
    setCopyStatus("Loading IP addresses…");
    try {
      const response = await fetch("/api/v1/traffic-countries/export?" + new URLSearchParams({ country: query.country }), { credentials: "same-origin" });
      if (!response.ok) throw new Error("Could not retrieve IP addresses.");
      const text = await response.text();
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try { await navigator.clipboard.writeText(text); copied = true; } catch { /* Try the browser fallback. */ }
      }
      if (!copied) {
        const input = document.createElement("textarea");
        input.value = text;
        input.style.position = "fixed";
        input.style.opacity = "0";
        document.body.appendChild(input);
        input.select();
        copied = document.execCommand("copy");
        input.remove();
        if (!copied) throw new Error("Clipboard unavailable. Use Download instead.");
      }
      setCopyStatus("Copied all addresses for the selected country.");
    } catch (reason) { setCopyStatus(reason instanceof Error ? reason.message : "Copy failed."); }
  }
  const selected = query.country && query.country !== "unknown";
  return <><div className="page-heading"><h1>Traffic by country</h1></div>
    <div className="stack"><Panel title="Inbound firewall traffic · last 24 hours">
      {!value ? <State error={error} retry={refresh} /> : <>
        {!value.hasDatabase && <p>Configure a GeoIP database to identify countries.</p>}
        <p className="muted">Country lists use the first configured database that returns a result. Additional results are shown when available. Exports include every matching public IP observed within the last 24 hours.</p>
        <div className="actions"><button className="link-button" onClick={() => navigate("traffic-countries")}>All countries</button>
          {value.summaries.map(item => <button className="link-button" key={item.country || "unknown"}
            onClick={() => { setCopyStatus(""); navigate("traffic-countries", { country: item.country || "unknown" }); }}>
            <Country code={item.country} unknown="Unknown / private" /> · {item.count.toLocaleString()}
          </button>)}</div>
        {selected && <div className="actions">
          <Button type="button" onClick={copyAddresses}>Copy all IPs</Button>
          <Button variant="outline" nativeButton={false} render={<a href={"/api/v1/traffic-countries/export?" + new URLSearchParams({ country: query.country })} />}>Download IPs</Button>
          <span role="status">{copyStatus}</span>
        </div>}
        <p>{value.totalAddresses.toLocaleString()} addresses · page {value.page}</p>
        <div className="table-wrap"><table><thead><tr><th>Source IP</th><th>Country</th><th>Events</th><th>Blocked</th><th>Last seen</th><th>Investigate</th></tr></thead>
          <tbody>{value.items.map(row => <tr key={row.ip}><td>{row.ip}</td><td><Country code={row.country} unknown="Unknown / private" />
            {row.countrySources?.source && <div className="muted">{row.countrySources.source}</div>}
            {row.countrySources?.secondaryCountry && row.countrySources.secondarySource &&
              <div className="muted">{row.countrySources.secondarySource} · <Country code={row.countrySources.secondaryCountry} /></div>}
          </td><td>{row.total}</td><td><Pill tone={row.blocked ? "blocked" : "passed"}>{row.blocked}</Pill></td><td>{date(row.last)}</td><td><button className="link-button"
              onClick={() => navigate("investigation", { ip: row.ip })}>View IP</button></td></tr>)}</tbody></table></div>
        <div className="actions">
          <Button variant="outline" disabled={value.page <= 1} onClick={() => navigate("traffic-countries", { country: query.country || "", page: String(value.page - 1) })}>Previous</Button>
          <Button variant="outline" disabled={value.page * 500 >= value.totalAddresses} onClick={() => navigate("traffic-countries", { country: query.country || "", page: String(value.page + 1) })}>Next</Button>
        </div>
        {value.maxMindAttribution && <p>This product includes GeoLite2 data created by <a href="https://www.maxmind.com">MaxMind</a>.</p>}
        {value.dbIpAttribution && <p><a href="https://db-ip.com/">IP Geolocation by DB-IP</a></p>}
      </>}
    </Panel></div></>;
}
