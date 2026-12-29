#!/usr/bin/env bash
set -euo pipefail

# KOSMOS Server-Synced Agent Auto-Updater Installer (ISO 27001-safe host systemd timer)
# Keeps /var/run/docker.sock strictly on the host — never mounted inside the hardened agent container.
#
# Usage (run as root on Traefik / NPM / NetBird Router VM):
#   curl -fsSL https://raw.githubusercontent.com/ibestdk/Kosmos/main/ops/install-agent-autoupdate.sh | sudo bash
#   curl -fsSL https://raw.githubusercontent.com/ibestdk/Kosmos/main/ops/install-agent-autoupdate.sh | sudo bash -s -- --compose /root/kosmos/compose.kosmos-agent.yaml --run-now
#   sudo /usr/local/bin/kosmos-agent-updater.sh
#   curl -fsSL https://raw.githubusercontent.com/ibestdk/Kosmos/main/ops/install-agent-autoupdate.sh | sudo bash -s -- --uninstall

COMPOSE_FILE="/root/kosmos/compose.kosmos-agent.yaml"
INTERVAL_MINUTES="5"
RUN_NOW="false"
UNINSTALL="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --compose)
      COMPOSE_FILE="$2"
      shift 2
      ;;
    --interval)
      INTERVAL_MINUTES="$2"
      shift 2
      ;;
    --run-now)
      RUN_NOW="true"
      shift
      ;;
    --uninstall)
      UNINSTALL="true"
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

UPDATER_BIN="/usr/local/bin/kosmos-agent-updater.sh"
ENV_FILE="/etc/default/kosmos-agent-updater"
SERVICE_FILE="/etc/systemd/system/kosmos-agent-updater.service"
TIMER_FILE="/etc/systemd/system/kosmos-agent-updater.timer"

if [[ "$UNINSTALL" == "true" ]]; then
  systemctl disable --now kosmos-agent-updater.timer 2>/dev/null || true
  rm -f "$TIMER_FILE" "$SERVICE_FILE" "$UPDATER_BIN" "$ENV_FILE"
  systemctl daemon-reload
  echo "[kosmos-autoupdate] Uninstalled cleanly."
  exit 0
fi

if [[ ! -f "$COMPOSE_FILE" ]]; then
  echo "[kosmos-autoupdate] ERROR: Compose file not found at $COMPOSE_FILE" >&2
  echo "Pass --compose /path/to/compose.kosmos-agent.yaml" >&2
  exit 1
fi

cat <<EOF > "$ENV_FILE"
KOSMOS_AGENT_COMPOSE_FILE="${COMPOSE_FILE}"
EOF
chmod 600 "$ENV_FILE"

cat <<'SCRIPT' > "$UPDATER_BIN"
#!/usr/bin/env bash
set -euo pipefail

# shellcheck disable=SC1091
[[ -f /etc/default/kosmos-agent-updater ]] && source /etc/default/kosmos-agent-updater
COMPOSE_FILE="${KOSMOS_AGENT_COMPOSE_FILE:-/root/kosmos/compose.kosmos-agent.yaml}"

if [[ ! -f "$COMPOSE_FILE" ]]; then
  echo "[kosmos-agent-updater] Compose file missing: $COMPOSE_FILE" >&2
  exit 1
fi

