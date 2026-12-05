export const guides = [
  {
    slug: "install", title: "Install with Docker Compose", group: "Start here",
    summary: "Deploy KOSMOS core, configure HTTPS and create the first administrator.",
    sections: [
      ["Requirements", `<p>Use a Docker host with Compose, HTTPS, and credentials authorized to pull the private API and web images from GitHub Container Registry. Download the deployment bundle for your intended version.</p>
      <p>Use separate randomly generated alphanumeric secrets of at least 32 characters for <code>KOSMOS_DB_PASSWORD</code> and <code>KOSMOS_APP_DB_PASSWORD</code>. The first is for PostgreSQL and migrations. The second is for the restricted runtime database role.</p>`],
      ["Start the stack", `<p>Extract the release bundle and copy <code>.env.example</code> to <code>.env</code>. Set the version, the database passwords, and the deployment's public origin. Configure <code>KOSMOS_ADDRESS</code> for the DNS name of your console, expose the appropriate HTTPS ports, and turn off insecure HTTP for a deployed instance.</p>
      <pre><code>docker compose pull
docker compose up -d
docker compose logs migrate</code></pre>
      <p>The migration service runs before the API starts. Check <code>/health/ready</code> on your console's configured origin after startup.</p>`],
      ["Create the first administrator", `<p>On a new HTTPS installation, set a random <code>KOSMOS_SETUP_TOKEN</code> of at least 32 characters. Open your console and choose <strong>Set up KOSMOS core</strong> on the sign-in page. Sign in with the new account, create the first site, then review integrations and notification destinations in the wizard.</p>
      <p>Remove the setup token from the deployment environment and recreate the API after onboarding. For headless deployments, the <code>bootstrap-admin</code> CLI accepts <code>ADMIN_USERNAME</code> and <code>ADMIN_PASSWORD_FILE</code> or <code>ADMIN_PASSWORD</code>.</p>`],
    ],
  },
  {
    slug: "integrations", title: "Connect your sources", group: "Configure",
    summary: "Bring Zabbix and Wazuh events into a registered site.",
    sections: [
      ["Create an integration", `<p>Use <strong>Settings → System</strong> to create a site. In <strong>Integrations</strong>, create a source with its instance and site. Copy the one-time ingestion key to the forwarder's secret store.</p>
      <p>Use n8n or another forwarder to normalize source events. Send the integration key in <code>X-Ingestion-Key</code> and use the configured <code>sourceInstance</code>.</p>`],
      ["Use the matching endpoints", `<ul><li><code>POST /api/v1/ingest/zabbix</code> for problem and recovery events.</li><li><code>POST /api/v1/ingest/wazuh</code> for security alerts.</li><li><code>POST /api/v1/ingest/heartbeat</code> and <code>/api/v1/ingest/metrics</code> for asset telemetry.</li></ul>
      <p>Use a stable problem key for both Zabbix problem and recovery. Assign each delivery a consistent external event ID to make retries idempotent.</p>`],
      ["Verify delivery", `<p>Send an event from a test source. Confirm the integration shows receipt and processing, then open the alert or asset in the console. Monitor heartbeat cadence and rotate ingestion keys in Integrations when a forwarder changes.</p>
      <p>When sources represent one machine using different IDs, link their identities to the same asset so the Operations desk can suggest related alerts.</p>`],
    ],
  },
  {
    slug: "notifications", title: "Route notifications", group: "Configure",
    summary: "Set destinations for alerts, incident updates and system health notices.",
    sections: [
      ["Add a destination", `<p>Open the console over HTTPS and go to <strong>Settings → Notifications</strong>. Name the destination, select a provider, enter the credential or endpoint, and choose the event types. For source alerts, select a minimum severity.</p>
      <div class="table-wrap"><table><thead><tr><th>Provider</th><th>What to prepare</th></tr></thead><tbody>
      <tr><td>Email</td><td>A configured STARTTLS SMTP relay and a recipient address</td></tr>
      <tr><td>Microsoft Teams, Slack, Discord, Google Chat</td><td>A destination webhook URL from the provider</td></tr>
      <tr><td>LINE</td><td>Messaging API access token and recipient ID</td></tr>
      <tr><td>Telegram</td><td>Bot token and chat ID</td></tr>
      <tr><td>PagerDuty</td><td>Events API v2 routing key</td></tr>
      <tr><td>Signed HTTPS webhook</td><td>An approved hostname, destination URL and signing secret</td></tr>
      </tbody></table></div>`],
      ["Test and enable", `<p>Choose <strong>Send test</strong> while the channel is paused. Review its status in <strong>Delivery history</strong>, verify it arrived at the intended destination, and select <strong>Enable</strong>. Temporary failures retry with backoff.</p>`],
      ["Verify signed webhooks", `<p>Allowlist the hostname in <code>KOSMOS_NOTIFICATION_WEBHOOK_HOSTS</code>. Verify <code>X-Kosmos-Signature</code> as HMAC-SHA256 over the exact request bytes, using the configured secret. Deduplicate with <code>X-Kosmos-Delivery</code>.</p>
      <p>Notifications include the event kind, severity and an authenticated console link when configured. Keep destinations limited to people who should see those notifications.</p>`],
    ],
  },
  {
    slug: "operations", title: "Work the Operations desk", group: "Operate",
    summary: "Correlate alerts, assign an incident and follow service health.",
    sections: [
      ["Triage and acknowledge", `<p>Open <strong>Operations desk → Triage</strong>. Review suggested Zabbix and Wazuh pairs for one asset within a 30-minute window. Open the source evidence and confirm a pair to create an incident.</p>
      <p>Set UTC on-call coverage and escalation contacts in <strong>On call</strong>. Acknowledge the incident, track checklist steps and record the recovery evidence.</p>`],
      ["Monitor services", `<p>In <strong>Service health</strong>, link the assets a service depends on and set an availability target. Use heartbeat coverage alongside the availability estimate, short-window burn rates, and incident impact links.</p>
      <p><strong>Pipeline health</strong> shows stale integrations, delivery backlogs, collector lag and overdue restore drills.</p>`],
      ["Configure AI triage", `<p>In <strong>Settings → OpenRouter</strong>, use an inference key, choose primary and fallback models, and set request and spending policies. Paid routing is opt-in in the GUI. Automatic triage is available for real high-priority incidents.</p>
      <p>Review linked source evidence and approve or reject AI recommendations in the incident. KOSMOS core records that review in the audit trail.</p>`],
    ],
  },
  {
    slug: "security", title: "Access, audit and retention", group: "Operate",
    summary: "Configure Authentik SSO and protect administrative evidence.",
    sections: [
      ["Authentik sign-in", `<p>Create an OIDC client in Authentik and configure the exact callback <code>https://your-console.example/signin-authentik</code>. Configure your own console origin, issuer, client credentials and group mappings for Admin, Operator and Viewer. Verify mapped access before disabling local sign-in.</p>`],
      ["Audit evidence", `<p>Administrators can review authentication events and export evidence in Settings. Record retention and access procedures for IP, location and device metadata. Country is inferred from IP when GeoIP is configured. Device identity provenance can be observed in the audit entry.</p>
      <p>For off-host Activity records, use a separately controlled HTTPS audit collector. Protect the key-ring volume independently of database backups because it protects stored OpenRouter and notification credentials.</p>`],
      ["Organizational controls", `<p>Use KOSMOS core records as evidence for appropriate information-security controls. The organization remains responsible for its ISMS scope, access reviews, data retention, testing, and approval of external processing.</p>`],
    ],
  },
  {
    slug: "upgrades", title: "Upgrade and verify backups", group: "Operate",
    summary: "Pull a tagged release and let the migration service prepare the database.",
    sections: [
      ["Before upgrading", `<p>Review the release notes, create and verify a database backup, and keep your Compose project name and volumes. Use <code>compose.yaml</code> from the intended release and set <code>KOSMOS_VERSION</code> in your existing <code>.env</code>.</p>`],
      ["Apply the upgrade", `<pre><code>docker compose pull
docker compose stop api web
docker compose up -d
docker compose logs migrate</code></pre>
      <p>Verify readiness at <code>/health/ready</code>, sign in, and check a known alert and integration. The API startup waits for migration to complete.</p>`],
      ["Test a restore", `<p>Run the supplied verifier on a PostgreSQL custom-format dump to restore it into a disposable PostgreSQL container and confirm core records are readable.</p>
      <pre><code>node scripts/verify-restore.mjs /backups/kosmos.dump</code></pre>
      <p>Record successful evidence under <strong>Operations desk → Pipeline health</strong>. Preserve the pre-upgrade backup for a rollback that requires the previous schema.</p>`],
    ],
  },
];
