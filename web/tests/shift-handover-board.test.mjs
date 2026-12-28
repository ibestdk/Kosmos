import test from "node:test";
import assert from "node:assert/strict";
import { buildShiftBriefMarkdown } from "../components/kosmos/noc-shift-handover-board-model.ts";

test("buildShiftBriefMarkdown produces structured markdown with KPIs, incidents, probes, and notes", () => {
  const md = buildShiftBriefMarkdown(
    {
      generatedAt: "2026-12-28T06:00:00Z",
      site: "BKK-DC1",
      kpis: {
        activeHighAlerts: 2,
        openIncidents: 1,
        unacknowledgedIncidents: 0,
        upcomingMaintenance: 1,
        degradedProbes: 1,
        problemAssets: 1,
      },
      activeHighAlerts: [{ id: "al1", title: "ISP1 BGP Flap", site: "BKK-DC1", source: "zabbix", severity: 4, lastSeen: "2026-12-28T05:55:00Z" }],
      openIncidents: [{ id: "in1", title: "Core Switch SFP Warning", priority: 3, status: "Open", owner: "noc-a", acknowledged: true, checklistDone: 2 }],
      upcomingMaintenance: [{ id: "m1", title: "OPNsense HA Firmware", site: "BKK-DC1", status: "Scheduled", reference: "CHG-901" }],
      degradedProbes: [{ id: "p1", title: "Public API TLS", site: "BKK-DC1", status: "Degraded", sslDaysRemaining: 9, lastError: "Renew soon" }],
      problemAssets: [{ id: "as1", name: "bkk-wan-gw01", site: "BKK-DC1", status: "Problem" }],
    },
    { shiftName: "Night -> Morning", outgoing: "alice", incoming: "bob", notes: "Watch ISP1 jitter." },
  );

  assert(md.includes("# KOSMOS NOC Shift Handover Brief"));
  assert(md.includes("Night -> Morning"));
  assert(md.includes("Watch ISP1 jitter."));
  assert(md.includes("Core Switch SFP Warning"));
  assert(md.includes("ISP1 BGP Flap"));
  assert(md.includes("SSL 9d"));
  assert(md.includes("OPNsense HA Firmware"));
});
