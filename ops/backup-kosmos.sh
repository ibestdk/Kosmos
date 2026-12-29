#!/usr/bin/env bash
set -euo pipefail

# KOSMOS Automated Encrypted PostgreSQL Backup Script
# Supports both Full backups and --slim backups (skips high-volume raw FirewallEvents while keeping
# 100% of FirewallHourlyRollups, TrafficTraceEvents, NetBirdFlowEvents, Alerts, Incidents, Assets,
# Users, Settings, and ISO 27001 Audit logs — typically ~50-150 MB compressed).
#
# Usage:
#   ./ops/backup-kosmos.sh --dir /var/backups/kosmos --slim
#   ./ops/backup-kosmos.sh --dir /var/backups/kosmos --passphrase-file /etc/kosmos/backup.key --rclone-dest remote:kosmos-backups
#   sudo ./ops/backup-kosmos.sh --install-timer --dir /var/backups/kosmos --slim

KOSMOS_DIR="${KOSMOS_DIR:-$(pwd)}"
BACKUP_DIR="${KOSMOS_BACKUP_DIR:-/var/backups/kosmos}"
KEEP_DAYS="${KOSMOS_BACKUP_KEEP_DAYS:-14}"
SLIM_MODE="false"
PASSPHRASE_FILE="${KOSMOS_BACKUP_KEY_FILE:-}"
RCLONE_DEST="${KOSMOS_BACKUP_RCLONE_DEST:-}"
INSTALL_TIMER="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --kosmos-dir) KOSMOS_DIR="$2"; shift 2 ;;
    --dir) BACKUP_DIR="$2"; shift 2 ;;
    --keep-days) KEEP_DAYS="$2"; shift 2 ;;
    --slim) SLIM_MODE="true"; shift ;;
    --passphrase-file) PASSPHRASE_FILE="$2"; shift 2 ;;
    --rclone-dest) RCLONE_DEST="$2"; shift 2 ;;
    --install-timer) INSTALL_TIMER="true"; shift ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

if [[ "$INSTALL_TIMER" == "true" ]]; then
  SCRIPT_PATH="$(readlink -f "$0")"
  SLIM_ARG=""
  [[ "$SLIM_MODE" == "true" ]] && SLIM_ARG="--slim"
  KEY_ARG=""
  [[ -n "$PASSPHRASE_FILE" ]] && KEY_ARG="--passphrase-file ${PASSPHRASE_FILE}"
  RCLONE_ARG=""
  [[ -n "$RCLONE_DEST" ]] && RCLONE_ARG="--rclone-dest ${RCLONE_DEST}"

  cat <<EOF > /etc/systemd/system/kosmos-backup.service
[Unit]
Description=KOSMOS Daily PostgreSQL Backup
After=docker.service

[Service]
Type=oneshot
WorkingDirectory=${KOSMOS_DIR}
ExecStart=${SCRIPT_PATH} --kosmos-dir ${KOSMOS_DIR} --dir ${BACKUP_DIR} --keep-days ${KEEP_DAYS} ${SLIM_ARG} ${KEY_ARG} ${RCLONE_ARG}
Nice=15
IOSchedulingClass=idle
EOF

  cat <<'EOF' > /etc/systemd/system/kosmos-backup.timer
[Unit]
Description=Run KOSMOS Daily PostgreSQL Backup at 03:15

[Timer]
OnCalendar=*-*-* 03:15:00
RandomizedDelaySec=10m
Persistent=true

[Install]
WantedBy=timers.target
EOF

  systemctl daemon-reload
  systemctl enable --now kosmos-backup.timer
  echo "[kosmos-backup] Installed daily 03:15 systemd timer -> ${BACKUP_DIR}"
  systemctl list-timers --no-pager kosmos-backup.timer
  exit 0
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

COMPOSE_ARGS=(-f "${KOSMOS_DIR}/compose.yaml")
[[ -f "${KOSMOS_DIR}/compose.opnsense.yaml" ]] && COMPOSE_ARGS+=(-f "${KOSMOS_DIR}/compose.opnsense.yaml")

STAMP="$(date -u +%Y%m%d-%H%M%SZ)"
MODE_TAG="full"
DUMP_ARGS=(pg_dump -U kosmos -d kosmos --format=custom --compress=6 --no-owner)
if [[ "$SLIM_MODE" == "true" ]]; then
  MODE_TAG="slim"
  DUMP_ARGS+=(--exclude-table-data='"FirewallEvents"')
fi

OUT_BASE="${BACKUP_DIR}/kosmos-${MODE_TAG}-${STAMP}.dump"
TMP_DUMP="${OUT_BASE}.tmp"

echo "[kosmos-backup] Starting ${MODE_TAG} backup from ${KOSMOS_DIR}..."
START_TS="$(date +%s)"

docker compose "${COMPOSE_ARGS[@]}" exec -T db "${DUMP_ARGS[@]}" > "$TMP_DUMP"

FINAL_FILE="$OUT_BASE"
if [[ -n "$PASSPHRASE_FILE" ]]; then
  if [[ ! -f "$PASSPHRASE_FILE" ]]; then
    rm -f "$TMP_DUMP"
    echo "[kosmos-backup] ERROR: Passphrase file not found: $PASSPHRASE_FILE" >&2
    exit 1
  fi
  FINAL_FILE="${OUT_BASE}.enc"
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -in "$TMP_DUMP" -out "${FINAL_FILE}.tmp" -pass "file:${PASSPHRASE_FILE}"
  rm -f "$TMP_DUMP"
  mv "${FINAL_FILE}.tmp" "$FINAL_FILE"
else
  mv "$TMP_DUMP" "$FINAL_FILE"
fi

chmod 600 "$FINAL_FILE"
sha256sum "$FINAL_FILE" > "${FINAL_FILE}.sha256"
chmod 600 "${FINAL_FILE}.sha256"

ELAPSED="$(( $(date +%s) - START_TS ))"
SIZE_HR="$(du -h "$FINAL_FILE" | cut -f1)"
echo "[kosmos-backup] Completed in ${ELAPSED}s: ${FINAL_FILE} (${SIZE_HR})"

if [[ -n "$RCLONE_DEST" ]]; then
  if command -v rclone >/dev/null 2>&1; then
    echo "[kosmos-backup] Uploading to off-host destination ${RCLONE_DEST}..."
    rclone copy "$FINAL_FILE" "$RCLONE_DEST"
    rclone copy "${FINAL_FILE}.sha256" "$RCLONE_DEST"
    echo "[kosmos-backup] Off-host upload succeeded."
  else
    echo "[kosmos-backup] WARNING: --rclone-dest set but rclone is not installed." >&2
  fi
fi

# Prune old local backups
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'kosmos-*.dump' -o -name 'kosmos-*.dump.enc' -o -name 'kosmos-*.sha256' \) -mtime +"$KEEP_DAYS" -delete
echo "[kosmos-backup] Pruned local backups older than ${KEEP_DAYS} days."
