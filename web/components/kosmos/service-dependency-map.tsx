"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { AlertTriangle, GitBranch, Layers, List, Maximize2, Minus, Network, Plus, RefreshCw, RotateCcw, Server, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, request, useRead, type Query } from "./api";
import { Fields, Panel, Pill, State } from "./shared";
import type { ViewProps } from "./views";
import {
  buildServiceDependencyGraph,
  filterServiceRecords,
  getNeighborhood,
  serviceNodeId,
  type DependencyGraph,
  type DependencyNode,
  type HealthFilter,
  type ServiceDependencyRecord,
  type ServiceProxyBinding,
} from "./service-dependency-graph";

const MAX_BINDING_SERVICES = 25;
const BINDING_CONCURRENCY = 5;

type ServiceBindingsResponse = {
  serviceId: string;
  bindings: ServiceProxyBinding[];
};

async function fetchBindingsBounded(serviceIds: string[], signal: AbortSignal) {
  const bindingsByService: Record<string, ServiceProxyBinding[]> = {};
  let failed = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < serviceIds.length && !signal.aborted) {
      const id = serviceIds[cursor++];
      try {
        const res = await request<ServiceBindingsResponse>(
          `/operations/services/${id}/bindings`,
          "GET",
          undefined,
          signal,
        );
        if (Array.isArray(res?.bindings)) {
          bindingsByService[id] = res.bindings;
        }
      } catch {
        if (!signal.aborted) failed++;
      }
    }
  }

  const workers = Array.from({ length: Math.min(BINDING_CONCURRENCY, serviceIds.length) }, () => worker());
  await Promise.all(workers);
  return { bindingsByService, failed };
}

const HEALTH_FILTERS: { id: HealthFilter; label: string }[] = [
  { id: "all", label: "All health" },
  { id: "problem", label: "Problems" },
  { id: "at-risk", label: "At risk" },
  { id: "degraded", label: "Non-healthy" },
];

const MIN_ZOOM = 0.55;
const MAX_ZOOM = 1.65;

const percent = (value: number | null | undefined, precision = 3) =>
  value == null ? "Unknown" : value.toFixed(precision) + "%";
const burn = (value: number | null | undefined) =>
  value == null ? "Insufficient data" : value.toFixed(1) + "×";

function clampZoom(value: number) {
  return Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value)) * 100) / 100;
}

