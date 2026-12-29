#!/usr/bin/env bash
set -euo pipefail

# KOSMOS Backup Verification & Restore Drill Script
# Verifies SHA-256 checksum, optionally decrypts AES-256-CBC backups, and runs a safe
# isolated restore drill inside a disposable PostgreSQL container without touching production.
#
# Usage:
#   ./ops/restore-kosmos.sh --file /var/backups/kosmos/kosmos-slim-20261229-031500Z.dump --drill
#   ./ops/restore-kosmos.sh --file /var/backups/kosmos/kosmos-slim-20261229-031500Z.dump.enc --passphrase-file /etc/kosmos/backup.key --drill

BACKUP_FILE=""
PASSPHRASE_FILE="${KOSMOS_BACKUP_KEY_FILE:-}"
DRILL_MODE="false"
PG_IMAGE="${KOSMOS_POSTGRES_IMAGE:-ghcr.io/ibestdk/kosmos-postgres:0.25.5}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --file) BACKUP_FILE="$2"; shift 2 ;;
    --passphrase-file) PASSPHRASE_FILE="$2"; shift 2 ;;
    --drill) DRILL_MODE="true"; shift ;;
    --pg-image) PG_IMAGE="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$BACKUP_FILE" || ! -f "$BACKUP_FILE" ]]; then
  echo "Usage: $0 --file /path/to/kosmos-*.dump[.enc] [--passphrase-file /path/to/key] --drill" >&2
  exit 1
fi

if [[ "$DRILL_MODE" != "true" ]]; then
  echo "[kosmos-restore] Safety guard: pass --drill to run an isolated disposable restore verification." >&2
  echo "[kosmos-restore] For production in-place restore, stop api/web first and run pg_restore manually after backing up current state." >&2
  exit 1
fi

if [[ -f "${BACKUP_FILE}.sha256" ]]; then
  echo "[kosmos-restore] Verifying SHA-256 checksum..."
  (cd "$(dirname "$BACKUP_FILE")" && sha256sum -c "$(basename "${BACKUP_FILE}.sha256")")
fi

WORK_DIR="$(mktemp -d /tmp/kosmos-restore-drill.XXXXXX)"
CONTAINER_NAME="kosmos-restore-drill-$$"
cleanup() {
  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

DUMP_PATH="$BACKUP_FILE"
if [[ "$BACKUP_FILE" == *.enc ]]; then
  if [[ -z "$PASSPHRASE_FILE" || ! -f "$PASSPHRASE_FILE" ]]; then
    echo "[kosmos-restore] ERROR: Encrypted backup requires --passphrase-file" >&2
    exit 1
  fi
  DUMP_PATH="${WORK_DIR}/decrypted.dump"
  echo "[kosmos-restore] Decrypting AES-256-CBC backup..."
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in "$BACKUP_FILE" -out "$DUMP_PATH" -pass "file:${PASSPHRASE_FILE}"
fi

START_TS="$(date +%s)"
echo "[kosmos-restore] Starting isolated PostgreSQL container (${CONTAINER_NAME})..."
docker run -d --rm --name "$CONTAINER_NAME" \
  -e POSTGRES_DB=kosmos \
  -e POSTGRES_USER=kosmos \
  -e POSTGRES_PASSWORD=drill-ephemeral-password \
  "$PG_IMAGE" >/dev/null

for _ in $(seq 1 30); do
  if docker exec "$CONTAINER_NAME" pg_isready -U kosmos -d kosmos >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "[kosmos-restore] Restoring backup into isolated drill database..."
docker exec -i "$CONTAINER_NAME" pg_restore -U kosmos -d kosmos --no-owner --no-privileges --exit-on-error < "$DUMP_PATH"

ELAPSED="$(( $(date +%s) - START_TS ))"
echo "[kosmos-restore] Restore drill SUCCEEDED in ${ELAPSED}s. Row verification:"
docker exec "$CONTAINER_NAME" psql -U kosmos -d kosmos -c '
SELECT
  (SELECT COUNT(*) FROM "AspNetUsers") AS users,
  (SELECT COUNT(*) FROM "Integrations") AS integrations,
  (SELECT COUNT(*) FROM "Assets") AS assets,
  (SELECT COUNT(*) FROM "Alerts") AS alerts,
  (SELECT COUNT(*) FROM "Incidents") AS incidents,
  (SELECT COUNT(*) FROM "Activities") AS audit_rows,
  (SELECT COUNT(*) FROM "IngressRoutes") AS ingress_routes,
  (SELECT COUNT(*) FROM "FirewallRollupHours") AS rollup_hours,
  (SELECT COUNT(*) FROM "TrafficTraceEvents") AS traffic_traces,
  (SELECT COUNT(*) FROM "NetBirdFlowEvents") AS netbird_flows;
'
echo "[kosmos-restore] Record this drill in KOSMOS -> Operations Desk -> Restore verification for ISO 27001 evidence."
