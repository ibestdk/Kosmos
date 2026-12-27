export type DutySlot = {
  hour: number;
  primary: string;
  escalation: string;
  escalateAfter: number;
};

export type HandoverIncident = {
  id: string;
  title: string;
  status: string;
  priority: number;
  owner?: string;
  openedAt: string;
  acknowledgedAt?: string;
  acknowledgedBy?: string;
  checklist?: string[];
};

export type HandoverNotice = {
  key: string;
  kind: string;
  message: string;
  incidentId?: string;
  at: string;
  recipient?: string;
  severity?: number;
};

export type PipelineHealthSummary = {
  issues: { key: string; kind: string; message: string; since?: string }[];
  lastRestore?: string;
  auditForwarding: boolean;
  notificationForwarding: boolean;
  autoTriage: boolean;
};

export type HandoverSummary = {
  currentDuty: DutySlot | null;
  nextDuty: DutySlot | null;
  openTotal: number;
  pageOpenCount: number;
  unacknowledgedCount: number;
  highPriorityCount: number;
  incidentsWithoutChecklistCount: number;
  noticeCount: number;
  pipelineIssueCount: number | null;
  lastRestore: string | null;
};

export function findDutyCoverage(slots: DutySlot[], nowHourUtc: number): {
  current: DutySlot | null;
  next: DutySlot | null;
} {
  const hour = ((Math.floor(nowHourUtc) % 24) + 24) % 24;
  const nextHour = (hour + 1) % 24;
  const current = slots.find(slot => slot.hour === hour) ?? null;
  const next = slots.find(slot => slot.hour === nextHour) ?? null;
  return { current, next };
}

export function summarizeHandover(input: {
  duty: DutySlot[];
  incidents: HandoverIncident[];
  totalOpen: number;
  notices: HandoverNotice[];
  health: PipelineHealthSummary | null;
  nowHourUtc: number;
}): HandoverSummary {
  const { current, next } = findDutyCoverage(input.duty, input.nowHourUtc);
  const openItems = input.incidents.filter(item => !["Closed", "Resolved"].includes(item.status));
  const unacknowledgedCount = openItems.filter(item => !item.acknowledgedAt).length;
  const highPriorityCount = openItems.filter(item => item.priority >= 3).length;
  const incidentsWithoutChecklistCount = openItems.filter(item => !(item.checklist?.length)).length;

  return {
    currentDuty: current,
    nextDuty: next,
    openTotal: Math.max(input.totalOpen, openItems.length),
    pageOpenCount: openItems.length,
    unacknowledgedCount,
    highPriorityCount,
    incidentsWithoutChecklistCount,
    noticeCount: input.notices.length,
    pipelineIssueCount: input.health ? input.health.issues.length : null,
    lastRestore: input.health?.lastRestore ?? null,
  };
}

export function formatHandoverMarkdown(
  summary: HandoverSummary,
  incidents: HandoverIncident[],
  notices: HandoverNotice[],
  meta: { generatedAtIso: string; generatedBy: string; includeOperatorDetails: boolean },
): string {
  const lines: string[] = [
    `# KOSMOS Shift Handover (${meta.generatedAtIso})`,
    `Prepared by: ${meta.generatedBy}`,
    "",
    "## On-call coverage",
    summary.currentDuty
      ? `- Current (${String(summary.currentDuty.hour).padStart(2, "0")}:00 UTC): Primary ${summary.currentDuty.primary || "Unassigned"} · Escalation ${summary.currentDuty.escalation || "None"} (${summary.currentDuty.escalateAfter} min)`
      : "- Current: No on-call slot configured for this UTC hour",
    summary.nextDuty
      ? `- Next (${String(summary.nextDuty.hour).padStart(2, "0")}:00 UTC): Primary ${summary.nextDuty.primary || "Unassigned"} · Escalation ${summary.nextDuty.escalation || "None"}`
      : "- Next: No on-call slot configured for the next UTC hour",
    "",
    `## Open incidents (${summary.openTotal} total · ${summary.unacknowledgedCount} unacknowledged · ${summary.highPriorityCount} high/critical)`,
  ];

  if (!incidents.length) {
    lines.push("- No open incidents.");
  } else {
    for (const item of incidents.slice(0, 10)) {
      const ack = item.acknowledgedAt ? `Ack by ${item.acknowledgedBy || "operator"}` : "Unacknowledged";
      const steps = item.checklist?.length ?? 0;
      lines.push(`- [P${item.priority}] ${item.title} (${item.status} · ${ack} · ${steps} checklist step${steps === 1 ? "" : "s"} done)`);
    }
  }

  if (meta.includeOperatorDetails) {
    lines.push(
      "",
      `## Operations notices (${summary.noticeCount})`,
    );
    if (!notices.length) {
      lines.push("- No active operations notices.");
    } else {
      for (const notice of notices.slice(0, 5)) {
        lines.push(`- ${notice.kind}: ${notice.message}`);
      }
    }
    lines.push(
      "",
      "## Pipeline health",
      summary.pipelineIssueCount === null
        ? "- Pipeline health unavailable."
        : `- Active pipeline issues: ${summary.pipelineIssueCount} · Last verified restore: ${summary.lastRestore ?? "None recorded"}`,
    );
  }

  return lines.join("\n");
}