# Extract KOSMOS_URL and KOSMOS_INGESTION_KEY from the compose file (or sibling .env)
extract_var() {
  local key="$1"
  local val=""
  val="$(grep -E "^[[:space:]]*${key}[:=]" "$COMPOSE_FILE" | head -n 1 | sed -E "s/^[[:space:]]*${key}[[:space:]]*[:=][[:space:]]*//; s/^[\"']//; s/[\"'][[:space:]]*$//" || true)"
  if [[ -z "$val" || "$val" == \$\{* ]]; then
    local env_sibling
    env_sibling="$(dirname "$COMPOSE_FILE")/.env"
    if [[ -f "$env_sibling" ]]; then
      val="$(grep -E "^${key}=" "$env_sibling" | head -n 1 | cut -d'=' -f2- | sed -E "s/^[\"']//; s/[\"'][[:space:]]*$//" || true)"
    fi
  fi
  printf '%s' "$val"
}

KOSMOS_URL="$(extract_var KOSMOS_URL)"
KOSMOS_KEY="$(extract_var KOSMOS_INGESTION_KEY)"
KOSMOS_URL="${KOSMOS_URL%/}"

if [[ -z "$KOSMOS_URL" ]]; then
  echo "[kosmos-agent-updater] Could not resolve KOSMOS_URL from $COMPOSE_FILE" >&2
  exit 1
fi

# Query central KOSMOS server (authenticated endpoint first, fallback to /health/live)
RESP=""
if [[ -n "$KOSMOS_KEY" ]]; then
  RESP="$(curl -fsS --max-time 10 -H "X-Ingestion-Key: ${KOSMOS_KEY}" "${KOSMOS_URL}/api/v1/ingest/agent/version" 2>/dev/null || true)"
fi
if [[ -z "$RESP" ]]; then
  RESP="$(curl -fsS --max-time 10 "${KOSMOS_URL}/health/live" 2>/dev/null || true)"
fi

TARGET_VERSION="$(printf '%s' "$RESP" | sed -nE 's/.*"version"[[:space:]]*:[[:space:]]*"([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' | head -n 1)"

if [[ ! "$TARGET_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "[kosmos-agent-updater] Server did not return a valid SemVer version from ${KOSMOS_URL} (skipping)."
  exit 0
fi

# Read currently configured image tag in compose file
CURRENT_IMAGE="$(grep -E '^[[:space:]]*image:' "$COMPOSE_FILE" | head -n 1 | sed -E 's/^[[:space:]]*image:[[:space:]]*//; s/["'"'"']//g; s/[[:space:]]+$//' || true)"
CURRENT_VERSION="$(printf '%s' "$CURRENT_IMAGE" | sed -nE 's/.*kosmos-api:([0-9]+\.[0-9]+\.[0-9]+).*/\1/p')"

if [[ -z "$CURRENT_VERSION" ]]; then
  echo "[kosmos-agent-updater] Could not parse current kosmos-api SemVer tag from: ${CURRENT_IMAGE}" >&2
  exit 1
fi

if [[ "$CURRENT_VERSION" == "$TARGET_VERSION" ]]; then
  exit 0
fi

IMAGE_BASE="${CURRENT_IMAGE%%:*}"
TARGET_IMAGE="${IMAGE_BASE}:${TARGET_VERSION}"

echo "[kosmos-agent-updater] Server is v${TARGET_VERSION}, local agent is v${CURRENT_VERSION}. Pulling ${TARGET_IMAGE}..."

# Pull-before-swap safety: never modify compose or stop the running container if pull fails
if ! docker pull "$TARGET_IMAGE" >/dev/null; then
  echo "[kosmos-agent-updater] Pull failed for ${TARGET_IMAGE}; keeping v${CURRENT_VERSION} running." >&2
  exit 1
fi

TMP_FILE="${COMPOSE_FILE}.tmp.$$"
sed -E "s|(kosmos-api:)[0-9]+\.[0-9]+\.[0-9]+|\1${TARGET_VERSION}|g" "$COMPOSE_FILE" > "$TMP_FILE"
mv "$TMP_FILE" "$COMPOSE_FILE"

# Remove any stale exited renamed containers from prior recreate attempts so up -d never hits name conflicts
docker ps -aq --filter "status=exited" --filter "name=_kosmos-" | xargs -r docker rm -f >/dev/null 2>&1 || true

docker compose -f "$COMPOSE_FILE" up -d --remove-orphans
echo "[kosmos-agent-updater] Upgraded KOSMOS agent cleanly: v${CURRENT_VERSION} -> v${TARGET_VERSION}"
SCRIPT

chmod 750 "$UPDATER_BIN"

cat <<EOF > "$SERVICE_FILE"
[Unit]
Description=KOSMOS Server-Synced Agent Auto-Updater
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=${UPDATER_BIN}
Nice=10
IOSchedulingClass=idle
EOF

cat <<EOF > "$TIMER_FILE"
[Unit]
Description=Check KOSMOS server version every ${INTERVAL_MINUTES}m and sync local agent

[Timer]
OnBootSec=90s
OnUnitActiveSec=${INTERVAL_MINUTES}m
RandomizedDelaySec=45s
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now kosmos-agent-updater.timer

echo "[kosmos-autoupdate] Installed systemd timer (every ${INTERVAL_MINUTES}m) watching ${COMPOSE_FILE}."
if [[ "$RUN_NOW" == "true" ]]; then
  echo "[kosmos-autoupdate] Running initial sync check now..."
  "$UPDATER_BIN"
fi
systemctl list-timers --no-pager kosmos-agent-updater.timer
