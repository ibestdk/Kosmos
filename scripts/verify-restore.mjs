import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { basename, resolve } from "node:path";
import { Client, eventually } from "./client.mjs";

const [dumpPath, record, evidence] = process.argv.slice(2);
if (!dumpPath || (record !== undefined && (record !== "--record" || !evidence || evidence.length > 500))) {
  throw new Error("Usage: node scripts/verify-restore.mjs <custom-format.dump> [--record <evidence reference>]");
}
const dump = resolve(dumpPath);
if (!statSync(dump).isFile()) throw new Error("Provide a custom-format PostgreSQL dump file.");
const name = "kosmos-restore-check-" + randomUUID();
const password = randomBytes(32).toString("hex");
const run = (...args) => execFileSync("docker", args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim();
let created = false;
try {
  run("run", "-d", "--rm", "--name", name, "--network", "none", "-e", "POSTGRES_DB=kosmos",
    "-e", "POSTGRES_USER=kosmos", "-e", "POSTGRES_PASSWORD=" + password, "postgres:17");
  created = true;
  await eventually(() => {
    try { return run("exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "kosmos", "-d", "kosmos").includes("accepting connections"); }
    catch { return false; }
  }, 60_000);
  run("cp", dump, name + ":/tmp/kosmos-verification.dump");
  run("exec", name, "pg_restore", "-U", "kosmos", "-d", "kosmos", "--exit-on-error", "--single-transaction",
    "--no-owner", "--no-acl", "/tmp/kosmos-verification.dump");
  const counts = run("exec", name, "psql", "-U", "kosmos", "-d", "kosmos", "-XAt", "-v", "ON_ERROR_STOP=1", "-c",
    `SELECT json_build_object('migrations', (SELECT count(*) FROM "__EFMigrationsHistory"),
      'incidents', (SELECT count(*) FROM "Incidents"), 'auditEvents', (SELECT count(*) FROM "Activities"),
      'integrations', (SELECT count(*) FROM "Integrations"));`);
  if (JSON.parse(counts).migrations < 1) throw new Error("The restored database does not have a Kosmos migration history.");
  console.log("Verified restore of " + basename(dump) + " " + counts);
  if (record) {
    const { KOSMOS_URL, KOSMOS_ADMIN_USERNAME, KOSMOS_ADMIN_PASSWORD } = process.env;
    if (!KOSMOS_URL || !KOSMOS_ADMIN_USERNAME || !KOSMOS_ADMIN_PASSWORD)
      throw new Error("Set KOSMOS_URL, KOSMOS_ADMIN_USERNAME and KOSMOS_ADMIN_PASSWORD to record the completed drill.");
    const client = new Client(KOSMOS_URL);
    await client.login(KOSMOS_ADMIN_USERNAME, KOSMOS_ADMIN_PASSWORD);
    await client.request("/operations/restore-drills", { method: "POST", body: { reference: evidence }, expected: 204 });
  }
} catch (error) {
  if (error.stderr) console.error(String(error.stderr).trim());
  else console.error(error.message);
  process.exitCode = 1;
} finally {
  if (created) run("rm", "-f", "-v", name);
}
