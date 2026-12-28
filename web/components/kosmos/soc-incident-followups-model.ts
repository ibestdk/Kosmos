export type FollowUpStatus = "Open" | "InProgress" | "Completed" | "Cancelled";
export type ReviewState = "None" | "ReadyForReview" | "Reviewed";

export type FollowUpItem = {
  id: string;
  incidentId: string;
  title: string;
  ownerUsername?: string | null;
  dueAt?: string | null;
  status: FollowUpStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
};

export function canMarkReadyForReview(status: string, resolution?: string | null): boolean {
  return (status === "Closed" || status === "Resolved") && Boolean(resolution?.trim());
}

export function reviewStateLabel(state?: string | null): string {
  switch (state) {
    case "ReadyForReview":
      return "Ready for review";
    case "Reviewed":
      return "Reviewed";
    default:
      return "Not started";
  }
}

export function isFollowUpOverdue(item: Pick<FollowUpItem, "status" | "dueAt">, nowMs: number): boolean {
  if (!item.dueAt || item.status === "Completed" || item.status === "Cancelled") return false;
  const due = Date.parse(item.dueAt);
  return Number.isFinite(due) && due < nowMs;
}

export function summarizeFollowUps(items: FollowUpItem[], nowMs: number) {
  let open = 0;
  let inProgress = 0;
  let completed = 0;
  let overdue = 0;
  for (const item of items) {
    if (item.status === "Open") open++;
    else if (item.status === "InProgress") inProgress++;
    else if (item.status === "Completed") completed++;
    if (isFollowUpOverdue(item, nowMs)) overdue++;
  }
  return { total: items.length, open, inProgress, completed, overdue };
}
