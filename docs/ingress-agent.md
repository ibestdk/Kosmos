# KOSMOS Unified Ingress Agent (`traefik`, `npm`, `k3s`)

KOSMOS ships a single hardened sidecar runtime inside `ghcr.io/ibestdk/kosmos-api` invoked with `command: ["ingress-agent"]`.
It streams gzipped access log batches (with 30-day full forensic retention and automatic attack-pattern tagging) and periodic config/health snapshots to KOSMOS without opening any inbound ports on edge VMs or Kubernetes clusters.

## 1. Traefik v3 (`traefik-1`, `traefik-2`, `traefik-demo`)

1. In KOSMOS **Admin -> Integrations**, create an integration with Source = `traefik` (one per node or cluster) and copy the 64-hex `X-Ingestion-Key`.
2. Ensure Traefik writes JSON access logs to a shared host directory (e.g., `/var/log/traefik/access.log`) and trusts OPNsense/HAProxy forwarded headers:
   ```yaml
   entryPoints:
     web:
       address: ":80"
       forwardedHeaders:
         trustedIPs: ["172.16.204.0/24", "172.16.210.0/24"]
     websecure:
       address: ":443"
       forwardedHeaders:
         trustedIPs: ["172.16.204.0/24", "172.16.210.0/24"]
   accessLog:
     filePath: "/var/log/traefik/access.log"
     format: json
     fields:
       headers:
         defaultMode: drop
         names:
           X-Request-Id: keep
           User-Agent: keep
   ```
3. Run `compose.traefik-agent.yaml` on each Traefik VM (`KOSMOS_NODE_NAME=traefik-1` and `KOSMOS_NODE_NAME=traefik-2`), mounting `/etc/traefik:/etc/traefik:ro` so KOSMOS performs both **Runtime API Audit** and **Recursive YAML File Tree Drift Comparison** (grouped by project folders such as `PJM-PD-001`, `Creful`, `n8n`).

## 2. Nginx Proxy Manager (`NPM`)

1. Create an integration in KOSMOS with Source = `npm`.
2. Deploy `compose.npm-agent.yaml` on the NPM VM mounting `/data:/npm-data:ro`.
3. **Zero credentials required:** The agent tails `/npm-data/logs/*_access.log`, parses `/npm-data/nginx/proxy_host/*.conf`, and inspects public X.509 `NotAfter` expiry dates from `fullchain.pem` (never reading private keys).

## 3. Kubernetes / K3s Ingress (`K3s Main`, `K3s SoftSquare`)

1. Create an integration in KOSMOS with Source = `k3s`.
2. Update `KOSMOS_URL`, `KOSMOS_INGESTION_KEY`, and `KOSMOS_NODE_NAME` in `k8s/kosmos-k3s-agent.yaml`.
3. Apply with `kubectl apply -f k8s/kosmos-k3s-agent.yaml`.
4. The read-only `ClusterRole` automatically detects **both** standard `networking.k8s.io/v1` Ingress (Ingress-Nginx / Traefik) and `traefik.io/v1alpha1` `IngressRoute` CRDs, plus `EndpointSlices` readiness (`0 Ready Endpoints` alerting).