function truncate(text: string, max: number) {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

export function ServiceDependencyMap({
  query,
  navigate,
  revision,
  user,
  title,
  embedded = false,
}: ViewProps & { embedded?: boolean }) {
  const { value: services, error, refresh } = useRead<ServiceDependencyRecord[]>("/operations/services", revision);
  const configuredSites = useRead<{ name: string }[]>(user.role === "Admin" ? "/sites" : null, revision);
  const canOperate = user.role !== "Viewer";

  const [viewMode, setViewMode] = useState<"graph" | "list">("graph");
  const [search, setSearch] = useState(query.q ?? "");
  const [selectedId, setSelectedId] = useState<string | null>(() => (query.service ? serviceNodeId(query.service) : null));
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [bindingsReload, setBindingsReload] = useState(0);
  const [bindingsState, setBindingsState] = useState<{
    key: string;
    byService: Record<string, ServiceProxyBinding[]>;
    failed: number;
  }>({ key: "", byService: {}, failed: 0 });
  const drag = useRef<{ pointerId: number; x: number; y: number; originX: number; originY: number } | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const requestedSite = (query.site ?? "").trim();
  const sites = useMemo(() => {
    const names = new Set((services ?? []).map(item => item.service.site));
    for (const site of configuredSites.value ?? []) names.add(site.name);
    if (requestedSite) names.add(requestedSite);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [services, configuredSites.value, requestedSite]);

  const activeSite = requestedSite;
  const activeHealth: HealthFilter = HEALTH_FILTERS.some(item => item.id === query.health)
    ? (query.health as HealthFilter)
    : "all";

  const siteScopedServices = useMemo(() => {
    const list = services ?? [];
    return activeSite ? list.filter(item => item.service.site === activeSite) : list;
  }, [services, activeSite]);

  const bindingTargetIds = useMemo(
    () => siteScopedServices.slice(0, MAX_BINDING_SERVICES).map(item => item.service.id),
    [siteScopedServices],
  );
  const bindingsTruncated = canOperate && siteScopedServices.length > MAX_BINDING_SERVICES;
  const bindingsKey = `${revision}:${bindingsReload}:${bindingTargetIds.join(",")}`;

  useEffect(() => {
    if (!canOperate || !services || !bindingTargetIds.length) return;
    const controller = new AbortController();
    void fetchBindingsBounded(bindingTargetIds, controller.signal).then(({ bindingsByService, failed }) => {
      if (controller.signal.aborted) return;
      setBindingsState({ key: bindingsKey, byService: bindingsByService, failed });
    });
    return () => controller.abort();
  }, [canOperate, services, bindingTargetIds, bindingsKey]);

  const enrichedServices = useMemo(() => {
    if (!services) return [];
    const activeBindings = canOperate && bindingsState.key === bindingsKey ? bindingsState.byService : null;
    if (!activeBindings) return services;
    return services.map(item => {
      const fetched = activeBindings[item.service.id];
      return fetched ? { ...item, backends: fetched } : item;
    });
  }, [services, canOperate, bindingsState, bindingsKey]);

  const filteredRecords = useMemo(
    () => filterServiceRecords(enrichedServices, { site: activeSite, search, health: activeHealth }),
    [enrichedServices, activeSite, search, activeHealth],
  );

  const bindingsFailed = canOperate && bindingsState.key === bindingsKey ? bindingsState.failed : 0;

  function handleRefresh() {
    refresh();
    setBindingsReload(n => n + 1);
  }

  const graph = useMemo(() => buildServiceDependencyGraph(filteredRecords), [filteredRecords]);

  const effectiveSelectedId = useMemo(() => {
    if (selectedId && graph.nodes.some(node => node.id === selectedId)) return selectedId;
    if (query.service) {
      const target = serviceNodeId(query.service);
      if (graph.nodes.some(node => node.id === target)) return target;
    }
    return null;
  }, [selectedId, graph.nodes, query.service]);

  const selectedNode = useMemo(
    () => graph.nodes.find(node => node.id === effectiveSelectedId) ?? null,
    [graph.nodes, effectiveSelectedId],
  );

  const neighborhood = useMemo(
    () => getNeighborhood(graph, effectiveSelectedId),
    [graph, effectiveSelectedId],
  );

  function updateFilters(patch: Query) {
    const next: Query = {
      site: activeSite,
      health: activeHealth === "all" ? "" : activeHealth,
      ...patch,
    };
    if (embedded) {
      navigate("operations", { tab: "Service health", display: "map", ...next });
    } else {
      navigate("service-dependency-map", next);
    }
  }

  function resetCamera() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  function fitToStage() {
    const stage = stageRef.current;
    if (!stage || !graph.width || !graph.height) {
      resetCamera();
      return;
    }
    const { clientWidth, clientHeight } = stage;
    const scaleX = (clientWidth - 24) / graph.width;
    const scaleY = (clientHeight - 24) / graph.height;
    setZoom(clampZoom(Math.min(1, scaleX, scaleY)));
    setPan({ x: 0, y: 0 });
  }

  function onStagePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("[data-graph-node='true'], button, a, input, select")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, originX: pan.x, originY: pan.y };
  }

  function onStagePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    setPan({
      x: drag.current.originX + (event.clientX - drag.current.x),
      y: drag.current.originY + (event.clientY - drag.current.y),
    });
  }

  function onStagePointerUp(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  }

  function selectNode(node: DependencyNode | null) {
    setSelectedId(node?.id ?? null);
  }

  function onNodeKeyDown(event: KeyboardEvent<SVGGElement>, node: DependencyNode) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectNode(effectiveSelectedId === node.id ? null : node);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      selectNode(null);
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const candidates =
      event.key === "ArrowLeft"
        ? node.upstreamIds
        : event.key === "ArrowRight"
          ? node.downstreamIds
          : graph.nodes
              .filter(other => other.layer === node.layer)
              .sort((a, b) => a.y - b.y)
              .map(other => other.id);

    if (!candidates.length) return;
    let nextId: string | undefined;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const idx = candidates.indexOf(node.id);
      nextId = candidates[event.key === "ArrowUp" ? Math.max(0, idx - 1) : Math.min(candidates.length - 1, idx + 1)];
    } else {
      nextId = candidates[0];
    }
    if (!nextId) return;
    setSelectedId(nextId);
    const targetEl = stageRef.current?.querySelector<SVGGElement>(`[data-node-id="${CSS.escape(nextId)}"]`);
    targetEl?.focus();
  }

  const hasFilters = Boolean(activeSite || search.trim() || activeHealth !== "all");

  return (
    <div className="stack dep-map-page">
      {!embedded && (
        <div className="page-heading">
          <div>
            <h1>{title || "Service Dependency Map"}</h1>
            <p>Inspect monitored services and shared infrastructure dependencies by site.</p>
          </div>
          <div className="actions">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate("operations", { tab: "Service health" })}
            >
              Service health
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={handleRefresh}>
              <RefreshCw />
              Refresh
            </Button>
          </div>
        </div>
      )}

      <Panel
        title={embedded ? "Service dependency map" : "Map filters"}
        action={
          <div className="actions">
            {embedded && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => navigate("operations", { tab: "Service health" })}
              >
                Service list
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant={viewMode === "graph" ? "secondary" : "ghost"}
              aria-pressed={viewMode === "graph"}
              onClick={() => setViewMode("graph")}
            >
              <Network />
              Graph
            </Button>
            <Button
              type="button"
              size="sm"
              variant={viewMode === "list" ? "secondary" : "ghost"}
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
            >
              <List />
              Edges
            </Button>
          </div>
        }
      >
        <div className="dep-map-toolbar">
          <label className="field">
            <span>Site</span>
            <select
              aria-label="Filter by site"
              value={activeSite}
              onChange={event => {
                setSelectedId(null);
                resetCamera();
                updateFilters({ site: event.target.value, service: "" });
              }}
            >
              <option value="">All sites ({sites.length})</option>
              {sites.map(site => (
                <option key={site} value={site}>
                  {site}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span>Find service, asset or backend</span>
            <input
              type="search"
              className="setting-input"
              value={search}
              maxLength={160}
              placeholder="Search topology…"
              onChange={event => setSearch(event.target.value)}
            />
          </label>

          <div className="dep-map-health-filters" role="group" aria-label="Health filter">
            {HEALTH_FILTERS.map(item => (
              <Button
                key={item.id}
                type="button"
                size="sm"
                variant={activeHealth === item.id ? "secondary" : "outline"}
                aria-pressed={activeHealth === item.id}
                onClick={() => {
                  setSelectedId(null);
                  updateFilters({ health: item.id === "all" ? "" : item.id });
                }}
              >
                {item.label}
              </Button>
            ))}
          </div>

          {hasFilters && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setSearch("");
                setSelectedId(null);
                resetCamera();
                updateFilters({ site: "", health: "", service: "" });
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      </Panel>

      {!services ? (
        <State error={error} retry={refresh}>
          Loading service dependency graph…
        </State>
      ) : !services.length && !activeSite ? (
        <Panel title="Topology">
          <div className="stack">
            <State>No monitored services are configured yet.</State>
            <div className="actions">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => navigate("operations", { tab: "Service health" })}
              >
                {user.role === "Admin" ? "Configure services in Service health" : "Open Service health"}
              </Button>
            </div>
          </div>
        </Panel>
      ) : !graph.nodes.length ? (
        <Panel title={activeSite ? `Dependency topology · ${activeSite}` : "Topology"}>
          <div className="stack">
            <State>
              {activeSite && !search.trim() && activeHealth === "all"
                ? `No monitored services are configured for ${activeSite}.`
                : "No services or dependencies match the selected site and filters."}
            </State>
            <div className="actions">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setSearch("");
                  updateFilters({ site: "", health: "", service: "" });
                }}
              >
                Clear filters
              </Button>
              {activeSite && user.role === "Admin" && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => navigate("operations", { tab: "Service health" })}
                >
                  Configure services in Service health
                </Button>
              )}
            </div>
          </div>
        </Panel>
      ) : (
        <>
          <div className="health-grid dep-map-kpis" aria-label="Topology summary">
            <div>
              <span>Monitored services</span>
              <strong>{graph.summary.services}</strong>
              <small>
                {graph.summary.unhealthyServices} non-healthy · {graph.summary.atRiskServices} at risk
              </small>
            </div>
            <div>
              <span>Dependency assets</span>
              <strong>{graph.summary.assets}</strong>
              <small>
                {graph.summary.sharedAssets} shared · {graph.summary.unhealthyAssets} non-healthy
              </small>
            </div>
            <div>
              <span>Dependency edges</span>
              <strong>{graph.summary.edges}</strong>
              <small>
                {graph.summary.backends > 0
                  ? `${graph.summary.backends} HAProxy backends mapped`
                  : "Service-to-asset graph"}
              </small>
            </div>
            <div>
              <span>Graph structure</span>
              <strong>
                {graph.summary.components} {graph.summary.components === 1 ? "group" : "groups"}
              </strong>
              <small>
                {graph.summary.cycleEdges > 0
                  ? `${graph.summary.cycleEdges} cycle edge${graph.summary.cycleEdges > 1 ? "s" : ""} detected`
                  : graph.summary.components > 1
                    ? "Disconnected subgraphs"
                    : "Connected topology"}
              </small>
            </div>
          </div>

          {bindingsTruncated && (
            <div className="dep-map-banner" role="status">
              <Layers size={16} aria-hidden="true" />
              <span>
                Showing HAProxy bindings for the first {MAX_BINDING_SERVICES} services in this view. Select a site to load
                bindings for additional services.
              </span>
            </div>
          )}

          {bindingsFailed > 0 && (
            <div className="dep-map-banner dep-map-banner-warn" role="status">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>
                HAProxy bindings could not be loaded for {bindingsFailed} service{bindingsFailed > 1 ? "s" : ""}.
                Showing available service-to-asset dependencies.
              </span>
            </div>
          )}

          {graph.summary.cycleEdges > 0 && (
            <div className="dep-map-banner dep-map-banner-warn" role="status">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>
                Cyclic dependency detected ({graph.summary.cycleEdges} back-edge
                {graph.summary.cycleEdges > 1 ? "s" : ""}). Cycle edges are drawn as dashed feedback arcs so upstream and
                downstream impact remain readable.
              </span>
            </div>
          )}

          {graph.summary.components > 1 && (
            <div className="dep-map-banner" role="status">
              <Layers size={16} aria-hidden="true" />
              <span>
                Showing {graph.summary.components} disconnected dependency groups
                {graph.summary.isolatedNodes > 0 ? ` (${graph.summary.isolatedNodes} isolated)` : ""}
                {activeSite ? ` in ${activeSite}` : ""}.
              </span>
            </div>
          )}

          <div className="dep-map-layout">
            <Panel
              title={activeSite ? `Dependency topology · ${activeSite}` : "Dependency topology · All sites"}
              action={
                viewMode === "graph" ? (
                  <div className="actions dep-map-zoom" aria-label="Graph zoom controls">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      aria-label="Zoom out"
                      disabled={zoom <= MIN_ZOOM}
                      onClick={() => setZoom(z => clampZoom(z - 0.15))}
                    >
                      <Minus />
                    </Button>
                    <span className="dep-map-zoom-label" aria-live="polite">
                      {Math.round(zoom * 100)}%
                    </span>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      aria-label="Zoom in"
                      disabled={zoom >= MAX_ZOOM}
                      onClick={() => setZoom(z => clampZoom(z + 0.15))}
                    >
                      <Plus />
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={fitToStage}>
                      <Maximize2 />
                      Fit
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={resetCamera}>
                      <RotateCcw />
                      Reset
                    </Button>
                  </div>
                ) : undefined
              }
            >
              {viewMode === "graph" ? (
                <DependencyGraphStage
                  graph={graph}
                  selectedId={effectiveSelectedId}
                  neighborhood={neighborhood}
                  zoom={zoom}
                  pan={pan}
                  stageRef={stageRef}
                  onPointerDown={onStagePointerDown}
                  onPointerMove={onStagePointerMove}
                  onPointerUp={onStagePointerUp}
                  onSelect={selectNode}
                  onNodeKeyDown={onNodeKeyDown}
                />
              ) : (
                <DependencyEdgeTable graph={graph} selectedId={effectiveSelectedId} onSelect={selectNode} />
              )}
            </Panel>

            <DependencyInspector
              graph={graph}
              node={selectedNode}
              neighborhood={neighborhood}
              canOperate={canOperate}
              navigate={navigate}
              onSelect={selectNode}
            />
          </div>
        </>
      )}
    </div>
  );
}

