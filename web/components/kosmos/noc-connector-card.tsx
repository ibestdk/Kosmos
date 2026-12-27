"use client";

import { useState } from "react";
import { RefreshCw, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { date, request, useRead, type User } from "./api";
import { Panel, Pill } from "./shared";

type ConnectorStatus = {
  kind: "proxmox" | "k8s";
  configured: boolean;
  enabled: boolean;
  baseUrl?: string;
  site: string;
  clusterName: string;
  pollIntervalSeconds: number;
  hasToken?: boolean;
  lastSyncAt?: string | null;
  lastError?: string | null;
  lastSyncedCount: number;
};

const LABELS: Record<"proxmox" | "k8s", { title: string; subtitle: string; urlPlaceholder: string; tokenHint: string }> = {
  proxmox: {
    title: "Proxmox VE Live Poller (Read-Only)",
    subtitle: "Built-in 24/7 poller for Proxmox nodes, VMs, LXCs, and storage pools via PVE API Token.",
    urlPlaceholder: "https://pve.example.internal:8006",
    tokenHint: "PVE API Token (user@pam!kosmos=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx)",
  },
  k8s: {
    title: "Kubernetes / K3s Live Poller (Read-Only)",
    subtitle: "Built-in 24/7 poller for cluster nodes and pod workloads via read-only ServiceAccount Bearer token.",
    urlPlaceholder: "https://k3s-api.example.internal:6443",
    tokenHint: "Read-only Bearer token (ServiceAccount with get/list on nodes & pods)",
  },
};

export function NocConnectorCard({
  kind,
  user,
  revision,
  onSynced,
}: {
  kind: "proxmox" | "k8s";
  user: User;
  revision: number;
  onSynced?: () => void;
}) {
  const canOperate = user.role !== "Viewer";
  const isAdmin = user.role === "Admin";
  const meta = LABELS[kind];
  const [localRev, setLocalRev] = useState(0);
  const [showConfig, setShowConfig] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const status = useRead<ConnectorStatus>(
    canOperate ? `/noc/connectors/${kind}/${isAdmin ? "config" : "status"}` : null,
    revision + localRev,
  );

  const [baseUrl, setBaseUrl] = useState("");
  const [site, setSite] = useState("Default");
  const [clusterName, setClusterName] = useState(kind === "proxmox" ? "pve-primary" : "k3s-primary");
  const [pollSec, setPollSec] = useState("300");
  const [enabled, setEnabled] = useState(true);
  const [apiToken, setApiToken] = useState("");

  if (!canOperate) return null;

  function openConfig() {
    if (status.value) {
      setBaseUrl(status.value.baseUrl ?? "");
      setSite(status.value.site || "Default");
      setClusterName(status.value.clusterName || (kind === "proxmox" ? "pve-primary" : "k3s-primary"));
      setPollSec(String(status.value.pollIntervalSeconds || 300));
      setEnabled(status.value.enabled);
    }
    setApiToken("");
    setNotice(null);
    setErrorMsg(null);
    setShowConfig(v => !v);
  }

  async function saveConfig(clearToken = false) {
    setSaving(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      await request<ConnectorStatus>(`/noc/connectors/${kind}/config`, "PUT", {
        enabled: clearToken ? false : enabled,
        baseUrl: baseUrl.trim(),
        site: site.trim() || "Default",
        clusterName: clusterName.trim(),
        pollIntervalSeconds: Number(pollSec) || 300,
        apiToken: clearToken ? undefined : (apiToken.trim() || undefined),
        clearToken,
      });
      setApiToken("");
      setNotice(clearToken ? "Stored token cleared." : "Connector configuration saved (token encrypted at rest).");
      setLocalRev(r => r + 1);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Failed to save connector configuration.");
    } finally {
      setSaving(false);
    }
  }

  async function syncNow() {
    setSyncing(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await request<{ ok: boolean; error?: string; syncedCount: number }>(`/noc/connectors/${kind}/sync`, "POST");
      if (res.ok) {
        setNotice(`Synced ${res.syncedCount} live ${kind === "proxmox" ? "Proxmox" : "Kubernetes"} items.`);
        onSynced?.();
      } else {
        setErrorMsg(res.error || "Sync failed.");
      }
      setLocalRev(r => r + 1);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : "Sync request failed.");
    } finally {
      setSyncing(false);
    }
  }

  const s = status.value;
  const pillTone = s?.lastError ? "high" : s?.configured && s.enabled ? "healthy" : s?.configured ? "medium" : undefined;
  const pillText = s?.lastError ? "Sync error" : s?.configured && s.enabled ? "Live polling" : s?.configured ? "Paused" : "Not configured";

  return (
    <Panel
      title={meta.title}
      action={
        <div className="actions">
          <Pill tone={pillTone}>{pillText}</Pill>
          <Button type="button" size="xs" variant="outline" disabled={syncing || !s?.configured} onClick={syncNow}>
            <RefreshCw size={12} aria-hidden="true" />
            {syncing ? "Syncing…" : "Sync Now"}
          </Button>
          {isAdmin && (
            <Button type="button" size="xs" variant="secondary" onClick={openConfig}>
              <Settings2 size={12} aria-hidden="true" />
              {showConfig ? "Close" : "Configure"}
            </Button>
          )}
        </div>
      }
    >
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>{meta.subtitle}</p>
        {s && (
          <div className="health-grid">
            <div><span>Cluster</span><strong>{s.clusterName || "—"}</strong></div>
            <div><span>Site</span><strong>{s.site || "Default"}</strong></div>
            <div><span>Synced objects</span><strong>{s.lastSyncedCount}</strong></div>
            <div><span>Last sync</span><strong>{s.lastSyncAt ? date(s.lastSyncAt) : "Never"}</strong></div>
          </div>
        )}
        {s?.lastError && <p className="muted" role="alert">Last error: {s.lastError}</p>}
        {notice && <p role="status">{notice}</p>}
        {errorMsg && <p role="alert">{errorMsg}</p>}

        {showConfig && isAdmin && (
          <form
            className="stack"
            onSubmit={e => {
              e.preventDefault();
              void saveConfig(false);
            }}
          >
            <div className="detail-grid">
              <label>
                API Base URL (HTTPS)
                <input type="url" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} placeholder={meta.urlPlaceholder} />
              </label>
              <label>
                Cluster / Instance Name
                <input type="text" value={clusterName} onChange={e => setClusterName(e.target.value)} />
              </label>
              <label>
                Site
                <input type="text" value={site} onChange={e => setSite(e.target.value)} />
              </label>
              <label>
                Poll Interval (seconds)
                <input type="number" min={60} max={86400} value={pollSec} onChange={e => setPollSec(e.target.value)} />
              </label>
            </div>
            <label>
              {meta.tokenHint} {s?.hasToken ? "(stored & encrypted — leave blank to keep)" : ""}
              <input type="password" value={apiToken} onChange={e => setApiToken(e.target.value)} placeholder="Paste read-only API token" autoComplete="off" />
            </label>
            <div className="actions">
              <label style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
                <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />
                Enable 24/7 background polling
              </label>
              <Button type="submit" size="sm" disabled={saving}>{saving ? "Saving…" : "Save Connector"}</Button>
              {s?.hasToken && (
                <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => void saveConfig(true)}>
                  Clear Token
                </Button>
              )}
            </div>
          </form>
        )}
      </div>
    </Panel>
  );
}
