# Operator runbook

## Health and updates

Use `docker compose ps -a` to check service states. Use `docker compose logs migrate` for schema upgrades and `docker compose logs -f api gateway` for service troubleshooting. The API exposes `/health/live` and `/health/ready`; readiness checks database connectivity and that the migration history matches the image. The API writes structured RequestAudit records with the route template, result status, duration, trace ID, actor ID and trusted connection IP. Request audit does not include URLs with query strings, headers or bodies. Set `REQUEST_AUDIT_LOG=false` only where equivalent request evidence is collected elsewhere. Apply an appropriate log-driver rotation and off-host collection policy. The Jobs view shows durable ingestion work that reached its retry limit. Check release notes for required configuration changes and downtime.

Run a single production Compose project for this deployment. Keep the project name and volume locations stable between releases. Record the image tag and database backup ID before applying an upgrade. The API can be redeployed independently of the persistent database; migrations run through the dedicated Compose service. In K3s the migration command can run as a Job and the API as a Deployment gated by that Job.

If a release upload is interrupted, dispatch the Publish release workflow with the existing tag. The workflow verifies that tag, retries registry publication, and pulls the versioned images before completing the release.

From v0.22.5, the release Compose file uses the KOSMOS PostgreSQL 17 image.
It keeps the PostgreSQL 17.12 Debian Trixie base and replaces the entrypoint's
privilege drop with Debian's `setpriv`. Keep the same Compose project name,
database credentials, data volume and mount at `/var/lib/postgresql/data`.
For a custom Compose file, copy the new `db.image` value from the release.
Take and verify a backup first. If the existing database image uses a different
distribution or extra PostgreSQL extensions, check compatibility on a copy of the
volume before making the switch.

## Backup

Store the encrypted database backup off the single Docker host. Also protect the `.env` secret source, Compose settings, TLS assets where needed, and data-protection keys if active sessions need to survive a recovery. Avoid piping a binary dump through PowerShell versions that transform binary stdout.

```bash
docker compose exec -T db pg_dump -U kosmos -d kosmos -Fc -f /tmp/kosmos.dump
docker compose cp db:/tmp/kosmos.dump ./kosmos.dump
docker compose exec -T db rm /tmp/kosmos.dump
```

Verify the dump by restoring it to a separate PostgreSQL instance and checking application data and health. Establish backup, rotation, encryption and restore testing schedules with the organization. The [operations desk runbook](operations-desk.md#restore-verification) includes an isolated restore check and instructions for recording successful drills.

### Disposable Compose restore drill

From a source checkout matching a published release, run the following on a
local development Docker engine. Pass the local context name, for example
`desktop-linux` on Windows:

```bash
node scripts/compose-restore-drill.mjs desktop-linux
```

The drill creates two uniquely named Compose projects, uses loopback-only
gateway ports and generates its own credentials and sample records. It creates
a backup, rejects an invalid archive on the fresh target, then restores the good
archive and checks the application readiness, incident evidence links, record
counts and Viewer access. It removes only its own projects, volumes and temporary
archives on exit. The example uses two dedicated subnets, `172.30.219.0/24` and
`172.30.220.0/24`; use a development engine where both are free.

Save the JSON summary in the task evidence. Timings measure backup and copy,
copy and restore, and stack startup to API readiness. The synthetic dataset is
suitable for regression checks. Measure recovery objectives separately with a
representative dataset and deployment configuration.

## Restore

Stop API and web traffic, establish a fresh PostgreSQL database on the compatible server major, and use the matching app image. Copy the dump into the database container and run `pg_restore --exit-on-error --no-owner` against the empty database. Restore into a temporary database first when validating a backup. Before redirecting any existing deployment, confirm the target database name, migration history, application records and authorization checks. Enable traffic after readiness succeeds. Retain the pre-restore data volume until the recovery is accepted.

See the [ASP.NET Core platform support policy](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core), [EF Core migration documentation](https://learn.microsoft.com/en-us/ef/core/managing-schemas/migrations/applying), and [Compose startup order](https://docs.docker.com/compose/how-tos/startup-order/).
