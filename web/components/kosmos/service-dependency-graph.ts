export type ServiceSummary = {
  id: string;
  name: string;
  site: string;
  owner?: string | null;
  target: number;
  status: string;
  availability: number | null;
  observed: number;
  expected: number;
  burnHour: number | null;
  burnSixHours: number | null;
  atRisk: boolean;
  targetMissed: boolean;
};

export type ServiceAssetDependency = {
  id: string;
  name: string;
  status?: string;
  statusAt?: string | null;
};

export type ServiceProxyBinding = {
  firewall: string;
  backend: string;
};

export type ServiceLinkRef = string | { id: string; name?: string };

export type ServiceDependencyRecord = {
  service: ServiceSummary;
  dependencies: ServiceAssetDependency[];
  backends?: ServiceProxyBinding[];
  upstreamServices?: ServiceLinkRef[];
  downstreamServices?: ServiceLinkRef[];
  serviceDependencies?: ServiceLinkRef[];
};

export type GraphNodeKind = "backend" | "service" | "asset";
export type HealthFilter = "all" | "problem" | "at-risk" | "degraded";

export type DependencyNode = {
  id: string;
  entityId: string;
  kind: GraphNodeKind;
  label: string;
  subtitle: string;
  status: string;
  tone: string;
  site?: string;
  atRisk?: boolean;
  targetMissed?: boolean;
  service?: ServiceSummary;
  asset?: ServiceAssetDependency;
  backend?: ServiceProxyBinding;
  dependentServiceCount: number;
  upstreamIds: string[];
  downstreamIds: string[];
  inCycle: boolean;
  isolated: boolean;
  componentIndex: number;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DependencyEdgeKind = "ingress" | "service" | "asset";

export type DependencyEdge = {
  id: string;
  from: string;
  to: string;
  kind: DependencyEdgeKind;
  isCycle: boolean;
  degraded: boolean;
  path: string;
};

export type DependencyComponent = {
  index: number;
  nodeIds: string[];
  top: number;
  bottom: number;
  hasCycle: boolean;
  hasProblem: boolean;
  isolated: boolean;
};

export type DependencyGraph = {
  nodes: DependencyNode[];
  edges: DependencyEdge[];
  components: DependencyComponent[];
  tierColumns: { layer: number; x: number; label: string }[];
  width: number;
  height: number;
  summary: {
    services: number;
    assets: number;
    backends: number;
    edges: number;
    sharedAssets: number;
    components: number;
    isolatedNodes: number;
    cycleEdges: number;
    unhealthyServices: number;
    atRiskServices: number;
    unhealthyAssets: number;
  };
};

export type Neighborhood = {
  upstream: Set<string>;
  downstream: Set<string>;
  nodes: Set<string>;
  edges: Set<string>;
};

const NODE_WIDTH = 224;
const NODE_HEIGHT = 76;
const COLUMN_GAP = 104;
const ROW_GAP = 22;
const COMPONENT_GAP = 46;
const PADDING_X = 32;
const PADDING_TOP = 54;
const PADDING_BOTTOM = 36;

export const serviceNodeId = (id: string) => "service:" + id;
export const assetNodeId = (id: string) => "asset:" + id;
export const backendNodeId = (firewall: string, backend: string) => "backend:" + firewall + "\u0000" + backend;

function statusTone(status: string, atRisk?: boolean, targetMissed?: boolean) {
  const normalized = status.toLowerCase();
  if (normalized === "problem" || targetMissed) return "problem";
  if (atRisk) return "high";
  if (normalized === "stale") return "stale";
  if (normalized === "healthy") return "healthy";
  if (normalized === "ingress") return "low";
  return "unknown";
}

function isUnhealthyStatus(status?: string) {
  return (status ?? "Unknown").toLowerCase() !== "healthy";
}

function isProblemStatus(status?: string) {
  return (status ?? "").toLowerCase() === "problem";
}

function normalizeLinkRef(ref: ServiceLinkRef): { id: string; name?: string } {
  return typeof ref === "string" ? { id: ref } : ref;
}

export function filterServiceRecords(
  records: ServiceDependencyRecord[],
  options: { site?: string; search?: string; health?: HealthFilter } = {},
): ServiceDependencyRecord[] {
  const site = options.site?.trim() ?? "";
  const needle = options.search?.trim().toLowerCase() ?? "";
  const health = options.health ?? "all";

  return records.filter(record => {
    const { service, dependencies, backends = [] } = record;
    if (site && service.site !== site) return false;

    if (health === "problem") {
      const hasProblem = isProblemStatus(service.status) || service.targetMissed ||
        dependencies.some(dep => isProblemStatus(dep.status));
      if (!hasProblem) return false;
    } else if (health === "at-risk") {
      const hasRisk = service.atRisk || service.targetMissed || isProblemStatus(service.status);
      if (!hasRisk) return false;
    } else if (health === "degraded") {
      const degraded = isUnhealthyStatus(service.status) || service.atRisk || service.targetMissed ||
        dependencies.some(dep => isUnhealthyStatus(dep.status));
      if (!degraded) return false;
    }

    if (needle) {
      const haystack = [
        service.name,
        service.site,
        service.owner ?? "",
        ...dependencies.map(dep => dep.name),
        ...backends.map(b => `${b.firewall} ${b.backend}`),
      ];
      if (!haystack.some(part => part.toLowerCase().includes(needle))) return false;
    }

    return true;
  });
}

type RawNode = Omit<
  DependencyNode,
  "upstreamIds" | "downstreamIds" | "inCycle" | "isolated" | "componentIndex" | "layer" | "x" | "y" | "width" | "height"
>;

type RawEdge = {
  id: string;
  from: string;
  to: string;
  kind: DependencyEdgeKind;
};

function makeForwardPath(from: DependencyNode, to: DependencyNode): string {
  const x1 = from.x + from.width;
  const y1 = from.y + from.height / 2;
  const x2 = to.x;
  const y2 = to.y + to.height / 2;
  const dx = Math.max(42, (x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function makeCyclePath(from: DependencyNode, to: DependencyNode, arcIndex: number): string {
  if (from.id === to.id) {
    const cx = from.x + from.width / 2;
    const top = from.y;
    const loop = 28 + arcIndex * 10;
    return `M ${cx + 26} ${top} C ${cx + 56} ${top - loop}, ${cx - 56} ${top - loop}, ${cx - 26} ${top}`;
  }
  const x1 = from.x + from.width / 2;
  const y1 = from.y;
  const x2 = to.x + to.width / 2;
  const y2 = to.y;
  const lift = 34 + (arcIndex % 4) * 14;
  const apex = Math.min(y1, y2) - lift;
  return `M ${x1} ${y1} C ${x1} ${apex}, ${x2} ${apex}, ${x2} ${y2}`;
}

export function buildServiceDependencyGraph(records: ServiceDependencyRecord[]): DependencyGraph {
  if (!records.length) {
    return {
      nodes: [],
      edges: [],
      components: [],
      tierColumns: [],
      width: 0,
      height: 0,
      summary: {
        services: 0,
        assets: 0,
        backends: 0,
        edges: 0,
        sharedAssets: 0,
        components: 0,
        isolatedNodes: 0,
        cycleEdges: 0,
        unhealthyServices: 0,
        atRiskServices: 0,
        unhealthyAssets: 0,
      },
    };
  }

  const nodeMap = new Map<string, RawNode>();
  const edgeMap = new Map<string, RawEdge>();
  const assetServiceLinks = new Map<string, Set<string>>();

  const addEdge = (from: string, to: string, kind: DependencyEdgeKind) => {
    const id = `${from}->${to}`;
    if (!edgeMap.has(id)) edgeMap.set(id, { id, from, to, kind });
  };

  for (const record of records) {
    const { service } = record;
    const sId = serviceNodeId(service.id);
    const avail = service.availability == null ? "No 30d data" : service.availability.toFixed(2) + "%";
    nodeMap.set(sId, {
      id: sId,
      entityId: service.id,
      kind: "service",
      label: service.name,
      subtitle: `${service.site} · ${avail} / ${service.target.toFixed(2)}%`,
      status: service.status || "Unknown",
      tone: statusTone(service.status || "Unknown", service.atRisk, service.targetMissed),
      site: service.site,
      atRisk: service.atRisk,
      targetMissed: service.targetMissed,
      service,
      dependentServiceCount: 0,
    });
  }

  for (const record of records) {
    const { service, dependencies, backends = [] } = record;
    const sId = serviceNodeId(service.id);

    for (const binding of backends) {
      const bId = backendNodeId(binding.firewall, binding.backend);
      if (!nodeMap.has(bId)) {
        nodeMap.set(bId, {
          id: bId,
          entityId: `${binding.firewall}/${binding.backend}`,
          kind: "backend",
          label: binding.backend,
          subtitle: `${binding.firewall} · HAProxy`,
          status: "Ingress",
          tone: "low",
          site: service.site,
          backend: binding,
          dependentServiceCount: 0,
        });
      }
      addEdge(bId, sId, "ingress");
    }

    for (const dep of dependencies) {
      const aId = assetNodeId(dep.id);
      const status = dep.status || "Unknown";
      if (!nodeMap.has(aId)) {
        nodeMap.set(aId, {
          id: aId,
          entityId: dep.id,
          kind: "asset",
          label: dep.name,
          subtitle: `${service.site} · Asset`,
          status,
          tone: statusTone(status),
          site: service.site,
          asset: dep,
          dependentServiceCount: 0,
        });
      }
      const linked = assetServiceLinks.get(aId) ?? new Set<string>();
      linked.add(service.id);
      assetServiceLinks.set(aId, linked);
      addEdge(sId, aId, "asset");
    }

    const ensureServicePlaceholder = (ref: { id: string; name?: string }) => {
      const id = serviceNodeId(ref.id);
      if (!nodeMap.has(id)) {
        nodeMap.set(id, {
          id,
          entityId: ref.id,
          kind: "service",
          label: ref.name || ref.id,
          subtitle: `${service.site} · Referenced service`,
          status: "Unknown",
          tone: "unknown",
          site: service.site,
          dependentServiceCount: 0,
        });
      }
      return id;
    };

    for (const rawRef of record.upstreamServices ?? []) {
      const ref = normalizeLinkRef(rawRef);
      const upId = ensureServicePlaceholder(ref);
      addEdge(upId, sId, "service");
    }

    for (const rawRef of [...(record.downstreamServices ?? []), ...(record.serviceDependencies ?? [])]) {
      const ref = normalizeLinkRef(rawRef);
      const downId = ensureServicePlaceholder(ref);
      addEdge(sId, downId, "service");
    }
  }

  for (const [aId, serviceIds] of assetServiceLinks) {
    const assetNode = nodeMap.get(aId);
    if (assetNode) {
      assetNode.dependentServiceCount = serviceIds.size;
      if (serviceIds.size > 1) {
        assetNode.subtitle = `Shared by ${serviceIds.size} services`;
      }
    }
  }

  const allNodes = [...nodeMap.values()].sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const allEdges = [...edgeMap.values()].sort((a, b) => a.id.localeCompare(b.id));

  const outgoing = new Map<string, RawEdge[]>();
  const incoming = new Map<string, RawEdge[]>();
  const undirected = new Map<string, Set<string>>();
  for (const node of allNodes) {
    outgoing.set(node.id, []);
    incoming.set(node.id, []);
    undirected.set(node.id, new Set());
  }
  for (const edge of allEdges) {
    outgoing.get(edge.from)?.push(edge);
    incoming.get(edge.to)?.push(edge);
    undirected.get(edge.from)?.add(edge.to);
    undirected.get(edge.to)?.add(edge.from);
  }

  // 1. Cycle detection via 3-color DFS (handles self-loops, 2-cycles, and multi-hop cycles).
  const color = new Map<string, 0 | 1 | 2>();
  const cycleEdgeIds = new Set<string>();
  const cycleNodeIds = new Set<string>();
  const stack: string[] = [];

  const dfs = (id: string) => {
    color.set(id, 1);
    stack.push(id);
    for (const edge of outgoing.get(id) ?? []) {
      const state = color.get(edge.to) ?? 0;
      if (state === 1) {
        cycleEdgeIds.add(edge.id);
        const start = stack.indexOf(edge.to);
        for (let i = Math.max(0, start); i < stack.length; i++) cycleNodeIds.add(stack[i]);
      } else if (state === 0) {
        dfs(edge.to);
      }
    }
    stack.pop();
    color.set(id, 2);
  };

  for (const node of allNodes) {
    if ((color.get(node.id) ?? 0) === 0) dfs(node.id);
  }

  // 2. Weakly connected components (handles disconnected graphs & isolated nodes).
  const visited = new Set<string>();
  const rawComponents: string[][] = [];
  for (const node of allNodes) {
    if (visited.has(node.id)) continue;
    const queue = [node.id];
    const group: string[] = [];
    visited.add(node.id);
    while (queue.length) {
      const current = queue.shift()!;
      group.push(current);
      for (const next of undirected.get(current) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    rawComponents.push(group);
  }

  const componentHasProblem = (group: string[]) =>
    group.some(id => {
      const n = nodeMap.get(id)!;
      return n.tone === "problem" || n.tone === "high";
    });

  rawComponents.sort((a, b) => {
    const pa = componentHasProblem(a) ? 0 : 1;
    const pb = componentHasProblem(b) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (a.length !== b.length) return b.length - a.length;
    return nodeMap.get(a[0])!.label.localeCompare(nodeMap.get(b[0])!.label);
  });

  // 3. Cycle-safe topological layering per kind tier:
  //    Backends at layer 0 (if any), Services across 1..maxServiceLayer via DAG longest path, Assets at final layer.
  const hasBackends = allNodes.some(n => n.kind === "backend");
  const serviceBaseLayer = hasBackends ? 1 : 0;
  const serviceNodes = allNodes.filter(n => n.kind === "service");
  const serviceDagOut = new Map<string, string[]>();
  const serviceInDegree = new Map<string, number>();
  for (const s of serviceNodes) {
    serviceDagOut.set(s.id, []);
    serviceInDegree.set(s.id, 0);
  }
  for (const edge of allEdges) {
    if (edge.kind === "service" && !cycleEdgeIds.has(edge.id)) {
      serviceDagOut.get(edge.from)?.push(edge.to);
      serviceInDegree.set(edge.to, (serviceInDegree.get(edge.to) ?? 0) + 1);
    }
  }

  const serviceDepth = new Map<string, number>();
  const topoQueue = serviceNodes.filter(s => (serviceInDegree.get(s.id) ?? 0) === 0).map(s => s.id);
  for (const id of topoQueue) serviceDepth.set(id, 0);
  while (topoQueue.length) {
    const current = topoQueue.shift()!;
    const depth = serviceDepth.get(current) ?? 0;
    for (const next of serviceDagOut.get(current) ?? []) {
      serviceDepth.set(next, Math.max(serviceDepth.get(next) ?? 0, depth + 1));
      const remaining = (serviceInDegree.get(next) ?? 1) - 1;
      serviceInDegree.set(next, remaining);
      if (remaining === 0) topoQueue.push(next);
    }
  }

  let maxServiceDepth = 0;
  for (const s of serviceNodes) {
    const d = serviceDepth.get(s.id) ?? 0;
    if (d > maxServiceDepth) maxServiceDepth = d;
  }
  const assetLayer = serviceBaseLayer + maxServiceDepth + 1;

  const nodeLayer = new Map<string, number>();
  for (const node of allNodes) {
    if (node.kind === "backend") nodeLayer.set(node.id, 0);
    else if (node.kind === "service") nodeLayer.set(node.id, serviceBaseLayer + (serviceDepth.get(node.id) ?? 0));
    else nodeLayer.set(node.id, assetLayer);
  }

  const usedLayers = [...new Set(allNodes.map(n => nodeLayer.get(n.id)!))].sort((a, b) => a - b);
  const layerToColumn = new Map<number, number>(usedLayers.map((layer, index) => [layer, index]));

  // 4. Position each connected component in stacked vertical bands with barycenter ordering.
  const positionedNodes = new Map<string, DependencyNode>();
  const components: DependencyComponent[] = [];
  let cursorY = PADDING_TOP;

  rawComponents.forEach((group, componentIndex) => {
    const byColumn = new Map<number, RawNode[]>();
    for (const id of group) {
      const node = nodeMap.get(id)!;
      const col = layerToColumn.get(nodeLayer.get(id)!)!;
      const list = byColumn.get(col) ?? [];
      list.push(node);
      byColumn.set(col, list);
    }

    const orderInCol = new Map<string, number>();
    const cols = [...byColumn.keys()].sort((a, b) => a - b);
    for (const col of cols) {
      const list = byColumn.get(col)!;
      list.sort((a, b) => {
        const parentsA = (incoming.get(a.id) ?? []).filter(e => !cycleEdgeIds.has(e.id) && orderInCol.has(e.from));
        const parentsB = (incoming.get(b.id) ?? []).filter(e => !cycleEdgeIds.has(e.id) && orderInCol.has(e.from));
        const baryA = parentsA.length
          ? parentsA.reduce((sum, e) => sum + (orderInCol.get(e.from) ?? 0), 0) / parentsA.length
          : Number.POSITIVE_INFINITY;
        const baryB = parentsB.length
          ? parentsB.reduce((sum, e) => sum + (orderInCol.get(e.from) ?? 0), 0) / parentsB.length
          : Number.POSITIVE_INFINITY;
        if (baryA !== baryB) return baryA - baryB;
        return a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
      });
      list.forEach((node, row) => orderInCol.set(node.id, row));
    }

    const maxRows = Math.max(1, ...cols.map(col => byColumn.get(col)!.length));
    const bandHeight = maxRows * NODE_HEIGHT + (maxRows - 1) * ROW_GAP;
    const top = cursorY;

    for (const col of cols) {
      const list = byColumn.get(col)!;
      const colHeight = list.length * NODE_HEIGHT + (list.length - 1) * ROW_GAP;
      const startY = top + Math.round((bandHeight - colHeight) / 2);
      const x = PADDING_X + col * (NODE_WIDTH + COLUMN_GAP);

      list.forEach((raw, row) => {
        const y = startY + row * (NODE_HEIGHT + ROW_GAP);
        const up = (incoming.get(raw.id) ?? []).map(e => e.from);
        const down = (outgoing.get(raw.id) ?? []).map(e => e.to);
        positionedNodes.set(raw.id, {
          ...raw,
          upstreamIds: up,
          downstreamIds: down,
          inCycle: cycleNodeIds.has(raw.id),
          isolated: up.length === 0 && down.length === 0,
          componentIndex,
          layer: col,
          x,
          y,
          width: NODE_WIDTH,
          height: NODE_HEIGHT,
        });
      });
    }

    const bottom = top + bandHeight;
    components.push({
      index: componentIndex,
      nodeIds: group,
      top,
      bottom,
      hasCycle: group.some(id => cycleNodeIds.has(id)),
      hasProblem: componentHasProblem(group),
      isolated: group.length === 1,
    });
    cursorY = bottom + COMPONENT_GAP;
  });

  // 5. Build SVG edge paths (forward Bezier or arched feedback Bezier for cycles).
  let cycleArcIndex = 0;
  const edges: DependencyEdge[] = allEdges.map(edge => {
    const from = positionedNodes.get(edge.from)!;
    const to = positionedNodes.get(edge.to)!;
    const isCycle = cycleEdgeIds.has(edge.id) || from.layer >= to.layer;
    const degraded = from.tone === "problem" || to.tone === "problem" || from.tone === "high" || to.tone === "stale";
    return {
      ...edge,
      isCycle,
      degraded,
      path: isCycle ? makeCyclePath(from, to, cycleArcIndex++) : makeForwardPath(from, to),
    };
  });

  const nodes = [...positionedNodes.values()];
  const tierColumns = usedLayers.map((rawLayer, col) => {
    const x = PADDING_X + col * (NODE_WIDTH + COLUMN_GAP);
    let label = "Monitored services";
    if (hasBackends && rawLayer === 0) label = "Upstream ingress";
    else if (rawLayer === assetLayer && nodes.some(n => n.layer === col && n.kind === "asset")) label = "Dependency assets";
    else if (maxServiceDepth > 0) label = `Service tier ${rawLayer - serviceBaseLayer + 1}`;
    return { layer: col, x, label };
  });

  const width = Math.max(
    NODE_WIDTH + PADDING_X * 2,
    PADDING_X * 2 + usedLayers.length * NODE_WIDTH + Math.max(0, usedLayers.length - 1) * COLUMN_GAP,
  );
  const height = Math.max(220, cursorY - COMPONENT_GAP + PADDING_BOTTOM);

  const serviceList = nodes.filter(n => n.kind === "service");
  const assetList = nodes.filter(n => n.kind === "asset");
  const backendList = nodes.filter(n => n.kind === "backend");

  return {
    nodes,
    edges,
    components,
    tierColumns,
    width,
    height,
    summary: {
      services: serviceList.length,
      assets: assetList.length,
      backends: backendList.length,
      edges: edges.length,
      sharedAssets: assetList.filter(a => a.dependentServiceCount > 1).length,
      components: components.length,
      isolatedNodes: nodes.filter(n => n.isolated).length,
      cycleEdges: edges.filter(e => e.isCycle).length,
      unhealthyServices: serviceList.filter(s => isUnhealthyStatus(s.status)).length,
      atRiskServices: serviceList.filter(s => s.atRisk || s.targetMissed).length,
      unhealthyAssets: assetList.filter(a => isUnhealthyStatus(a.status)).length,
    },
  };
}

export function getNeighborhood(graph: DependencyGraph, selectedId: string | null): Neighborhood {
  const upstream = new Set<string>();
  const downstream = new Set<string>();
  const nodes = new Set<string>();
  const edges = new Set<string>();
  if (!selectedId) return { upstream, downstream, nodes, edges };

  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  if (!byId.has(selectedId)) return { upstream, downstream, nodes, edges };
  nodes.add(selectedId);

  const upQueue = [selectedId];
  while (upQueue.length) {
    const current = upQueue.shift()!;
    for (const edge of graph.edges) {
      if (edge.to === current) {
        edges.add(edge.id);
        if (!upstream.has(edge.from) && edge.from !== selectedId) {
          upstream.add(edge.from);
          nodes.add(edge.from);
          upQueue.push(edge.from);
        }
      }
    }
  }

  const downQueue = [selectedId];
  while (downQueue.length) {
    const current = downQueue.shift()!;
    for (const edge of graph.edges) {
      if (edge.from === current) {
        edges.add(edge.id);
        if (!downstream.has(edge.to) && edge.to !== selectedId) {
          downstream.add(edge.to);
          nodes.add(edge.to);
          downQueue.push(edge.to);
        }
      }
    }
  }

  return { upstream, downstream, nodes, edges };
}
