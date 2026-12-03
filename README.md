# Kosmos

Kosmos is a single-organization SOC and NOC platform. It accepts normalized Zabbix and Wazuh events from n8n, stores alert and incident data in PostgreSQL, and serves an operations dashboard.

## Branch and release strategy

- `main` is the integration branch. Open a pull request for each completed change.
- Use `feature/<topic>` for a feature, `fix/<topic>` for a bug fix, and `release/<version>` for packaging a validated release.
- Version numbers use SemVer `MAJOR.MINOR.PATCH`. Update `VERSION` and `CHANGELOG.md` for each release. Use an annotated `vMAJOR.MINOR.PATCH` tag at the release commit on `main`.
- Test migrations against a database from the previous release. Add migrations in sequence and preserve earlier migrations.
