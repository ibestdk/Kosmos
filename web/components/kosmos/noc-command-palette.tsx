"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Compass, Layers, Search, Server, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request, type Asset, type Incident, type Navigate, type Page, type User } from "./api";
import { canOpenNoc, nocGroups, type NocPage } from "./noc-routes";

type PaletteItem = {
  id: string;
  kind: "Menu" | "Asset" | "Service" | "Incident";
  title: string;
  subtitle: string;
  run: () => void;
};

type ServiceSummary = { service: { id: string; name: string; site: string; status: string } };

export function NocCommandPalette({
  open,
  onClose,
  role,
  openPage,
  navigate,
}: {
  open: boolean;
  onClose: () => void;
  role: User["role"];
  openPage: (page: NocPage) => void;
  navigate: Navigate;
}) {
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [services, setServices] = useState<ServiceSummary[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => {
      setQuery("");
      setSelectedIdx(0);
      inputRef.current?.focus();
    });
    let active = true;
    void Promise.all([
      request<Page<Asset>>("/assets?pageSize=40").catch(() => null),
      request<ServiceSummary[]>("/operations/services").catch(() => null),
      request<Page<Incident>>("/incidents?pageSize=25").catch(() => null),
    ]).then(([a, s, i]) => {
      if (!active) return;
      if (a?.items) setAssets(a.items);
      if (Array.isArray(s)) setServices(s);
      if (i?.items) setIncidents(i.items);
    });
    return () => { active = false; };
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [];
    for (const group of nocGroups) {
      for (const page of group.pages) {
        if (!canOpenNoc(page, role)) continue;
        items.push({
          id: "menu:" + page.path,
          kind: "Menu",
          title: page.title,
          subtitle: `NOC › ${group.title}`,
          run: () => openPage(page),
        });
      }
    }
    for (const asset of assets) {
      items.push({
        id: "asset:" + asset.id,
        kind: "Asset",
        title: asset.name,
        subtitle: `${asset.site} · ${asset.status}`,
        run: () => navigate("asset", { id: asset.id }),
      });
    }
    for (const row of services) {
      items.push({
        id: "svc:" + row.service.id,
        kind: "Service",
        title: row.service.name,
        subtitle: `${row.service.site} · ${row.service.status}`,
        run: () => navigate("operations", { tab: "Service health", service: row.service.id }),
      });
    }
    for (const inc of incidents) {
      items.push({
        id: "inc:" + inc.id,
        kind: "Incident",
        title: inc.title,
        subtitle: `${inc.status} · Priority ${inc.priority}`,
        run: () => navigate("incident", { id: inc.id }),
      });
    }
    return items;
  }, [role, assets, services, incidents, openPage, navigate]);

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return allItems.slice(0, 24);
    return allItems
      .filter(item => {
        const hay = `${item.title} ${item.subtitle} ${item.kind}`.toLowerCase();
        return terms.every(t => hay.includes(t));
      })
      .slice(0, 24);
  }, [allItems, query]);

  const safeIdx = filtered.length ? Math.min(selectedIdx, filtered.length - 1) : 0;

  if (!open) return null;

  function choose(item: PaletteItem) {
    onClose();
    item.run();
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIdx(i => (filtered.length ? (i + 1) % filtered.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIdx(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
    } else if (event.key === "Enter" && filtered[safeIdx]) {
      event.preventDefault();
      choose(filtered[safeIdx]);
    }
  }

  const iconFor = (kind: PaletteItem["kind"]) => {
    if (kind === "Asset") return <Server size={14} aria-hidden="true" />;
    if (kind === "Service") return <Layers size={14} aria-hidden="true" />;
    if (kind === "Incident") return <TriangleAlert size={14} aria-hidden="true" />;
    return <Compass size={14} aria-hidden="true" />;
  };

  return (
    <div className="noc-palette-backdrop" onClick={onClose}>
      <div
        className="noc-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Quick navigation"
        onClick={e => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="noc-palette-head">
          <Search size={16} aria-hidden="true" />
          <Input
            ref={inputRef}
            type="search"
            aria-label="Jump to NOC menu, asset, service, or incident"
            placeholder="Jump to any of 101 NOC menus, assets, services, or incidents…"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
          />
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Close quick navigation" onClick={onClose}>
            <X size={15} />
          </Button>
        </div>
        <div className="noc-palette-list" role="listbox" aria-label="Navigation results">
          {!filtered.length ? (
            <p className="muted noc-palette-empty">No matching menus, assets, services, or incidents.</p>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={idx === safeIdx}
                className={`noc-palette-item${idx === safeIdx ? " is-selected" : ""}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => choose(item)}
              >
                <span className="noc-palette-kind">{iconFor(item.kind)}</span>
                <span className="noc-palette-text">
                  <strong>{item.title}</strong>
                  <small>{item.subtitle}</small>
                </span>
                <span className="noc-palette-tag">{item.kind}</span>
              </button>
            ))
          )}
        </div>
        <div className="noc-palette-foot">
          <span>↑↓ Navigate</span>
          <span>↵ Open</span>
          <span>Esc Close</span>
        </div>
      </div>
    </div>
  );
}
