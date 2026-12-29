import { type FormEvent, type ReactNode, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { type Activity, type Page, date } from "./api";
import { notifyError, notifySuccess } from "./toast";

export function Panel({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <Card className="panel"><div className="panel-head"><h2>{title}</h2>{action}</div><div className="panel-body">{children}</div></Card>;
}

export function State({ error, retry, children }: { error?: string; retry?: () => void; children?: ReactNode }) {
  return <div className={error ? "state error" : "state"} role={error ? "alert" : "status"}>
    {error || children || "Loading…"}
    {error && retry && <Button size="sm" variant="outline" onClick={retry}><RefreshCw />Retry</Button>}
  </div>;
}

export function Pill({ children, tone }: { children: ReactNode; tone?: string }) {
  const raw = String(children);
  const status = raw.match(/^(?:HTTP )?([1-5])[0-9]{2}$/);
  const value = tone || (status ? status[1] === "5" ? "failed" : status[1] === "4" ? "medium" : status[1] === "2" ? "success" : "low" : raw);
  return <Badge variant="outline" className="pill" data-tone={value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}>
    <span aria-hidden className="dot" />{children}
  </Badge>;
}

export function Back({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <Button size="sm" variant="ghost" onClick={onClick}><ArrowLeft />{children}</Button>;
}

export function Paging<T>({ data, onPage }: { data: Page<T>; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  return <div className="pagination"><span>{data.total.toLocaleString()} records</span>
    <div><Button size="icon-sm" aria-label="Previous page" variant="outline" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}><ChevronLeft /></Button>
      <span>Page {data.page} of {pages}</span>
      <Button size="icon-sm" aria-label="Next page" variant="outline" disabled={data.page >= pages} onClick={() => onPage(data.page + 1)}><ChevronRight /></Button></div>
  </div>;
}

export function Field({ label, name, type = "text", value, required, placeholder }: { label: string; name: string;
  type?: string; value?: string | number; required?: boolean; placeholder?: string }) {
  return <label className="field"><span>{label}</span><Input name={name} type={type} defaultValue={value}
    required={required} placeholder={placeholder} autoComplete={type === "password" ? "new-password" : "off"} /></label>;
}

export function Choice({ label, name, options, value, optional }: { label: string; name: string;
  options: (string | [string, string])[]; value?: string; optional?: string }) {
  return <label className="field"><span>{label}</span><select name={name} defaultValue={value}>
    {optional !== undefined && <option value="">{optional}</option>}
    {options.map(item => { const [key, text] = typeof item === "string" ? [item, item] : item;
      return <option value={key} key={key}>{text}</option>; })}
  </select></label>;
}

export function ActionForm({ children, submit, onSubmit, onSaved, className = "form-grid" }: { children?: ReactNode;
  submit: string; onSubmit: (form: FormData) => Promise<unknown>; onSaved?: () => void; className?: string }) {
  const [status, set] = useState({ busy: false, error: "", success: false });
  async function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    set({ busy: true, error: "", success: false });
    try {
      await onSubmit(form);
      set({ busy: false, error: "", success: true });
      notifySuccess(`${submit} completed.`);
      onSaved?.();
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Request failed.";
      set({ busy: false, error: msg, success: false });
      notifyError(msg, `${submit} failed`);
    }
  }
  return <form className={className} onSubmit={handle}>{children}
    <div className="form-actions"><Button type="submit" disabled={status.busy}>{status.busy ? "Working…" : submit}</Button>
      {status.success && <span role="status" className="muted">Saved</span>}
    </div></form>;
}

export const field = (form: FormData, name: string) => String(form.get(name) || "").trim();
export const optional = (form: FormData, name: string) => field(form, name) || undefined;

export function Timeline({ items }: { items: Activity[] }) {
  if (!items.length) return <State>No activity yet.</State>;
  return <ul className="timeline">{items.map(x => <li key={x.id}>
    <div><strong>{x.action}</strong> <span className="muted">by {x.actor}</span></div>
    {x.detail && <p>{x.detail}</p>}<time>{date(x.at)}</time>
  </li>)}</ul>;
}

export function Fields({ entries }: { entries: [string, ReactNode][] }) {
  return <dl className="details">{entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}</dl>;
}
