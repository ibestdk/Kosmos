import { useState } from "react";
import { ChevronDown, LayoutGrid, List, MoveLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { User } from "./api";
import { canOpenNoc, nocGroups, type NocPage } from "./noc-routes";

export function NocSidebar({ active, role, openPage, exit, expand }: {
  active: NocPage; role: User["role"]; openPage: (page: NocPage) => void; exit: () => void; expand: () => void;
}) {
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const initial = nocGroups.find(group => group.pages.some(page => page.path === active.path))?.title;
    return initial ? { [initial]: true } : {};
  });
  const [closedActive, setClosedActive] = useState<{ path: string; group: string } | null>(null);
  return <nav className="noc-navigation" aria-label="NOC navigation">
    <Button variant="ghost" className="nav-link noc-back" title="Main menu" aria-label="Main menu" onClick={exit}>
      <MoveLeft /><span>Main menu</span>
    </Button>
    <Button variant="ghost" className="nav-link noc-expand" aria-label="Open NOC sections" onClick={expand}><List /></Button>
    <div className="noc-groups">
      {nocGroups.map(group => {
        const pages = group.pages.filter(page => canOpenNoc(page, role));
        if (!pages.length) return null;
        const selected = pages.some(page => page.path === active.path);
        const isOpen = selected
          ? !(closedActive?.path === active.path && closedActive.group === group.title)
          : Boolean(expandedGroups[group.title]);
        return <details key={group.title} open={isOpen}>
          <summary onClick={event => {
            event.preventDefault();
            if (selected) {
              setClosedActive(isOpen ? { path: active.path, group: group.title } : null);
            }
            setExpandedGroups(prev => ({ ...prev, [group.title]: !isOpen }));
          }}><LayoutGrid size={15} aria-hidden="true" /><span>{group.title}</span><ChevronDown size={14} aria-hidden="true" /></summary>
          {pages.map(page => <a key={page.path} href={page.path} className="noc-menu-item"
            aria-current={page.path === active.path ? "page" : undefined}
            onClick={event => {
              if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
              event.preventDefault();
              openPage(page);
            }}>
            <span>{page.title}</span>{!page.destination && <small>Planned</small>}
          </a>)}
        </details>;
      })}
    </div>
  </nav>;
}
