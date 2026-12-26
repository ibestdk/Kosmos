import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { Client, eventually } from "./client.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const composeFile = join(root, "compose.yaml");
const context = process.argv[2];
assert(context && process.argv.length === 3, "Usage: node scripts/compose-restore-drill.mjs <local-docker-context>");
const endpoint = execFileSync("docker", ["context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"],
  { encoding: "utf8" }).trim();
assert(/^(npipe:\/\/\/\/\.\/pipe\/dockerDesktopLinuxEngine|unix:\/\/\/var\/run\/docker.sock)$/.test(endpoint),
  "Select a local Linux Docker engine. Remote endpoints are not supported.");

const suffix = randomUUID().slice(0, 8);
const version = readFileSync(join(root, "VERSION"), "utf8").trim();
const admin = "restore-admin";
const viewer = "restore-viewer";
const password = "Aa1_" + randomBytes(20).toString("hex");
const appPassword = randomBytes(32).toString("hex");
const dbPassword = randomBytes(32).toString("hex");
const folder = mkdtempSync(join(tmpdir(), "kosmos-restore-drill-"));
const envFile = join(folder, "empty.env");
const dump = join(folder, "backup.dump");
const corrupt = join(folder, "corrupt.dump");
writeFileSync(envFile, "", { mode: 0o600 });
writeFileSync(corrupt, "Invalid PostgreSQL dump fixture.", { mode: 0o600 });

