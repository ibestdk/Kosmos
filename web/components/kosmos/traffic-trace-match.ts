export type Trace = {
  integrationId: string;
  id: string;
  requestId: string;
  occurredAt: string;
  clientIp: string;
  clientCountry?: string | null;
  host: string;
  router: string;
  service: string;
  backendAddress: string;
  status: number;
  durationMs: number;
};

export type Proxy = {
  requestId: string;
  occurredAt?: string;
  receivedAt: string;
  firewall: string;
  sourceIp: string;
  sourceCountry?: string | null;
  frontend?: string;
  backend?: string;
  backendServer?: string;
  httpStatus?: number;
};

export type Binding = {
  id: string;
  integrationId: string;
  assetId: string;
  backendAddress: string;
};

export type TraceAsset = {
  id: string;
  name: string;
  site: string;
};

export type ApplicationTrace = {
  assetId: string;
  requestId: string;
  occurredAt: string;
  status?: number;
};

export type TraceData = {
  traces: Trace[];
  proxies: Proxy[];
  bindings: Binding[];
  assets: TraceAsset[];
  applications: ApplicationTrace[];
};

export type MatchState = "matched" | "ambiguous" | "none";
export type TraceFilter = "all" | "matched-proxy" | "bound-asset" | "errors";

export type CorrelatedTrace = {
  trace: Trace;
  proxyState: MatchState;
  proxy?: Proxy;
  proxyMatchCount: number;
  binding?: Binding;
  asset?: TraceAsset;
  applicationState: MatchState | "unbound";
  application?: ApplicationTrace;
  applicationMatchCount: number;
  hasError: boolean;
  isServerError: boolean;
};

export type TraceSummary = {
  total: number;
  proxyMatched: number;
  assetBound: number;
  appMatched: number;
  errors: number;
  serverErrors: number;
};

export const MATCH_WINDOW_MS = 120_000;

export function correlateTrafficTraces(data: TraceData): CorrelatedTrace[] {
  const assetById = new Map(data.assets.map(asset => [asset.id, asset]));

  return data.traces.map(trace => {
    const traceTime = Date.parse(trace.occurredAt);
    const proxyMatches = data.proxies.filter(proxy => {
      if (proxy.requestId !== trace.requestId) return false;
      const proxyTime = Date.parse(proxy.occurredAt || proxy.receivedAt);
      return Number.isFinite(traceTime) && Number.isFinite(proxyTime) && Math.abs(proxyTime - traceTime) <= MATCH_WINDOW_MS;
    });
    const proxyState: MatchState =
      proxyMatches.length === 1 ? "matched" : proxyMatches.length > 1 ? "ambiguous" : "none";
    const proxy = proxyMatches.length === 1 ? proxyMatches[0] : undefined;

    const binding = data.bindings.find(
      item => item.integrationId === trace.integrationId && item.backendAddress === trace.backendAddress,
    );
    const asset = binding ? assetById.get(binding.assetId) : undefined;

    let applicationState: MatchState | "unbound" = "unbound";
    let application: ApplicationTrace | undefined;
    let applicationMatchCount = 0;
    if (binding) {
      const appMatches = data.applications.filter(app => {
        if (app.assetId !== binding.assetId || app.requestId !== trace.requestId) return false;
        const appTime = Date.parse(app.occurredAt);
        return Number.isFinite(traceTime) && Number.isFinite(appTime) && Math.abs(appTime - traceTime) <= MATCH_WINDOW_MS;
      });
      applicationMatchCount = appMatches.length;
      applicationState = appMatches.length === 1 ? "matched" : appMatches.length > 1 ? "ambiguous" : "none";
      application = appMatches.length === 1 ? appMatches[0] : undefined;
    }

    return {
      trace,
      proxyState,
      proxy,
      proxyMatchCount: proxyMatches.length,
      binding,
      asset,
      applicationState,
      application,
      applicationMatchCount,
      hasError: trace.status >= 400,
      isServerError: trace.status >= 500,
    };
  });
}

export function filterCorrelatedTraces(items: CorrelatedTrace[], filter: TraceFilter): CorrelatedTrace[] {
  if (filter === "matched-proxy") return items.filter(item => item.proxyState === "matched");
  if (filter === "bound-asset") return items.filter(item => Boolean(item.binding));
  if (filter === "errors") return items.filter(item => item.hasError);
  return items;
}

export function summarizeCorrelatedTraces(items: CorrelatedTrace[]): TraceSummary {
  let proxyMatched = 0;
  let assetBound = 0;
  let appMatched = 0;
  let errors = 0;
  let serverErrors = 0;
  for (const item of items) {
    if (item.proxyState === "matched") proxyMatched++;
    if (item.binding) assetBound++;
    if (item.applicationState === "matched") appMatched++;
    if (item.hasError) errors++;
    if (item.isServerError) serverErrors++;
  }
  return { total: items.length, proxyMatched, assetBound, appMatched, errors, serverErrors };
}
