"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, LayoutGrid, List, MoveLeft, Pin, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRead, type User } from "./api";
import { canOpenNoc, nocGroups, nocPages, type NocPage } from "./noc-routes";

type NavCounts = {
  activeAlerts: number;
  openIncidents: number;
  activeMaintenance: number;
  pendingApprovals: number | null;
};

const PINNED_KEY = "kosmos.noc.pinned";

export function NocSidebar({ active, role, revision = 0, openPage, exit, expand }: {
  active: NocPage;
  role: User["role"];
  revision?: number;
  openPage: (page: NocPage) => void;
  exit: () => void;
  expand: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [pinned, setPinned] = useState<string[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const initial = nocGroups.find(group => group.pages.some(page => page.path === active.path))?.title;
    return initial ? { [initial]: true } : {};
  });
  const [closedActive, setClosedActive] = useState<{ path: string; group: string } | null>(null);
  const counts = useRead<NavCounts>("/noc/nav-counts", revision);

  useEffect(() => {
    queueMicrotask(() => {
      try {
        const saved = JSON.parse(localStorage.getItem(PINNED_KEY) || "[]");
        if (Array.isArray(saved)) setPinned(saved.filter(x => typeof x === "string"));
      } catch {
        // Ignore malformed local storage
      }
    });
  }, []);

  function togglePin(path: string) {
    setPinned(prev => {
      const next = prev.includes(path) ? prev.filter(p => p !== path) : [...prev, path];
      try { localStorage.setItem(PINNED_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }

  const badgeFor = (title: string): number | null => {
    if (!counts.value) return null;
    if (title === "Active Alerts" && counts.value.activeAlerts > 0) return counts.value.activeAlerts;
    if (title === "All Incidents" && counts.value.openIncidents > 0) return counts.value.openIncidents;
    if (title === "Maintenance Calendar" && counts.value.activeMaintenance > 0) return counts.value.activeMaintenance;
    if (title === "Approval Requests" && counts.value.pendingApprovals && counts.value.pendingApprovals > 0) {
      return counts.value.pendingApprovals;
    }
    return null;
  };

  const normalizedFilter = filter.trim().toLowerCase();

  const pinnedPages = useMemo(
    () => pinned
      .map(path => nocPages.find(p => p.path === path))
      .filter((p): p is NocPage => Boolean(p && canOpenNoc(p, role))),
    [pinned, role],
  );

  function renderPageRow(page: NocPage, keyPrefix = "") {
    const badge = badgeFor(page.title);
    const isPinned = pinned.includes(page.path);
    return (
      <div key={keyPrefix + page.path} className="noc-menu-row">
        <a
          href={page.path}
          className="noc-menu-item"
          aria-current={page.path === active.path ? "page" : undefined}
          onClick={event => {
            if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
            event.preventDefault();
            openPage(page);
          }}
        >
          <span>{page.title}</span>
          {!page.destination && <small>Planned</small>}
        </a>
        {badge !== null && (
          <span className="noc-menu-badge" aria-hidden="true" title={`${badge} active`}>
            {badge > 99 ? "99+" : badge}
          </span>
        )}
        <button
          type="button"
          className={`noc-pin-btn${isPinned ? " is-pinned" : ""}`}
          aria-label={isPinned ? `Unpin ${page.title}` : `Pin ${page.title}`}
          title={isPinned ? "Unpin favorite" : "Pin to favorites"}
          onClick={() => togglePin(page.path)}
        >
          <Pin size={12} aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <nav className="noc-navigation" aria-label="NOC navigation">
      <Button variant="ghost" className="nav-link noc-back" title="Main menu" aria-label="Main menu" onClick={exit}>
        <MoveLeft /><span>Main menu</span>
      </Button>
      <Button variant="ghost" className="nav-link noc-expand" aria-label="Open NOC sections" onClick={expand}><List /></Button>
      <div className="noc-groups">
        <div className="noc-sidebar-search">
          <Search size={13} aria-hidden="true" />
          <Input
            type="search"
            aria-label="Filter NOC menus"
            placeholder="Filter 101 NOC menus…"
            value={filter}
            onChange={e => setFilter(e.target.value)}
          />
          {filter && (
            <button type="button" className="noc-pin-btn is-pinned" aria-label="Clear menu filter" onClick={() => setFilter("")}>
              <X size={12} aria-hidden="true" />
            </button>
          )}
        </div>

        {!normalizedFilter && pinnedPages.length > 0 && (
          <details open className="noc-pinned-group">
            <summary>
              <Pin size={13} aria-hidden="true" />
              <span>Pinned</span>
              <span className="noc-menu-badge" aria-hidden="true">{pinnedPages.length}</span>
            </summary>
            {pinnedPages.map(page => renderPageRow(page, "pin:"))}
          </details>
        )}

        {nocGroups.map(group => {
          const allowedPages = group.pages.filter(page => canOpenNoc(page, role));
          const pages = normalizedFilter
            ? allowedPages.filter(page =>
                page.title.toLowerCase().includes(normalizedFilter)
                || group.title.toLowerCase().includes(normalizedFilter))
            : allowedPages;
          if (!pages.length) return null;
          const selected = pages.some(page => page.path === active.path);
          const isOpen = normalizedFilter
            ? true
            : selected
              ? !(closedActive?.path === active.path && closedActive.group === group.title)
              : Boolean(expandedGroups[group.title]);
          return (
            <details key={group.title} open={isOpen}>
              <summary onClick={event => {
                event.preventDefault();
                if (normalizedFilter) return;
                if (selected) {
                  setClosedActive(isOpen ? { path: active.path, group: group.title } : null);
                }
                setExpandedGroups(prev => ({ ...prev, [group.title]: !isOpen }));
              }}>
                <LayoutGrid size={15} aria-hidden="true" />
                <span>{group.title}</span>
                <ChevronDown size={14} aria-hidden="true" />
              </summary>
              {pages.map(page => renderPageRow(page))}
            </details>
          );
        })}
      </div>
    </nav>
  );
}
