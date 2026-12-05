# First setup and notifications

## Initialize a new deployment

Configure both PostgreSQL passwords and HTTPS as described in the README. Generate a random setup token with at least 32 characters and set it as `KOSMOS_SETUP_TOKEN` in the deployment's protected environment file. Start Compose and open its HTTPS URL. Choose **Set up KOSMOS core** on the sign-in page, enter the setup token, and create the first administrator. The setup route closes once a user account exists. Remove `KOSMOS_SETUP_TOKEN` from the deployment environment and recreate the API after initial setup.

Sign in and follow **Settings → Setup** to create the first site and review the alert-source and notification sections. Connecting a source and configuring external notifications can be completed later. Existing deployments with a configured site can open the wizard from Settings. The existing CLI `bootstrap-admin` remains available for deployments without browser HTTPS setup.

## Add a channel

In **Settings → Notifications**, an administrator adds a destination over HTTPS. New destinations start paused. Choose **Send test**, refresh **Delivery history**, and enable the channel once the test arrives. Select Alerts for new matching Zabbix and Wazuh alert groups or increases in severity. Select Incidents for on-call assignment and escalation, or Health for operational pipeline and SLO notices. The severity threshold applies to source alerts. Each channel can select several event types.

| Provider | Required destination |
|---|---|
| Email | Recipient email in the GUI. Set `KOSMOS_SMTP_HOST`, `KOSMOS_SMTP_FROM`, `KOSMOS_SMTP_PORT` and, if required, `KOSMOS_SMTP_USERNAME` and `KOSMOS_SMTP_PASSWORD` on the API host. The relay must support STARTTLS, commonly on port 587. |
| Microsoft Teams | HTTPS callback URL from a Teams Workflows incoming webhook that accepts Adaptive Cards. The workflow needs to accept requests authenticated by its signed URL. |
| Slack | Incoming webhook URL from the Slack app for the target channel. |
| LINE | LINE Official Account channel access token and the user, group or room ID for a Messaging API push message. |
| Discord | Webhook URL for the destination channel. |
| Telegram | Bot token and chat ID. Add the bot to the destination chat and grant it posting permission. |
| Google Chat | Incoming webhook URL for the destination space. |
| PagerDuty | Events API v2 integration routing key. Kosmos sends trigger events. |
| Signed HTTPS webhook | HTTPS endpoint and a shared signing secret of at least 32 characters. Add the exact DNS hostname to `KOSMOS_NOTIFICATION_WEBHOOK_HOSTS` in the deployment environment. Use an n8n workflow or another adapter for services with a different message format. |

### Delivery and security

Kosmos encrypts the destination configuration with the persistent API key ring and provides only channel labels, settings and delivery status on reads. URLs and credentials stay out of audit details. Keep the key-ring volume and its backups protected independently of the database. Use dedicated private channels and limit network egress from the deployment to approved providers.

Messages contain event type, severity and, when an HTTPS `PUBLIC_ORIGIN` is configured, a link to view authorized details in Kosmos. Raw logs, original alert text and log-in audit data are excluded from notification payloads. Delivery history shows status, attempts and sanitized failures. Temporary HTTP and connection failures retry with backoff. A receiver that accepts an event before a connection failure may show a duplicate. LINE uses a retry key. PagerDuty uses event deduplication. For generic webhooks, verify `X-Kosmos-Signature` as `sha256=` plus the lowercase hexadecimal HMAC-SHA256 of the exact request bytes, and deduplicate on `X-Kosmos-Delivery`. Return success only after accepting the event durably.

Configuration references: [Teams Workflows](https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook), [Slack incoming webhooks](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/), [LINE Messaging API](https://developers.line.biz/en/reference/messaging-api/), and [Telegram bot API](https://core.telegram.org/bots/api#sendmessage).