function DependencyGraphStage({
  graph,
  selectedId,
  neighborhood,
  zoom,
  pan,
  stageRef,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onSelect,
  onNodeKeyDown,
}: {
  graph: DependencyGraph;
  selectedId: string | null;
  neighborhood: ReturnType<typeof getNeighborhood>;
  zoom: number;
  pan: { x: number; y: number };
  stageRef: React.RefObject<HTMLDivElement | null>;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  onSelect: (node: DependencyNode | null) => void;
  onNodeKeyDown: (event: KeyboardEvent<SVGGElement>, node: DependencyNode) => void;
}) {
  const hasSelection = selectedId !== null;
  return (
    <div
      ref={stageRef}
      className="dep-map-stage"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClick={event => {
        if (!(event.target as HTMLElement).closest("[data-graph-node='true']")) onSelect(null);
      }}
    >
      <svg
        className="dep-map-svg"
        width={Math.round(graph.width * zoom)}
        height={Math.round(graph.height * zoom)}
        viewBox={`0 0 ${graph.width} ${graph.height}`}
        role="img"
        aria-label={`Service dependency map with ${graph.summary.services} services, ${graph.summary.assets} assets, and ${graph.summary.edges} edges`}
        style={{ transform: `translate(${pan.x}px, ${pan.y}px)` }}
      >
        <defs>
          <marker id="dep-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="dep-marker-fill" />
          </marker>
          <marker id="dep-arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="dep-marker-active" />
          </marker>
          <marker id="dep-arrow-cycle" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="dep-marker-cycle" />
          </marker>
        </defs>

        {graph.tierColumns.map(column => (
          <text key={column.layer} x={column.x} y={28} className="dep-tier-label">
            {column.label}
          </text>
        ))}

        {graph.components.length > 1 &&
          graph.components.map(component => (
            <g key={component.index} className="dep-component-band">
              <rect
                x={14}
                y={component.top - 12}
                width={graph.width - 28}
                height={component.bottom - component.top + 24}
                rx={12}
              />
              <text x={24} y={component.top - 17} className="dep-component-label">
                {component.isolated ? `Isolated group ${component.index + 1}` : `Group ${component.index + 1}`}
              </text>
            </g>
          ))}

        <g className="dep-edges" aria-hidden="true">
          {graph.edges.map(edge => {
            const active = hasSelection && neighborhood.edges.has(edge.id);
            const dimmed = hasSelection && !active;
            const marker = edge.isCycle
              ? "url(#dep-arrow-cycle)"
              : active
                ? "url(#dep-arrow-active)"
                : "url(#dep-arrow)";
            return (
              <path
                key={edge.id}
                d={edge.path}
                className="dep-edge"
                data-kind={edge.kind}
                data-cycle={edge.isCycle || undefined}
                data-degraded={edge.degraded || undefined}
                data-active={active || undefined}
                data-dimmed={dimmed || undefined}
                markerEnd={marker}
              />
            );
          })}
        </g>

        <g className="dep-nodes">
          {graph.nodes.map(node => {
            const selected = node.id === selectedId;
            const related = !hasSelection || neighborhood.nodes.has(node.id);
            return (
              <g
                key={node.id}
                data-graph-node="true"
                data-node-id={node.id}
                data-kind={node.kind}
                data-tone={node.tone}
                data-selected={selected || undefined}
                data-dimmed={!related || undefined}
                data-cycle={node.inCycle || undefined}
                className="dep-node"
                transform={`translate(${node.x}, ${node.y})`}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={`${node.kind} ${node.label}, status ${node.status}, ${node.upstreamIds.length} upstream, ${node.downstreamIds.length} downstream`}
                onClick={event => {
                  event.stopPropagation();
                  onSelect(selected ? null : node);
                }}
                onKeyDown={event => onNodeKeyDown(event, node)}
              >
                <rect className="dep-node-box" width={node.width} height={node.height} rx={10} />
                <rect className="dep-node-accent" x={0} y={0} width={5} height={node.height} rx={3} />
                <circle className="dep-node-dot" cx={20} cy={22} r={4.5} />
                <text className="dep-node-kind" x={31} y={25}>
                  {node.kind === "backend" ? "HAPROXY" : node.kind === "service" ? "SERVICE" : "ASSET"}
                </text>
                <text className="dep-node-status" x={node.width - 12} y={25} textAnchor="end">
                  {node.targetMissed ? "Target missed" : node.atRisk ? "At risk" : node.status}
                </text>
                <text className="dep-node-title" x={15} y={46}>
                  {truncate(node.label, 25)}
                </text>
                <text className="dep-node-subtitle" x={15} y={64}>
                  {truncate(node.inCycle ? `Cycle · ${node.subtitle}` : node.subtitle, 30)}
                </text>
              </g>
            );
          })}
        </g>
      </svg>
      <p className="muted dep-map-hint">
        Select a node to highlight upstream and downstream paths. Drag empty canvas to pan, or use arrow keys to step across dependencies.
      </p>
    </div>
  );
}

