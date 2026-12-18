import { type Navigate, type Query, date, searchString, useRead } from "./api";
import { Panel, State } from "./shared";

type CountryData = { summaries: { country?: string; count: number; addresses: number }[];
  items: { ip: string; country?: string; total: number; blocked: number; last: string }[];
  truncated: boolean; totalAddresses: number; hasDatabase: boolean; dbIpAttribution: boolean };
const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

export function TrafficCountries({ query, navigate }: { query: Query; navigate: Navigate }) {
  const { value, error, refresh } = useRead<CountryData>("/traffic-countries?" + searchString({ country: query.country || "" }));
  return <><div className="page-heading"><h1>Traffic by country</h1></div>
    <div className="stack"><Panel title="Inbound firewall traffic · last 24 hours">
      {!value ? <State error={error} retry={refresh} /> : <>
        {!value.hasDatabase && <p>Configure a GeoIP database to identify countries.</p>}
        <div className="actions"><button className="link-button" onClick={() => navigate("traffic-countries")}>All countries</button>
          {value.summaries.map(item => <button className="link-button" key={item.country || "unknown"}
            onClick={() => navigate("traffic-countries", { country: item.country || "unknown" })}>
            {item.country ? names.of(item.country) || item.country : "Unknown / private"} · {item.count.toLocaleString()}
          </button>)}</div>
        {value.truncated && <p>Showing totals for the top 10,000 source addresses.</p>}
        <p>{value.totalAddresses.toLocaleString()} addresses · showing up to 500</p>
        <div className="table-wrap"><table><thead><tr><th>Source IP</th><th>Country</th><th>Events</th><th>Blocked</th><th>Last seen</th><th>Investigate</th></tr></thead>
          <tbody>{value.items.map(row => <tr key={row.ip}><td>{row.ip}</td><td>{row.country ? names.of(row.country) || row.country : "Unknown / private"}</td>
            <td>{row.total}</td><td>{row.blocked}</td><td>{date(row.last)}</td><td><button className="link-button"
              onClick={() => navigate("investigation", { ip: row.ip })}>View IP</button></td></tr>)}</tbody></table></div>
        {value.dbIpAttribution && <p><a href="https://db-ip.com/">IP Geolocation by DB-IP</a></p>}
      </>}
    </Panel></div></>;
}