const inherited = { ...process.env };
for (const match of readFileSync(composeFile, "utf8").matchAll(/\$\{([A-Z0-9_]+)/g)) delete inherited[match[1]];
const docker = ["--context", context];
const stacks = [];

function stack(name, subnet) {
  const project = "kosmos-drill-" + name + "-" + suffix;
  const env = { ...inherited, ALLOW_INSECURE_HTTP: "true", KOSMOS_BIND: "127.0.0.1",
    KOSMOS_PORT: "0", KOSMOS_TLS_PORT: "0", KOSMOS_SUBNET: subnet + ".0/24",
    KOSMOS_DYNAMIC_IP_RANGE: subnet + ".128/25", KOSMOS_PROXY_IP: subnet + ".2",
    KOSMOS_VERSION: version, KOSMOS_DB_PASSWORD: dbPassword, KOSMOS_APP_DB_PASSWORD: appPassword,
    ADMIN_USERNAME: admin, ADMIN_PASSWORD: password };
  const args = [...docker, "compose", "--env-file", envFile, "-f", composeFile, "-p", project];
  const options = { encoding: "utf8", env, timeout: 180_000 };
  const run = (...command) => execFileSync("docker", [...args, ...command], options).trim();
  const sql = query => run("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-XAt", "-v", "ON_ERROR_STOP=1", "-c", query);
  const ready = async () => {
    const port = run("port", "gateway", "8080").split(":").at(-1);
    assert(/^\d+$/.test(port), "Gateway must have a local HTTP port.");
    const origin = "http://127.0.0.1:" + port;
    await eventually(async () => {
      try { return (await fetch(origin + "/health/ready", { signal: AbortSignal.timeout(1500) })).ok; }
      catch { return false; }
    }, 60_000);
    return origin;
  };
  const result = { project, run, sql, ready, args, options };
  stacks.push(result);
  return result;
}

const summarySql = `SELECT json_build_object(
  'migrations', (SELECT count(*) FROM "__EFMigrationsHistory"),
  'incidents', (SELECT count(*) FROM "Incidents"),
  'auditEvents', (SELECT count(*) FROM "Activities"),
  'integrations', (SELECT count(*) FROM "Integrations"))`;
const clusterSql = "SELECT system_identifier FROM pg_control_system()";
const elapsed = start => Math.round(performance.now() - start);

try {
  const source = stack("source", "172.30.219");
  const target = stack("target", "172.30.220");
  source.run("up", "-d");
  const origin = await source.ready();
  source.run("run", "--rm", "--no-deps", "-e", "ADMIN_USERNAME", "-e", "ADMIN_PASSWORD", "api", "bootstrap-admin");
  const sourceAdmin = new Client(origin);
  await sourceAdmin.login(admin, password);
  await sourceAdmin.request("/users", { method: "POST", body: { username: viewer, password, role: "Viewer" }, expected: 204 });
  execFileSync(process.execPath, [join(root, "scripts", "demo.mjs"), "--seed"], { cwd: root, encoding: "utf8", timeout: 60_000,
    env: { ...inherited, KOSMOS_URL: origin, KOSMOS_ADMIN_USERNAME: admin, KOSMOS_ADMIN_PASSWORD: password } });
  const alertId = await eventually(() => source.sql('SELECT "Id" FROM "Alerts" WHERE "Demo" LIMIT 1'));
  const incident = await sourceAdmin.request("/incidents", { method: "POST", expected: 201,
    body: { title: "Disposable restore drill", priority: 2, alertIds: [alertId] } });
  const before = JSON.parse(source.sql(summarySql));
  assert(before.migrations > 0 && before.incidents > 0 && before.auditEvents > 0 && before.integrations > 0);

  const backupStart = performance.now();
  source.run("exec", "-T", "db", "pg_dump", "-U", "kosmos", "-d", "kosmos", "-Fc", "-f", "/tmp/drill.dump");
  source.run("cp", "db:/tmp/drill.dump", dump);
  const backupMs = elapsed(backupStart);

  target.run("up", "-d", "--wait", "db");
  assert.notEqual(source.sql(clusterSql), target.sql(clusterSql), "Restore must run on a fresh cluster.");
  assert.match(target.sql("SHOW server_version"), /^17\./);
  target.run("cp", corrupt, "db:/tmp/corrupt.dump");
  const invalid = spawnSync("docker", [...target.args, "exec", "-T", "db", "pg_restore", "-U", "kosmos", "-d", "kosmos",
    "--exit-on-error", "--single-transaction", "/tmp/corrupt.dump"], target.options);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /input file does not appear to be a valid archive/i);
  assert.equal(target.sql(`SELECT to_regclass('public."Incidents"') IS NULL`), "t");

  const restoreStart = performance.now();
  target.run("cp", dump, "db:/tmp/drill.dump");
  target.run("exec", "-T", "db", "pg_restore", "-U", "kosmos", "-d", "kosmos", "--no-owner", "--no-acl",
    "--exit-on-error", "--single-transaction", "/tmp/drill.dump");
  const restoreMs = elapsed(restoreStart);
  const after = JSON.parse(target.sql(summarySql));
  assert.deepEqual(after, before);

  const readinessStart = performance.now();
  target.run("up", "-d");
  const restoredOrigin = await target.ready();
  const readinessMs = elapsed(readinessStart);
  const restoredAdmin = new Client(restoredOrigin);
  await restoredAdmin.login(admin, password);
  const restored = await restoredAdmin.request("/incidents/" + incident.id);
  assert.equal(restored.incident.title, incident.title);
  assert(restored.alerts.some(alert => alert.id === alertId));
  const restoredViewer = new Client(restoredOrigin);
  await restoredViewer.login(viewer, password);
  await restoredViewer.request("/auth-audit", { expected: 403 });
  console.log(JSON.stringify({ version, postgres: target.sql("SHOW server_version"), dumpBytes: statSync(dump).size,
    backupMs, restoreMs, readinessMs, before, after, separateClusters: true, incidentAndAlert: "verified",
    roles: "verified", invalidArchive: "rejected; database stayed empty" }, null, 2));
} finally {
  for (const disposable of stacks.reverse()) {
    try { disposable.run("down", "--volumes"); }
    catch { console.error("Could not clean up disposable project " + disposable.project); process.exitCode = 1; }
  }
  for (const path of [envFile, dump, corrupt]) rmSync(path, { force: true });
  rmdirSync(folder);
}