function DependencyEdgeTable({
  graph,
  selectedId,
  onSelect,
}: {
  graph: DependencyGraph;
  selectedId: string | null;
  onSelect: (node: DependencyNode | null) => void;
}) {
  const byId = useMemo(() => new Map(graph.nodes.map(node => [node.id, node])), [graph.nodes]);
  if (!graph.edges.length) {
    return (
      <div className="stack">
        <State>No dependency edges in this view. Select a node below to inspect isolated services.</State>
        <div className="mini-list">
          {graph.nodes.map(node => (
            <button key={node.id} type="button" onClick={() => onSelect(node)}>
              <span>{node.label}</span>
              <Pill tone={node.tone}>{node.status}</Pill>
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Upstream</th>
            <th>Relation</th>
            <th>Downstream</th>
            <th>Health</th>
          </tr>
        </thead>
        <tbody>
          {graph.edges.map(edge => {
            const from = byId.get(edge.from);
            const to = byId.get(edge.to);
            if (!from || !to) return null;
            return (
              <tr key={edge.id} data-selected={selectedId === from.id || selectedId === to.id || undefined}>
                <td>
                  <button type="button" className="link-button" onClick={() => onSelect(from)}>
                    {from.label}
                  </button>
                  <div className="muted">{from.kind}</div>
                </td>
                <td>
                  {edge.isCycle ? <Pill tone="high">Cycle</Pill> : edge.kind === "ingress" ? "Routes to" : "Depends on"}
                </td>
                <td>
                  <button type="button" className="link-button" onClick={() => onSelect(to)}>
                    {to.label}
                  </button>
                  <div className="muted">{to.kind}</div>
                </td>
                <td>
                  <Pill tone={to.tone}>{to.status}</Pill>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DependencyInspector({
  graph,
  node,
  neighborhood,
  canOperate,
  navigate,
  onSelect,
}: {
  graph: DependencyGraph;
  node: DependencyNode | null;
  neighborhood: ReturnType<typeof getNeighborhood>;
  canOperate: boolean;
  navigate: ViewProps["navigate"];
  onSelect: (node: DependencyNode | null) => void;
}) {
  const byId = useMemo(() => new Map(graph.nodes.map(item => [item.id, item])), [graph.nodes]);

  if (!node) {
    const services = graph.nodes.filter(item => item.kind === "service");
    const sharedAssets = graph.nodes.filter(item => item.kind === "asset" && item.dependentServiceCount > 1);
    return (
      <Panel title="Topology guide">
        <div className="stack">
          <p className="muted">
            Edges flow left to right from upstream ingress and services to downstream dependencies. Select any node to inspect its
            upstream blast radius and downstream dependencies.
          </p>
          <div className="dep-map-legend" aria-label="Status legend">
            <Pill tone="healthy">Healthy</Pill>
            <Pill tone="problem">Problem</Pill>
            <Pill tone="high">At risk</Pill>
            <Pill tone="stale">Stale</Pill>
            <Pill tone="unknown">Unknown</Pill>
          </div>
          {sharedAssets.length > 0 && (
            <div className="stack">
              <h3 className="dep-inspector-heading">
                <Share2 size={14} aria-hidden="true" /> Shared assets (multi-service impact)
              </h3>
              <div className="mini-list">
                {sharedAssets.map(asset => (
                  <button key={asset.id} type="button" onClick={() => onSelect(asset)}>
                    <span>
                      <Server size={14} aria-hidden="true" />
                      {asset.label}
                    </span>
                    <small>{asset.dependentServiceCount} services</small>
                    <Pill tone={asset.tone}>{asset.status}</Pill>
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="stack">
            <h3 className="dep-inspector-heading">
              <GitBranch size={14} aria-hidden="true" /> Services in view ({services.length})
            </h3>
            <div className="mini-list">
              {services.map(service => (
                <button key={service.id} type="button" onClick={() => onSelect(service)}>
                  <span>{service.label}</span>
                  <small>{service.site}</small>
                  <Pill tone={service.tone}>{service.status}</Pill>
                </button>
              ))}
            </div>
          </div>
        </div>
      </Panel>
    );
  }

  const upstreamNodes = node.upstreamIds.map(id => byId.get(id)).filter((item): item is DependencyNode => Boolean(item));
  const downstreamNodes = node.downstreamIds.map(id => byId.get(id)).filter((item): item is DependencyNode => Boolean(item));

  return (
    <Panel
      title={node.label}
      action={
        <Button type="button" size="sm" variant="ghost" onClick={() => onSelect(null)}>
          Clear
        </Button>
      }
    >
      <div className="stack">
        <div className="actions">
          <Pill tone={node.tone}>{node.status}</Pill>
          {node.targetMissed && <Pill tone="problem">Target missed</Pill>}
          {!node.targetMissed && node.atRisk && <Pill tone="high">At risk</Pill>}
          {node.inCycle && <Pill tone="high">In cycle</Pill>}
        </div>

        {node.service && (
          <Fields
            entries={[
              ["Type", "Monitored service"],
              ["Site", node.service.site],
              ["Owner", node.service.owner || "Unassigned"],
              ["30-day availability", percent(node.service.availability)],
              ["SLO target", percent(node.service.target)],
              ["Observed / expected", `${node.service.observed} / ${node.service.expected} min`],
              ["1-hour burn", burn(node.service.burnHour)],
              ["6-hour burn", burn(node.service.burnSixHours)],
            ]}
          />
        )}

        {node.asset && (
          <Fields
            entries={[
              ["Type", "Infrastructure asset"],
              ["Site", node.site || "—"],
              ["Status updated", date(node.asset.statusAt)],
              ["Dependent services", String(node.dependentServiceCount)],
            ]}
          />
        )}

        {node.backend && (
          <Fields
            entries={[
              ["Type", "HAProxy ingress backend"],
              ["Firewall", node.backend.firewall],
              ["Backend", node.backend.backend],
              ["Health evidence", "Evaluated on routed services and HAProxy logs"],
              ["Routed services", String(downstreamNodes.length)],
            ]}
          />
        )}

        <div className="actions">
          {node.service && canOperate && (
            <Button
              type="button"
              size="sm"
              onClick={() => navigate("operations", { tab: "Service health", service: node.service!.id })}
            >
              Open service impact
            </Button>
          )}
          {node.service && !canOperate && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigate("operations", { tab: "Service health", service: node.service!.id })}
            >
              View in Service health
            </Button>
          )}
          {node.asset && (
            <Button type="button" size="sm" onClick={() => navigate("asset", { id: node.asset!.id })}>
              Open asset detail
            </Button>
          )}
          {node.backend && canOperate && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                navigate("firewall", { kind: "HAProxy", firewall: node.backend!.firewall, backend: node.backend!.backend })
              }
            >
              Open HAProxy logs
            </Button>
          )}
        </div>

        <div className="stack">
          <h3 className="dep-inspector-heading">
            Upstream ({upstreamNodes.length} direct · {neighborhood.upstream.size} total)
          </h3>
          {upstreamNodes.length ? (
            <div className="mini-list">
              {upstreamNodes.map(item => (
                <button key={item.id} type="button" onClick={() => onSelect(item)}>
                  <span>{item.label}</span>
                  <Pill tone={item.tone}>{item.status}</Pill>
                </button>
              ))}
            </div>
          ) : (
            <p className="muted">No upstream nodes in this view.</p>
          )}
        </div>

        <div className="stack">
          <h3 className="dep-inspector-heading">
            Downstream ({downstreamNodes.length} direct · {neighborhood.downstream.size} total)
          </h3>
          {downstreamNodes.length ? (
            <div className="mini-list">
              {downstreamNodes.map(item => (
                <button key={item.id} type="button" onClick={() => onSelect(item)}>
                  <span>{item.label}</span>
                  <Pill tone={item.tone}>{item.status}</Pill>
                </button>
              ))}
            </div>
          ) : (
            <p className="muted">No downstream dependencies recorded.</p>
          )}
        </div>
      </div>
    </Panel>
  );
}
