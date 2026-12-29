export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0m";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function resourceTone(pct: number): "ok" | "warn" | "crit" {
  if (pct >= 90) return "crit";
  if (pct >= 75) return "warn";
  return "ok";
}

export function computeParityPct(synced: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((synced / total) * 1000) / 10));
}

export function buildSparklinePath(values: number[], width: number, height: number, fixedMax?: number): string {
  if (!values.length || width <= 0 || height <= 0) return "";
  const max = fixedMax ?? Math.max(1, ...values);
  if (values.length === 1) {
    const y = height - (Math.max(0, Math.min(max, values[0])) / max) * (height - 4) - 2;
    return `M 0 ${y.toFixed(1)} L ${width} ${y.toFixed(1)}`;
  }
  return values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = height - (Math.max(0, Math.min(max, v)) / max) * (height - 4) - 2;
      return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}

export function buildAgentDeploySnippet(
  source: string,
  key: string,
  origin: string,
  instance?: string,
  clusterGroup?: string,
): string | null {
  const url = origin.replace(/\/$/, "");
  const inst = (instance || "").trim();
  const cluster = (clusterGroup || "").trim();
  if (source === "traefik") {
    const nodeName = inst || "traefik-1";
    const group = cluster || (inst.replace(/-\d+$/, "") || "traefik-edge");
    return `# Add to Traefik VM compose.kosmos-agent.yaml (use compose.traefik-agent.yaml)\nKOSMOS_URL=${url}\nKOSMOS_INGESTION_KEY=${key}\nKOSMOS_INGRESS_PROVIDER=traefik\nKOSMOS_NODE_NAME=${nodeName}\nKOSMOS_CLUSTER_GROUP=${group}\nTRAEFIK_API_URL=http://reverse-proxy:8080\nTRAEFIK_CONFIG_HOST_DIR=/etc/traefik\nTRAEFIK_ACCESS_LOG=/etc/traefik/access.log`;
  }
  if (source === "npm") {
    const nodeName = inst || "npm-prod";
    const group = cluster || "npm-edge";
    return `# Deploy on NPM VM (use compose.npm-agent.yaml, zero-credential /data:ro)\nKOSMOS_URL=${url}\nKOSMOS_INGESTION_KEY=${key}\nKOSMOS_INGRESS_PROVIDER=npm\nKOSMOS_NODE_NAME=${nodeName}\nKOSMOS_CLUSTER_GROUP=${group}\nNPM_DATA_HOST_DIR=/opt/nginx-proxy-manager/data\nNPM_LETSENCRYPT_HOST_DIR=/opt/nginx-proxy-manager/letsencrypt`;
  }
  if (source === "k3s") {
    const nodeName = inst || "k3s-main";
    const group = cluster || "k3s-clusters";
    return `# Apply on K3s cluster (k8s/kosmos-k3s-agent.yaml)\nkubectl -n kosmos-system create secret generic kosmos-k3s-agent-secret \\\n  --from-literal=KOSMOS_URL="${url}" \\\n  --from-literal=KOSMOS_INGESTION_KEY="${key}" \\\n  --from-literal=KOSMOS_NODE_NAME="${nodeName}" \\\n  --from-literal=KOSMOS_CLUSTER_GROUP="${group}"\nkubectl apply -f k8s/kosmos-k3s-agent.yaml`;
  }
  if (source === "netbird-router") {
    const nodeName = inst || "netbird-router-ready-01";
    return `# Deploy on Ubuntu 22.04 NetBird Router VM (use compose.netbird-router-agent.yaml)\nKOSMOS_URL=${url}\nKOSMOS_INGESTION_KEY=${key}\nKOSMOS_INGRESS_PROVIDER=netbird-router\nKOSMOS_NODE_NAME=${nodeName}\nNETBIRD_NETWORK_MODE=host`;
  }
  return null;
}

export function buildAgentAutoUpdateSnippet(
  source: string,
  composePath = "/root/kosmos/compose.kosmos-agent.yaml",
): string | null {
  if (source !== "traefik" && source !== "npm" && source !== "netbird-router") return null;
  return `curl -fsSL https://raw.githubusercontent.com/ibestdk/Kosmos/main/ops/install-agent-autoupdate.sh | sudo bash -s -- --compose ${composePath} --run-now`;
}
