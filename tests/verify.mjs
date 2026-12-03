import { mkdir } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { eventually } from "../scripts/client.mjs";

const suffix = randomUUID().slice(0, 7);
const project = "kosmos-test-" + suffix;
const mock = process.argv.includes("--mock-ai");
const origin = "http://localhost:" + (process.env.KOSMOS_TEST_PORT || "18080");
const proxyPort = new URL(origin).port;
const testImagePrefix = "kosmos-local/" + project;
const password = "Aa1_" + randomBytes(20).toString("hex");
const env = { ...process.env, ALLOW_INSECURE_HTTP: "true", KOSMOS_PORT: proxyPort, KOSMOS_TLS_PORT: "18443",
  KOSMOS_PROXY_IP: process.env.TEST_PROXY_IP || "172.29.89.2", KOSMOS_SUBNET: process.env.TEST_SUBNET || "172.29.89.0/24",
  KOSMOS_DB_PASSWORD: randomBytes(32).toString("hex"), KOSMOS_APP_DB_PASSWORD: randomBytes(32).toString("hex"), COMPOSE_FILE: mock ?
    ["compose.yaml", "compose.build.yaml", "tests/compose.mock.yaml"].join(process.platform === "win32" ? ";" : ":") :
    ["compose.yaml", "compose.build.yaml"].join(process.platform === "win32" ? ";" : ":"),
  KOSMOS_VERSION: "0.1.1", KOSMOS_IMAGE_REPOSITORY: testImagePrefix, ADMIN_USERNAME: "test-admin", ADMIN_PASSWORD: password,
  KOSMOS_ADMIN_USERNAME: "test-admin", KOSMOS_ADMIN_PASSWORD: password, KOSMOS_URL: origin, KOSMOS_COMPOSE_PROJECT: project,
  KOSMOS_EXPECT_UPGRADE: "1", KOSMOS_MOCK_AI: mock ? "1" : "0",
  OPENROUTER_API_KEY: "", OPENROUTER_MODEL: "", AUTHENTIK_AUTHORITY: "", DISABLE_LOCAL_LOGIN: "false",
};
const run = (exe, args, input) => execFileSync(exe, args, { env, input, stdio: [input === undefined ? "ignore" : "pipe", "inherit", "inherit"] });
const compose = (...args) => run("docker", ["compose", "-p", project, ...args]);
try {
  await mkdir("artifacts", { recursive: true });
  run("dotnet", ["ef", "migrations", "script", "0", "AuthenticationAudit", "--project", "backend", "--output", "artifacts/" + project + ".sql"]);
  compose("up", "-d", "--wait", "db");
  compose("cp", "artifacts/" + project + ".sql", "db:/tmp/kosmos-baseline.sql");
  compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-f", "/tmp/kosmos-baseline.sql");
  run("docker", ["compose", "-p", project, "exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1"],
    'INSERT INTO "Sites" ("Name","Environment") VALUES (\'upgrade-baseline\',\'Verification\');\n');
  compose("up", "-d", "--build");
  await eventually(async () => {
    try { return (await fetch(origin + "/health/ready")).ok; } catch { return false; }
  }, 45_000);
  compose("run", "--rm", "--no-deps", "-e", "ADMIN_USERNAME", "-e", "ADMIN_PASSWORD", "api", "bootstrap-admin");
  run(process.execPath, ["tests/smoke.mjs"]);
  const grants = `DO $verify$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kosmos_app' AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb)
      OR has_table_privilege('kosmos_app', 'public."Activities"', 'UPDATE,DELETE,TRUNCATE')
      OR has_table_privilege('kosmos_app', 'public."__EFMigrationsHistory"', 'UPDATE') THEN
      RAISE EXCEPTION 'Application role has unsafe audit or migration privileges';
    END IF;
  END
  $verify$;`;
  compose("exec", "-T", "db", "psql", "-U", "kosmos", "-d", "kosmos", "-v", "ON_ERROR_STOP=1", "-c", grants);
  console.log("PASS least-privilege PostgreSQL role");
  if (process.argv.includes("--browser"))
    run(process.execPath, ["web/node_modules/@playwright/test/cli.js", "test", "web/tests/ui.spec.ts", "--output", "artifacts/playwright"]);
} catch (error) {
  compose("logs", "--tail", "60", "migrate", "api", "gateway");
  throw error;
} finally {
  if (process.argv.includes("--keep")) console.log("Retained the verification stack:", project, origin);
  else compose("down", "--volumes", "--remove-orphans");
}
