export type ShiftHandoverBriefData = {
  generatedAt: string;
  site?: string | null;
  kpis: {
    activeHighAlerts: number;
    openIncidents: number;
    unacknowledgedIncidents: number;
    upcomingMaintenance: number;
    degradedProbes: number;
    problemAssets: number;
  };
  activeHighAlerts: { id: string; title: string; site: string; source: string; severity: number; lastSeen: string }[];
  openIncidents: { id: string; title: string; priority: number; status: string; owner?: string | null; acknowledged: boolean; checklistDone: number }[];
  upcomingMaintenance: { id: string; title: string; site: string; status: string; reference?: string | null }[];
  degradedProbes: { id: string; title: string; site: string; status: string; sslDaysRemaining?: number | null; lastError?: string | null }[];
  problemAssets: { id: string; name: string; site: string; status: string }[];
};

export function buildShiftBriefMarkdown(
  brief: ShiftHandoverBriefData,
  meta: { shiftName: string; outgoing: string; incoming: string; notes: string },
): string {
  const lines: string[] = [
    `# KOSMOS NOC Shift Handover Brief`,
    ``,
    `- **Shift:** ${meta.shiftName || "Standard Shift"}`,
    `- **Scope:** ${brief.site || "All Sites"}`,
    `- **Outgoing:** ${meta.outgoing}`,
    `- **Incoming:** ${meta.incoming || "TBD"}`,
    `- **Generated (UTC):** ${brief.generatedAt}`,
    ``,
    `## Operational Snapshot`,
    `- Active High/Critical Alerts: **${brief.kpis.activeHighAlerts}**`,
    `- Open Incidents: **${brief.kpis.openIncidents}** (${brief.kpis.unacknowledgedIncidents} unacknowledged)`,
    `- Problem / Stale Assets: **${brief.kpis.problemAssets}**`,
    `- Degraded Probes / Expiring SSL (<=14d): **${brief.kpis.degradedProbes}**`,
    `- Active / Scheduled Maintenance: **${brief.kpis.upcomingMaintenance}**`,
    ``,
  ];

  if (meta.notes.trim()) {
    lines.push(`## Handover Notes`, meta.notes.trim(), ``);
  }

  lines.push(`## Open Incidents`);
  if (!brief.openIncidents.length) {
    lines.push(`- None.`);
  } else {
    for (const inc of brief.openIncidents) {
      lines.push(`- [P${inc.priority}] ${inc.title} — ${inc.status} · Owner: ${inc.owner || "Unassigned"} · ${inc.acknowledged ? "Ack" : "Unack"} · Checklist: ${inc.checklistDone} step(s)`);
    }
  }
  lines.push(``);

  lines.push(`## Active High/Critical Alerts`);
  if (!brief.activeHighAlerts.length) {
    lines.push(`- None.`);
  } else {
    for (const a of brief.activeHighAlerts) {
      lines.push(`- [Sev ${a.severity}] ${a.title} (${a.site} · ${a.source})`);
    }
  }
  lines.push(``);

  lines.push(`## Degraded Synthetic Probes & Expiring SSL`);
  if (!brief.degradedProbes.length) {
    lines.push(`- All synthetic probes healthy and TLS certificates > 14d.`);
  } else {
    for (const p of brief.degradedProbes) {
      const ssl = p.sslDaysRemaining != null ? ` · SSL ${p.sslDaysRemaining}d` : "";
      lines.push(`- ${p.title} (${p.site}) — ${p.status}${ssl}${p.lastError ? ` · ${p.lastError}` : ""}`);
    }
  }
  lines.push(``);

  lines.push(`## Upcoming Maintenance`);
  if (!brief.upcomingMaintenance.length) {
    lines.push(`- None scheduled.`);
  } else {
    for (const m of brief.upcomingMaintenance) {
      lines.push(`- ${m.title} (${m.site || "Global"}) — ${m.status}${m.reference ? ` · ${m.reference}` : ""}`);
    }
  }

  return lines.join("\n");
}
