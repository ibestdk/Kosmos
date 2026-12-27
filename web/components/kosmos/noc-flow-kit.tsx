"use client";

import type { ReactNode } from "react";

export function flowColor(status?: string | null, fallback = "#2dd4bf"): string {
  const s = (status || "").toLowerCase();
  if (["degraded", "problem", "failed", "critical", "down", "offline", "disconnected"].includes(s)) return "#f43f5e";
  if (["warning", "watch", "stale", "pending", "lagging", "paused"].includes(s)) return "#f59e0b";
  if (["healthy", "online", "connected", "active", "synced", "up", "enabled"].includes(s)) return fallback;
  return "#64748b";
}

export function cubicPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = (x2 - x1) * 0.5;
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function FlowDefs({ idPrefix }: { idPrefix: string }) {
  return (
    <defs>
      <pattern id={`${idPrefix}-grid`} width="24" height="24" patternUnits="userSpaceOnUse">
        <circle cx="2" cy="2" r="1" fill="currentColor" opacity="0.14" />
      </pattern>
      <filter id={`${idPrefix}-glow`} x="-50%" y="-50%" width="200%" height="200%">
        <feGaussianBlur stdDeviation="3.2" result="blur" />
        <feMerge>
          <feMergeNode in="blur" />
          <feMergeNode in="SourceGraphic" />
        </feMerge>
      </filter>
    </defs>
  );
}

export function FlowEdge({
  d,
  color,
  glowId,
  active = true,
  paused = false,
  dimmed = false,
  highlighted = false,
  dashedBroken = false,
  dur = "2.4s",
  begin = "0s",
  label,
  midX,
  midY,
}: {
  d: string;
  color: string;
  glowId: string;
  active?: boolean;
  paused?: boolean;
  dimmed?: boolean;
  highlighted?: boolean;
  dashedBroken?: boolean;
  dur?: string;
  begin?: string;
  label?: string;
  midX?: number;
  midY?: number;
}) {
  const seconds = Number.parseFloat(dur) || 2.4;
  return (
    <g className="noc-flow-edge" data-dimmed={dimmed}>
      <path d={d} fill="none" stroke={color} strokeOpacity={highlighted ? "0.35" : "0.18"} strokeWidth={highlighted ? "6" : "4.5"} />
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeOpacity={active || highlighted ? "0.92" : "0.42"}
        strokeWidth={active || highlighted ? "2.2" : "1.6"}
        strokeDasharray={dashedBroken ? "4 8" : "7 9"}
        className={dashedBroken ? undefined : "noc-flow-stream"}
      />
      {!paused && !dashedBroken && (
        <>
          <circle r={active ? 3.8 : 2.5} fill={color} filter={`url(#${glowId})`}>
            <animateMotion dur={dur} begin={begin} repeatCount="indefinite" path={d} />
          </circle>
          {active && (
            <circle r="2.3" fill="#ffffff" opacity="0.85">
              <animateMotion dur={dur} begin={`-${(seconds / 2).toFixed(2)}s`} repeatCount="indefinite" path={d} />
            </circle>
          )}
        </>
      )}
      {label && midX != null && midY != null && (
        <g transform={`translate(${midX}, ${midY})`}>
          <rect
            x={-(label.length * 3.5 + 10)}
            y="-10"
            width={label.length * 7 + 20}
            height="20"
            rx="10"
            className="noc-flow-pill-bg"
            stroke={color}
            strokeOpacity="0.55"
          />
          <text x="0" y="3.5" textAnchor="middle" className="noc-flow-pill-text">{label}</text>
        </g>
      )}
    </g>
  );
}

export function FlowCard({
  x,
  y,
  w,
  h,
  title,
  subtitle,
  metric,
  badge,
  accent,
  statusColor,
  glowId,
  selected = false,
  pulse = false,
  ariaLabel,
  onClick,
  onHover,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  subtitle?: string;
  metric?: string;
  badge: string;
  accent: string;
  statusColor: string;
  glowId: string;
  selected?: boolean;
  pulse?: boolean;
  ariaLabel?: string;
  onClick?: () => void;
  onHover?: (hovered: boolean) => void;
}) {
  const maxTitle = Math.max(12, Math.floor((w - 82) / 7.2));
  const maxSub = Math.max(14, Math.floor((w - 82) / 6.1));
  const trim = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  const compact = h <= 66;
  return (
    <g
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      aria-label={ariaLabel || title}
      className={onClick ? "noc-flow-node" : undefined}
      transform={`translate(${x}, ${y})`}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      onClick={onClick}
      onKeyDown={e => {
        if (onClick && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onClick();
        }
      }}
    >
      <rect
        width={w}
        height={h}
        rx="12"
        className="noc-flow-card"
        stroke={statusColor}
        strokeOpacity={selected ? "1" : "0.58"}
        strokeWidth={selected ? "2.1" : "1.35"}
      />
      <rect x="0" y="10" width="4" height={h - 20} rx="2" fill={accent} />
      <rect x="13" y={Math.round((h - 32) / 2)} width="32" height="32" rx="8" fill={accent} fillOpacity="0.16" stroke={accent} strokeOpacity="0.6" />
      <text x="29" y={Math.round(h / 2) + 4} textAnchor="middle" fill={accent} fontSize="10.5" fontWeight="700">{badge}</text>
      <text x="54" y={compact ? 25 : 28} className="noc-flow-title">{trim(title, maxTitle)}</text>
      {subtitle && <text x="54" y={compact ? 42 : 45} className="noc-flow-sub">{trim(subtitle, maxSub)}</text>}
      {metric && !compact && <text x="54" y={63} className="noc-flow-sub">{trim(metric, maxSub)}</text>}
      <circle
        cx={w - 14}
        cy="18"
        r="4.5"
        fill={statusColor}
        filter={`url(#${glowId})`}
        className={pulse ? "noc-flow-beacon" : undefined}
      />
    </g>
  );
}

export function FlowCanvas({
  ariaLabel,
  width = 980,
  height,
  idPrefix,
  paused = false,
  zoom = 1,
  stages,
  children,
}: {
  ariaLabel: string;
  width?: number;
  height: number;
  idPrefix: string;
  paused?: boolean;
  zoom?: number;
  stages: { x: number; label: string }[];
  children: ReactNode;
}) {
  return (
    <div className={`noc-flow-canvas${paused ? " is-paused" : ""}`}>
      <svg
        role="img"
        aria-label={ariaLabel}
        viewBox={`0 0 ${width} ${height}`}
        className="noc-flow-svg"
        style={zoom !== 1 ? { width: `${Math.round(zoom * 100)}%`, maxHeight: "none" } : undefined}
      >
        <FlowDefs idPrefix={idPrefix} />
        <rect x="0" y="0" width={width} height={height} rx="14" fill={`url(#${idPrefix}-grid)`} />
        {stages.map(st => (
          <text key={st.label} x={st.x} y="26" textAnchor="middle" className="noc-flow-stage">{st.label}</text>
        ))}
        {children}
      </svg>
    </div>
  );
}
