import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const collectorsDir = path.resolve(__dirname, "../../scripts/collectors");

const scripts = [
  { file: "proxmox-collector.mjs", expectedCollector: "infrastructure", minPayloads: 3 },
  { file: "k8s-collector.mjs", expectedCollector: "containers", minPayloads: 3 },
  { file: "snmp-interface-collector.mjs", expectedCollector: "interfaces", minPayloads: 1 },
  { file: "external-db-collector.mjs", expectedCollector: "databases", minPayloads: 1 },
];

for (const { file, expectedCollector, minPayloads } of scripts) {
  test(`collector script ${file} emits valid schemaVersion=1 noc-snapshot payloads in --dry-run mode`, () => {
    const stdout = execFileSync(process.execPath, [path.join(collectorsDir, file), "--dry-run"], {
      encoding: "utf8",
      timeout: 10_000,
    });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.dryRun, true);
    assert(Array.isArray(parsed.payloads) && parsed.payloads.length >= minPayloads);
    for (const payload of parsed.payloads) {
      assert.equal(payload.schemaVersion, 1);
      assert.equal(payload.collector, expectedCollector);
      assert(Array.isArray(payload.items) && payload.items.length >= 1);
      for (const item of payload.items) {
        assert(typeof item.externalKey === "string" && item.externalKey.length > 0);
        assert(typeof item.title === "string" && item.title.length > 0);
      }
    }
  });
}
