import { useState } from "react";
import { Button } from "@/components/ui/button";
import { date, levels, request, searchString, useRead, type Alert, type Page } from "./api";
import { ActionForm, Paging, Pill, State, field } from "./shared";

export function IncidentAlertPicker({ id, demo, linked, revision, onSaved }: {
  id: string; demo: boolean; linked: Alert[]; revision: number; onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Alert[]>([]);
  const results = useRead<Page<Alert>>(open ? "/alerts?" + searchString({ q, page: String(page) }) : null, revision);
  const linkedIds = new Set(linked.map(alert => alert.id));
  const max = Math.max(0, Math.min(100, 200 - linkedIds.size));
  const selection = selected.filter(alert => !linkedIds.has(alert.id));
  const available = results.value?.items.filter(alert => !!alert.demo === demo && !linkedIds.has(alert.id)) ?? [];
  function reset() {
    setOpen(false);
    setQuery("");
    setPage(1);
    setSelected([]);
  }

  if (!open) return <Button type="button" variant="outline" disabled={max === 0} onClick={() => setOpen(true)}>Find alerts to link</Button>;
  return <section className="stack" aria-label="Find alerts to link">
    <form className="filters" onSubmit={event => {
      event.preventDefault();
      setQuery(field(new FormData(event.currentTarget), "q"));
      setPage(1);
    }}>
      <label className="field"><span>Search alerts</span><input name="q" type="search" maxLength={200} placeholder="Title, description or agent" /></label>
      <Button type="submit" variant="outline">Search</Button>
      <Button type="button" variant="ghost" onClick={reset}>Close picker</Button>
    </form>
    {results.error || !results.value ? <State error={results.error} retry={results.refresh} /> : <>
      <p className="muted">Only alerts from the same environment that are not already linked to this incident can be selected.</p>
      {available.length ? <div className="mini-list">{available.map(alert => {
        const checked = selection.some(item => item.id === alert.id);
        return <label key={alert.id}>
          <input type="checkbox" checked={checked} disabled={!checked && selection.length >= max}
            onChange={() => setSelected(items => checked ? items.filter(item => item.id !== alert.id) : [...items, alert])} />
          <span> {alert.title} · {alert.source} · {alert.site} · {date(alert.lastSeen)} </span><Pill>{levels[alert.severity]}</Pill>
        </label>;
      })}</div> : <State>No eligible alerts on this page.</State>}
      <Paging data={results.value} onPage={setPage} />
    </>}
    <p role="status">{selection.length} of {max} alerts selected</p>
    {selection.length > 0 && <div className="actions">{selection.map(alert =>
      <Button key={alert.id} type="button" variant="ghost" onClick={() => setSelected(items => items.filter(item => item.id !== alert.id))}>Remove {alert.title}</Button>)}</div>}
    {selection.length > 0 && selection.length <= max && <ActionForm submit="Link selected alerts"
      onSubmit={() => request("/incidents/" + id, "POST", { alertIds: selection.map(alert => alert.id) })}
      onSaved={() => { reset(); onSaved(); }} />}
  </section>;
}
