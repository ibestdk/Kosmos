# Authentik and login audit

## Configure single sign-on

1. Give Kosmos a stable HTTPS origin. For example, set `PUBLIC_ORIGIN=https://kosmos.example.org`.
2. In Authentik create an application and a confidential OAuth2/OIDC provider with a signing key. Add the strict redirect URI `https://kosmos.example.org/signin-authentik`. Use application-level issuer mode.
3. Add a scope mapping called `kosmos`. At minimum the expression returns `{"groups": [group.name for group in request.user.ak_groups.all()]}`. Enable including scope claims in the ID token. Add this mapping to the provider along with `openid` and `profile`.
4. Bind the application to approved groups. Configure the authentication flow for your MFA policy. Create distinct groups for each authorized role, then set `AUTHENTIK_ADMIN_GROUP`, `AUTHENTIK_OPERATOR_GROUP`, and/or `AUTHENTIK_VIEWER_GROUP` in Kosmos. If a user belongs to multiple mapped groups, the highest mapped privilege applies.
5. Set `AUTHENTIK_AUTHORITY` to the issuer from the discovery document. With an application named `kosmos`, this is typically `https://auth.example.org/application/o/kosmos/`. Set `AUTHENTIK_CLIENT_ID` and `AUTHENTIK_CLIENT_SECRET`, then recreate the API container. Use **Continue with Authentik** on the sign-in page.
6. Verify Viewer and Operator access before assigning Admin. After testing break-glass access and IdP outage recovery, use `DISABLE_LOCAL_LOGIN=true` to require SSO for interactive users. The local session has an eight-hour maximum lifetime. Authentik group changes take effect when a user signs in again. Plan existing-session revocation and provider-side deprovisioning in your access-control procedure.

Kosmos uses OIDC authorization code flow with PKCE. It links an identity using issuer and subject, provisions an account on first sign-in, and maps authorization from explicit signed group claims. Local accounts and provider identities have separate identifiers. The application does not store Authentik access or refresh tokens. Signing out ends the Kosmos session. The Authentik browser session may still be active.

## Login audit evidence

An admin can find evidence in **Settings → Login audit**. Successful and failed login attempts, group denials, and application logouts carry a server timestamp, actor when known, outcome, provider, request ID, connection IP, browser user-agent and reported platform. Successful provider logins can also contain issuer, subject, mapped role, assurance level and authentication factors. Audit reads/exports are recorded in the activity audit. Passwords, cookies, authorization codes, and provider tokens are excluded from event records. Login attempts blocked before credential validation, and upstream-only authentication failures, should be reviewed using your gateway and Authentik logs.

Connection IP is accepted from the trusted gateway, which derives it from the actual peer. If another proxy terminates the public connection, configure its trusted address and control incoming forwarding headers. An IP may represent a VPN, corporate NAT, or proxy. Optional GeoLite2/GeoIP2 City or Country and ASN databases resolve network country, region, city, ASN and network operator where records exist. Geolocation estimates a network's location. Missing/private addresses stay Unknown.

Place licensed MMDB files in `ops/geoip/` and run:

```bash
docker compose -f compose.yaml -f ops/geoip.compose.yaml --profile geoip-import run --rm load-geoip
```

Set `GEOIP_DATABASE=/geoip/GeoLite2-City.mmdb` and optionally `GEOIP_ASN_DATABASE=/geoip/GeoLite2-ASN.mmdb` in `.env`, then recreate the API. Update the databases on your own licensed schedule and recreate the API so it reloads them. A host that cannot mount local files can copy into the named volume with a temporary container and `docker cp`.

DB-IP Country Lite is also supported. Set `GEOIP_DATABASE` to its file path under `/geoip`. When a DB-IP country database is loaded, Connection origins displays linked attribution. Login Audit displays DB-IP attribution for the configured country or ASN database. Keep attribution with audit records if you later export them or change providers.

To use both DB-IP and GeoLite2, keep the existing paths in `GEOIP_DATABASE` and
`GEOIP_ASN_DATABASE` and set `GEOIP_SECONDARY_DATABASE` and
`GEOIP_SECONDARY_ASN_DATABASE` to the GeoLite2 City and ASN files under
`/geoip`. The first country source with a result takes precedence. The second
source provides fallback and its country is shown alongside the first in IP
Investigation and Traffic by country, including when the sources disagree.
City and ASN fields fall back when absent. Existing audit entries retain their
stored values. GeoLite2 requires a MaxMind account and a license key for
downloads. Install your licensed database files in the GeoIP volume and recreate
the API container after updates. Custom Compose files must pass the two new
environment variables to the API service.

Browsers do not expose an authoritative workstation hostname. Local login accepts an optional **Device name** and labels it **User supplied**. For managed devices, configure `AUTHENTIK_DEVICE_CLAIM` only when the named signed claim comes from an authoritative device inventory or posture system. The audit UI identifies its provider provenance. Browser headers and labels can be absent or inaccurate, and Kosmos leaves them Unknown when unavailable. Audit evidence should correlate with Authentik, EDR or MDM records when device identity matters.

The admin JSON export serves up to 1,000 authentication records per call. Page by `cursor` with the returned `nextCursor`; for bounded exports use the same `before` UTC cutoff for every page. Retention defaults to 365 days and is configurable to fit policy. Export to restricted evidence storage and limit access, review and retention under the organization's privacy policy.

- [Authentik OAuth2 and OIDC provider](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/)
- [ASP.NET Core OIDC configuration](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/configure-oidc-web-authentication?view=aspnetcore-10.0)
- [MaxMind GeoIP2 .NET API](https://maxmind.github.io/GeoIP2-dotnet/)

## Download GeoLite databases with MaxMind

The optional compose.maxmind.yaml uses the official MaxMind geoipupdate image.
Save your account ID and license key in separate files and set
MAXMIND_ACCOUNT_FILE and MAXMIND_LICENSE_FILE to their paths in .env.
Run docker compose with the base file and the MaxMind override, using
--profile geoip run --rm maxmind-update. It downloads the Country, City and
ASN MMDB editions into the existing GeoIP volume. Configure the desired
GEOIP_SECONDARY_DATABASE and GEOIP_SECONDARY_ASN_DATABASE paths and recreate
the API after an update so its in-memory readers reload. The CSV edition cannot
be read directly by the current MMDB reader. Keep your key out of URLs, logs
and shell history. Follow your MaxMind license and update obligations.

The default secret files are `.secrets/maxmind-account` and
`.secrets/maxmind-license` next to the primary Compose file. Create them with
restricted permissions and supply your own MaxMind credentials. With the
standard file names, the download command is:

```bash
docker compose -f docker-compose.yml -f compose.opnsense.yaml -f compose.maxmind.yaml --profile geoip run --rm maxmind-update
```

For an installation without the OPNsense override, omit `-f compose.opnsense.yaml`.
Set `GEOIP_SECONDARY_DATABASE=/geoip/GeoLite2-City.mmdb` and
`GEOIP_SECONDARY_ASN_DATABASE=/geoip/GeoLite2-ASN.mmdb` when using the downloaded
City and ASN databases. Preserve the existing primary DB-IP variables.
