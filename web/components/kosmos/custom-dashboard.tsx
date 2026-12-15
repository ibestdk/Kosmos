import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import GridLayout, { type Layout, useContainerWidth } from "react-grid-layout";
import { getCompactor } from "react-grid-layout/core";
import { ArrowUpToLine, Grip, Pencil, Plus, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { request } from "./api";
import { columns, defaultLayout, findPlace, fits, insertWidget, maxRows, minimum, widgetGroups, widgetTitles,
  type DashboardLayout, type Widget, type WidgetId } from "./dashboard-layout";

const compactor = getCompactor(null, true);
const route = "/overview/layout";
const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const rowHeight = 15;
const gap = 8;

function clientY(event: Event) {
  if (event instanceof MouseEvent) return event.clientY;
  if (event instanceof TouchEvent) return event.changedTouches[0]?.clientY;
}

function usePageDragScroll() {
  const offset = useRef(0);
  const drag = useRef<{ y: number; started: number; frame: number; board: HTMLElement } | null>(null);
  function stop() {
    const current = drag.current;
    if (!current) return;
    cancelAnimationFrame(current.frame);
    current.board.style.removeProperty("--dashboard-drag-scroll");
    drag.current = null;
  }
  useEffect(() => stop, []);
  function start(event: Event, element: HTMLElement | null) {
    const y = clientY(event);
    const board = element?.closest<HTMLElement>(".dashboard-board");
    if (y === undefined || !board || !element) return;
    stop();
    const current = { y, started: window.scrollY, frame: 0, board };
    let adjustment = 0;
    const scroll = () => {
      const edge = 48;
      const direction = current.y < edge ? -1 : current.y > window.innerHeight - edge ? 1 : 0;
      if (direction) window.scrollBy({ top: 16 * direction, behavior: "instant" });
      if (window.scrollY !== current.started || adjustment) {
        const top = Math.max(current.y - offset.current, board.getBoundingClientRect().top);
        adjustment += top - element.getBoundingClientRect().top;
        board.style.setProperty("--dashboard-drag-scroll", `${adjustment}px`);
      }
      current.frame = requestAnimationFrame(scroll);
    };
    drag.current = current;
    current.frame = requestAnimationFrame(scroll);
  }
  function track(event: Event) {
    const y = clientY(event);
    if (drag.current && y !== undefined) drag.current.y = y;
  }
  function finish(event: Event, fallback: number, height: number) {
    const current = drag.current;
    const y = clientY(event);
    stop();
    if (!current || current.started === window.scrollY || y === undefined) return fallback;
    const row = Math.round((y - current.board.getBoundingClientRect().top - offset.current) / (rowHeight + gap));
    return Math.min(maxRows - height, Math.max(0, row));
  }
  return { offset, start, track, finish };
}

export function CustomDashboard({ initialLayout, widgets, canAdd, startEditing = false }: {
  initialLayout: DashboardLayout | null; widgets: Record<WidgetId, ReactNode>; canAdd: (id: WidgetId) => boolean;
  startEditing?: boolean;
}) {
  const [saved, setSaved] = useState(initialLayout ?? defaultLayout);
  const [draft, setDraft] = useState<DashboardLayout | null>(startEditing ? initialLayout ?? defaultLayout : null);
  const [selection, setSelection] = useState<WidgetId | "">("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [gridVersion, resetGrid] = useState(0);
  const dragScroll = usePageDragScroll();
  const { width, containerRef, mounted } = useContainerWidth();
  const breakpoint = width < 680 ? "mobile" : "desktop";
  const current = draft ?? saved;
  const items = [...current[breakpoint]].sort((a, b) => a.y - b.y || a.x - b.x);
  const available = Object.values(widgetGroups).flat().filter(id => canAdd(id) && !current.desktop.some(item => item.id === id));

  function replaceItems(layout: Layout) {
    const items: Widget[] = layout.map(item => ({
      id: item.i as WidgetId, x: item.x, y: item.y, w: item.w, h: item.h,
    }));
    if (items.every(item => fits(item, items, columns[breakpoint]))) {
      setDraft(previous => previous && { ...previous, [breakpoint]: items });
      setError("");
    } else {
      setNotice("Resizing here would overlap another widget.");
      resetGrid(version => version + 1);
    }
  }

  function adjust(event: KeyboardEvent<HTMLButtonElement>, item: Widget) {
    const direction = directions[event.key];
    if (!draft) return;
    if (event.key === "Home") {
      event.preventDefault();
      move({ ...item, y: 0 });
      return;
    }
    if (!direction) return;
    event.preventDefault();
    const [dx, dy] = direction;
    const updated = event.shiftKey ? { ...item, w: item.w + dx, h: item.h + dy } :
      { ...item, x: item.x + dx, y: item.y + dy };
    if (!event.shiftKey) {
      move(updated);
      return;
    }
    if (!fits(updated, draft[breakpoint], columns[breakpoint])) {
      setNotice("The widget is at its size limit or would overlap another widget.");
      return;
    }
    setDraft({ ...draft, [breakpoint]: draft[breakpoint].map(w => w.id === item.id ? updated : w) });
    setNotice(`${widgetTitles[item.id]} at column ${updated.x + 1}, row ${updated.y + 1}, size ${updated.w} by ${updated.h}.`);
  }

  function move(updated: Widget) {
    if (!draft) return;
    const positions = insertWidget(updated, draft[breakpoint], columns[breakpoint]);
    if (!positions) {
      setNotice("There is no room at that position.");
      resetGrid(version => version + 1);
      return;
    }
    setDraft({ ...draft, [breakpoint]: positions });
    setNotice(`${widgetTitles[updated.id]} moved to row ${updated.y + 1}.`);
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
            {Object.entries(widgetGroups).map(([group, ids]) => {
              const choices = ids.filter(id => available.includes(id));
              return choices.length > 0 && <optgroup key={group} label={group}>
                {choices.map(id => <option key={id} value={id}>{widgetTitles[id]}</option>)}
              </optgroup>;
            })}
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
      Editing {breakpoint} layout. Drop a widget over another to move it down. Use arrow keys to move, Home to move to the top, or Shift + arrow keys to resize.
    </p>}
    {notice && <p role="status" className="dashboard-notice">{notice}</p>}
    {error && <p role="alert" className="dashboard-notice error">{error}</p>}
    <div ref={containerRef} className={draft ? "dashboard-board dashboard-board-editing" : "dashboard-board"}>
      {mounted && items.length > 0 && <GridLayout
        key={gridVersion}
        width={width}
        layout={items.map(({ id, x, y, w, h }) => ({
          i: id, x, y, w, h, minW: minimum(id).w, minH: minimum(id).h, maxH: 60,
        }))}
        gridConfig={{ cols: columns[breakpoint], rowHeight, margin: [gap, gap], containerPadding: [0, 0], maxRows }}
        compactor={compactor}
        dragConfig={{ enabled: !!draft && !saving, handle: ".dashboard-grip" }}
        resizeConfig={{ enabled: !!draft && !saving, handles: ["se", "sw", "nw", "ne"] }}
        onDragStart={(_, old, next, placeholder, event, element) => dragScroll.start(event, element)}
        onDrag={(_, old, next, placeholder, event) => dragScroll.track(event)}
        onDragStop={(_, __, position, ___, event) => {
          const row = dragScroll.finish(event, position?.y ?? 0, position?.h ?? 0);
          const item = items.find(widget => widget.id === position?.i);
          if (item && position) move({ ...item, x: position.x, y: row });
        }}
        onResizeStop={replaceItems}
      >
        {items.map(item => <article key={item.id} className="dashboard-tile" aria-label={widgetTitles[item.id]}>
          {draft && <div className="dashboard-widget-tools">
            <button type="button" className="dashboard-grip" aria-label={"Move or resize " + widgetTitles[item.id]} aria-describedby="dashboard-edit-help"
              onPointerDown={event => { dragScroll.offset.current = event.clientY -
                (event.currentTarget.closest("article")?.getBoundingClientRect().top ?? event.clientY); }}
              onKeyDown={event => adjust(event, item)} disabled={saving}><Grip size={16} /><span>{widgetTitles[item.id]}</span></button>
            <Button size="icon-sm" variant="ghost" aria-label={"Move " + widgetTitles[item.id] + " to top"}
              onClick={() => move({ ...item, y: 0 })} disabled={saving || item.y === 0}><ArrowUpToLine /></Button>
            <Button size="icon-sm" variant="ghost" aria-label={"Remove " + widgetTitles[item.id]} onClick={() => remove(item.id)} disabled={saving}><X /></Button>
          </div>}
          <div className="dashboard-tile-content">{widgets[item.id]}</div>
        </article>)}
      </GridLayout>}
      {items.length === 0 && <div className="state">Your dashboard is empty. Add a widget in Customize dashboard.</div>}
    </div>
  </section>;
}
