# KOSMOS Engineering Command Center

Standalone Next.js mission-control dashboard that mirrors `ibestdk/Kosmos` GitHub Project `#1`, Issues, Pull Requests, GitHub Actions runs, and optional agent heartbeats in real time over Server-Sent Events (SSE).

## Quick Start (Local)

```bash
cd command-center
cp .env.example .env.local
# Set KOSMOS_GITHUB_TOKEN (read access to ibestdk/Kosmos + Project #1)
npm ci
npm run dev
# Open http://127.0.0.1:4317
```

## Docker Compose

```bash
cd command-center
docker compose up --build
```

The container listens on `127.0.0.1:4317` and exposes `/api/health`.

## API Endpoints

- `GET /api/health` — Readiness/health status for Docker Compose healthchecks.
- `GET /api/snapshot` — Latest synchronized engineering snapshot (`Cache-Control: no-store`).
- `POST /api/refresh` — Trigger an immediate manual sync (debounced).
- `GET /api/stream` — Server-Sent Events (`event: snapshot`) live stream with 15s keepalive.
- `POST /api/webhook` — Optional GitHub webhook trigger verified via `X-Hub-Signature-256` (`KOSMOS_WEBHOOK_SECRET`; returns `404` when unconfigured).
- `POST /api/heartbeat` — Optional agent heartbeat receiver verified via per-agent `Authorization: Bearer <token>` (`KOSMOS_HEARTBEAT_*`; returns `404` when unconfigured).

## Verification

```bash
npm run typecheck
npm run lint
npm test
npm run build
```
