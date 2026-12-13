import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";

const minimum = 176;
const maximum = 360;

function clamp(width: number) {
  return Math.round(Math.max(minimum, Math.min(maximum, width)));
}

export function useSidebar() {
  const [width, setWidth] = useState(224);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    queueMicrotask(() => {
      const saved = Number(localStorage.getItem("kosmos.sidebar.width"));
      if (saved) setWidth(clamp(saved));
      setCollapsed(localStorage.getItem("kosmos.sidebar.collapsed") === "true");
    });
  }, []);
  function resize(value: number) {
    const next = clamp(value);
    setWidth(next);
    localStorage.setItem("kosmos.sidebar.width", String(next));
  }
  function toggle() {
    const next = !collapsed;
    setCollapsed(next);
    localStorage.setItem("kosmos.sidebar.collapsed", String(next));
  }
  return { width, collapsed, resize, toggle };
}

export function SidebarResize({ width, onResize }: { width: number; onResize: (width: number) => void }) {
  const start = useRef<{ pointer: number; x: number; width: number } | null>(null);
  function grab(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = { pointer: event.pointerId, x: event.clientX, width };
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (start.current?.pointer === event.pointerId) onResize(start.current.width + event.clientX - start.current.x);
  }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    const next = { ArrowLeft: width - 16, ArrowRight: width + 16, Home: minimum, End: maximum }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onResize(next);
  }
  return <div className="sidebar-resize" role="separator" tabIndex={0} aria-label="Sidebar width"
    aria-controls="console-sidebar" aria-orientation="vertical" aria-valuemin={minimum} aria-valuemax={maximum}
    aria-valuenow={width} onKeyDown={key} onPointerDown={grab} onPointerMove={move}
    onLostPointerCapture={() => { start.current = null; }} />;
}
