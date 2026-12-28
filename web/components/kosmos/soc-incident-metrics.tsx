import { useState } from "react";
import { Button } from "@/components/ui/button";
import { searchString, useRead, type Query } from "./api";
import { formatHours } from "./incident-analytics";
import { field, Panel, State } from "./shared";

type Response = { summary: {
  total: number; acknowledgedSampleCount: number; resolvedSampleCount: number;
  meanAcknowledgeSeconds: number | null; meanResolveSeconds: number | null;
} };

const validWindow = (from: string, until: string) => {
  const start = Date.parse(from), end = Date.parse(until);
  return start < end && end <= Date.now() && end - start <= 90 * 86_400_000;
};

function utcInput(time?: string) {
  if (!time || !Number.isFinite(Date.parse(time))) return "";
  return new Date(time).toISOString().slice(0, 19);
}

export function SocIncidentMetrics({ query, revision, onApply }: {
  query: Query; revision: number; onApply: (query: Query) => void;
}) {
  const [invalid, setInvalid] = useState(false);
  const { from = "", until = "", q = "", status = "", mine = "", demo = "", minPriority = "" } = query;
  const valid = validWindow(from, until);
  const { value, error, refresh } = useRead<Response>(
    valid ? "/incidents/metrics?" + searchString({ from, until, q, status, mine, demo, minPriority }) : null, revision);
  const summary = value?.summary;
  return <Panel title="Metrics across the report period">
    <p className="muted">Includes incidents opened in the selected UTC period, across all pages. Only acknowledged or resolved timestamps recorded by the end of the period contribute to each average.</p>
    <form className="filters" key={searchString({ from, until })} onSubmit={event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const start = field(data, "from") + "Z", end = field(data, "until") + "Z";
      const ok = validWindow(start, end);
      setInvalid(!ok);
      if (ok) onApply({ ...query, from: start, until: end, page: "" });
    }}>
      <label className="field"><span>Opened from (UTC)</span><input required type="datetime-local" name="from" step="1" defaultValue={utcInput(from)} /></label>
      <label className="field"><span>Opened before (UTC)</span><input required type="datetime-local" name="until" step="1" defaultValue={utcInput(until)} /></label>
      <Button type="submit" variant="outline">Apply report period</Button>
      {(from || until || invalid) && <Button type="button" variant="ghost" onClick={() => {
        setInvalid(false);
        onApply({ ...query, from: "", until: "", page: "" });
      }}>Clear period</Button>}
    </form>
    {(invalid || (!!from || !!until) && !valid) && <State error="Choose both UTC date bounds, no more than 90 days apart, ending no later than now." />}
    {valid && (error || !summary ? <State error={error} retry={refresh} /> : <div className="health-grid">
      <div><span>Matching incidents across pages</span><strong>{summary.total.toLocaleString()}</strong></div>
      <div><span>Mean time to acknowledge</span><strong>{formatHours(summary.meanAcknowledgeSeconds === null ? null : summary.meanAcknowledgeSeconds / 3600)}</strong>
        <small>{summary.acknowledgedSampleCount} eligible samples</small></div>
      <div><span>Mean time to resolve</span><strong>{formatHours(summary.meanResolveSeconds === null ? null : summary.meanResolveSeconds / 3600)}</strong>
        <small>{summary.resolvedSampleCount} eligible samples</small></div>
    </div>)}
  </Panel>;
}
