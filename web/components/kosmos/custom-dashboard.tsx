import { type KeyboardEvent, type ReactNode, useState } from "react";
import GridLayout, { type Layout, useContainerWidth } from "react-grid-layout";
import { getCompactor } from "react-grid-layout/core";
import { Grip, Pencil, Plus, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { request } from "./api";
import { columns, defaultLayout, findPlace, fits, maxRows, minimum, widgetIds, widgetTitles,
  type DashboardLayout, type Widget, type WidgetId } from "./dashboard-layout";

const compactor = getCompactor(null, false, true);
const route = "/overview/layout";
const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export function CustomDashboard({ initialLayout, widgets }: { initialLayout: DashboardLayout | null; widgets: Record<WidgetId, ReactNode> }) {
  const [saved, setSaved] = useState(initialLayout ?? defaultLayout);
  const [draft, setDraft] = useState<DashboardLayout | null>(null);
  const [selection, setSelection] = useState<WidgetId | "">("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { width, containerRef, mounted } = useContainerWidth();
  const breakpoint = width < 680 ? "mobile" : "desktop";
  const current = draft ?? saved;
  const items = [...current[breakpoint]].sort((a, b) => a.y - b.y || a.x - b.x);
  const available = widgetIds.filter(id => !current.desktop.some(item => item.id === id));

  function replaceItems(layout: Layout) {
    const items: Widget[] = layout.map(item => ({
      id: item.i as WidgetId, x: item.x, y: item.y, w: item.w, h: item.h,
    }));
    if (items.every(item => fits(item, items, columns[breakpoint]))) {
      setDraft(previous => previous && { ...previous, [breakpoint]: items });
      setError("");
    }
  }

  function adjust(event: KeyboardEvent<HTMLButtonElement>, item: Widget) {
    const direction = directions[event.key];
    if (!direction || !draft) return;
    event.preventDefault();
    const [dx, dy] = direction;
    const updated = event.shiftKey ? { ...item, w: item.w + dx, h: item.h + dy } :
      { ...item, x: item.x + dx, y: item.y + dy };
    if (!fits(updated, draft[breakpoint], columns[breakpoint])) {
      setNotice("The widget is at its size limit or would overlap another widget.");
      return;
    }
    setDraft({ ...draft, [breakpoint]: draft[breakpoint].map(w => w.id === item.id ? updated : w) });
    setNotice(`${widgetTitles[item.id]} at column ${updated.x + 1}, row ${updated.y + 1}, size ${updated.w} by ${updated.h}.`);
  }

  function add() {
    if (!selection || !draft) return;
    const desktop = findPlace(selection, draft.desktop, "desktop");
    const mobile = findPlace(selection, draft.mobile, "mobile");
    if (!desktop || !mobile) { setError("Make some space before adding another widget."); return; }
    setDraft({ desktop: [...draft.desktop, desktop], mobile: [...draft.mobile, mobile] });
    setSelection("");
    setNotice(`${widgetTitles[selection]} added.`);
  }

  function remove(id: WidgetId) {
    if (!draft) return;
    setDraft({ desktop: draft.desktop.filter(w => w.id !== id), mobile: draft.mobile.filter(w => w.id !== id) });
    setNotice(`${widgetTitles[id]} removed.`);
  }

  async function save() {
    if (!draft || saving) return;
    setSaving(true);
    setError("");
    try {
      await request(route, "PUT", draft);
      setSaved(draft);
      setDraft(null);
      setNotice("Dashboard layout saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the dashboard.");
    } finally { setSaving(false); }
  }

  return <section className="custom-overview" aria-label="Dashboard widgets">
    <div className="dashboard-toolbar">
      {draft ? <>
        <div className="dashboard-edit-controls">
          <select aria-label="Widget to add" value={selection} onChange={e => setSelection(e.target.value as WidgetId | "")}
            disabled={saving || !available.length}>
            <option value="">{available.length ? "Choose widget…" : "All widgets added"}</option>
            {available.map(id => <option key={id} value={id}>{widgetTitles[id]}</option>)}
          </select>
          <Button variant="outline" onClick={add} disabled={saving || !selection}><Plus />Add widget</Button>
          <Button variant="ghost" onClick={() => { setDraft(defaultLayout); setSelection(""); setNotice("Default layout restored in this draft."); }}
            disabled={saving}><RotateCcw />Reset to default</Button>
        </div>
        <div className="dashboard-edit-controls">
          <Button variant="ghost" onClick={() => { setDraft(null); setSelection(""); setNotice(""); setError(""); }} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save layout"}</Button>
        </div>
      </> : <Button variant="outline" onClick={() => { setDraft(saved); setSelection(""); setNotice(""); setError(""); }}>
        <Pencil />Customize dashboard
      </Button>}
    </div>
    {draft && <p className="dashboard-edit-help" id="dashboard-edit-help">
      Editing {breakpoint} layout. Drag a handle to move, or pull a corner to resize. Use arrow keys on a handle to move and Shift + arrow keys to resize.
    </p>}
    {notice && <p role="status" className="dashboard-notice">{notice}</p>}
    {error && <p role="alert" className="dashboard-notice error">{error}</p>}
    <div ref={containerRef} className={draft ? "dashboard-board dashboard-board-editing" : "dashboard-board"}>
      {mounted && items.length > 0 && <GridLayout
        width={width}
        layout={items.map(({ id, x, y, w, h }) => ({
          i: id, x, y, w, h, minW: minimum(id).w, minH: minimum(id).h, maxH: 60,
        }))}
        gridConfig={{ cols: columns[breakpoint], rowHeight: 15, margin: [8, 8], containerPadding: [0, 0], maxRows }}
        compactor={compactor}
        dragConfig={{ enabled: !!draft && !saving, handle: ".dashboard-grip" }}
        resizeConfig={{ enabled: !!draft && !saving, handles: ["se", "sw", "nw", "ne"] }}
        onDragStop={replaceItems}
        onResizeStop={replaceItems}
      >
        {items.map(item => <article key={item.id} className="dashboard-tile" aria-label={widgetTitles[item.id]}>
          {draft && <div className="dashboard-widget-tools">
            <button type="button" className="dashboard-grip" aria-label={"Move or resize " + widgetTitles[item.id]} aria-describedby="dashboard-edit-help"
              onKeyDown={event => adjust(event, item)} disabled={saving}><Grip size={16} /><span>{widgetTitles[item.id]}</span></button>
            <Button size="icon-sm" variant="ghost" aria-label={"Remove " + widgetTitles[item.id]} onClick={() => remove(item.id)} disabled={saving}><X /></Button>
          </div>}
          <div className="dashboard-tile-content">{widgets[item.id]}</div>
        </article>)}
      </GridLayout>}
      {items.length === 0 && <div className="state">Your dashboard is empty. Add a widget in Customize dashboard.</div>}
    </div>
  </section>;
}
