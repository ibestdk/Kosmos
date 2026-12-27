import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(__dirname, "../../examples/netbird-peer-availability.json");
const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));

const MAX_FUTURE_SKEW_SECONDS = 60;
const FORBIDDEN_READ_MODEL_KEYS = ["key", "wireguard_key", "connection_ip", "ssh_enabled", "user_id", "token"];

function parseObservedAtUtc(rawLastSeen, evaluatedAtMs) {
  if (!rawLastSeen || typeof rawLastSeen !== "string" || !rawLastSeen.trim()) {
    return null;
  }
  const ms = Date.parse(rawLastSeen.trim());
  if (!Number.isFinite(ms)) return null;
  const dt = new Date(ms);
  if (dt.getUTCFullYear() <= 1) return null;
  if ((ms - evaluatedAtMs) / 1000 > MAX_FUTURE_SKEW_SECONDS) return null;
  return dt.toISOString().replace(".000Z", "Z");
}

function mapSnapshots(doc, { allowedSites, requestedSite = null }) {
  const evaluatedAtMs = Date.parse(doc.evaluatedAtUtc);
  const threshold = doc.freshnessThresholdSeconds;
  const allowed = new Set(allowedSites.map((s) => s.toLowerCase()));

  if (requestedSite && !allowed.has(requestedSite.toLowerCase())) {
    return {
      siteAccessDenied: true,
      peers: [],
      summary: {
        total: 0,
        connected: 0,
        disconnected: 0,
        stale: 0,
        unknown: 0,
        duplicateObservationsMerged: 0,
        rejectedInvalidRecords: 0,
      },
    };
  }

  const map = new Map();
  let duplicateObservationsMerged = 0;
  let rejectedInvalidRecords = 0;

  for (const snapshot of doc.snapshots) {
    const siteLower = snapshot.site.toLowerCase();
    if (!allowed.has(siteLower)) continue;
    if (requestedSite && siteLower !== requestedSite.toLowerCase()) continue;

    for (const raw of snapshot.peers) {
      const id = typeof raw.id === "string" ? raw.id.trim() : "";
      if (!id) {
        rejectedInvalidRecords += 1;
        continue;
      }

      const peerKey = `${snapshot.site}::${snapshot.sourceInstance}::${id}`;
      const reportedState =
        raw.connected === true ? "connected" : raw.connected === false ? "disconnected" : "unknown";
      const observedAtUtc = parseObservedAtUtc(raw.last_seen, evaluatedAtMs);

      let freshness;
      let availabilityState;
      let ageSeconds;

      if (reportedState === "unknown" || observedAtUtc === null) {
        freshness = "unknown";
        availabilityState = "unknown";
        ageSeconds = null;
      } else {
        const delta = (evaluatedAtMs - Date.parse(observedAtUtc)) / 1000;
        ageSeconds = delta < 0 ? 0 : Math.floor(delta);
        if (ageSeconds > threshold) {
          freshness = "stale";
          availabilityState = "stale";
        } else {
          freshness = "fresh";
          availabilityState = reportedState;
        }
      }

      const candidate = {
        site: snapshot.site,
        sourceInstance: snapshot.sourceInstance,
        peerKey,
        providerPeerId: id,
        displayName: (raw.name || raw.hostname || id).trim(),
        overlayIp: raw.ip ?? null,
        dnsLabel: raw.dns_label ?? null,
        reportedState,
        availabilityState,
        freshness,
        observedAtUtc,
        ageSeconds,
        duplicateObservations: 0,
      };

      const existing = map.get(peerKey);
      if (existing) {
        duplicateObservationsMerged += 1;
        existing.duplicateObservations += 1;
        const incomingMs = candidate.observedAtUtc ? Date.parse(candidate.observedAtUtc) : -Infinity;
        const existingMs = existing.observedAtUtc ? Date.parse(existing.observedAtUtc) : -Infinity;
        if (incomingMs > existingMs) {
          map.set(peerKey, { ...candidate, duplicateObservations: existing.duplicateObservations });
        }
      } else {
        map.set(peerKey, candidate);
      }
    }
  }

  const peers = [...map.values()].sort((a, b) => a.peerKey.localeCompare(b.peerKey));
  return {
    siteAccessDenied: false,
    peers,
    summary: {
      total: peers.length,
      connected: peers.filter((p) => p.availabilityState === "connected").length,
      disconnected: peers.filter((p) => p.availabilityState === "disconnected").length,
      stale: peers.filter((p) => p.availabilityState === "stale").length,
      unknown: peers.filter((p) => p.availabilityState === "unknown").length,
      duplicateObservationsMerged,
      rejectedInvalidRecords,
    },
  };
}

test("NetBird fixture uses synthetic RFC 6598 / RFC 5737 / .example data only", () => {
  for (const snapshot of fixture.snapshots) {
    assert.match(snapshot.site, /^fixture-/);
    for (const peer of snapshot.peers) {
      if (peer.ip) {
        assert.match(peer.ip, /^100\.64\./, `Expected RFC 6598 synthetic overlay IP, got ${peer.ip}`);
      }
      if (peer.connection_ip) {
        assert.match(
          peer.connection_ip,
          /^(192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)/,
          `Expected RFC 5737 documentation IP, got ${peer.connection_ip}`,
        );
      }
      if (peer.dns_label) {
        assert.match(peer.dns_label, /\.example$/, `Expected RFC 2606 .example DNS label, got ${peer.dns_label}`);
      }
    }
  }
});

test("NetBird fixture covers connected, disconnected, stale, unknown, duplicate identity, and invalid rejection", () => {
  const bkk = mapSnapshots(fixture, { allowedSites: ["fixture-bangkok"] });
  assert.equal(bkk.siteAccessDenied, false);
  assert.deepEqual(bkk.summary, fixture.expected.bangkokSummary);

  const expectedBkkPeers = fixture.expected.peers.filter((p) => p.site === "fixture-bangkok");
  assert.deepEqual(bkk.peers, expectedBkkPeers);

  for (const peer of bkk.peers) {
    for (const forbidden of FORBIDDEN_READ_MODEL_KEYS) {
      assert.equal(Object.hasOwn(peer, forbidden), false, `Server-only field ${forbidden} leaked into read model`);
    }
  }
});

test("NetBird site isolation keeps reused providerPeerId separate and denies unauthorized cross-site reads", () => {
  const cnx = mapSnapshots(fixture, { allowedSites: ["fixture-chiang-mai"] });
  assert.equal(cnx.siteAccessDenied, false);
  assert.deepEqual(cnx.summary, fixture.expected.chiangMaiSummary);

  const denied = mapSnapshots(fixture, {
    allowedSites: ["fixture-bangkok"],
    requestedSite: "fixture-chiang-mai",
  });
  assert.equal(denied.siteAccessDenied, true);
  assert.equal(denied.peers.length, 0);

  const both = mapSnapshots(fixture, {
    allowedSites: ["fixture-bangkok", "fixture-chiang-mai"],
  });
  assert.deepEqual(both.peers, fixture.expected.peers);
  const reusedPeers = both.peers.filter((p) => p.providerPeerId === "nb-peer-001");
  assert.equal(reusedPeers.length, 2);
  assert.notEqual(reusedPeers[0].peerKey, reusedPeers[1].peerKey);
});
