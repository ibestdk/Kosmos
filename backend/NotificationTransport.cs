using System.Net;
using System.Net.Mail;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Kosmos;

internal static partial class NotificationTransport
{
    internal sealed record Destination(string? Target, string? Secret);

    [GeneratedRegex(@"\A[0-9]+:[A-Za-z0-9_-]{20,150}\z", RegexOptions.CultureInvariant)]
    private static partial Regex TelegramKey();
    [GeneratedRegex(@"\A(-?[0-9]{1,24}|@[A-Za-z0-9_]{5,120})\z", RegexOptions.CultureInvariant)]
    private static partial Regex TelegramChat();
    [GeneratedRegex(@"\A[UCR][0-9a-fA-F]{32}\z", RegexOptions.CultureInvariant)]
    private static partial Regex LineRecipient();

    internal static bool SmtpConfigured(IConfiguration config) =>
        !string.IsNullOrWhiteSpace(config["KOSMOS_SMTP_HOST"]) && MailAddress.TryCreate(config["KOSMOS_SMTP_FROM"], out _);

    internal static bool Valid(string provider, Destination value, IConfiguration config)
    {
        var target = value.Target;
        var secret = value.Secret;
        if (target?.Length > 2250 || secret?.Length > 1000 || target?.Any(char.IsControl) == true ||
            secret?.Any(ch => !char.IsAscii(ch) || char.IsWhiteSpace(ch) || char.IsControl(ch)) == true) return false;
        return provider switch
        {
            "Email" => secret is null && SmtpConfigured(config) && MailAddress.TryCreate(target, out var mail) && mail.Address == target,
            "Telegram" => target is not null && secret is not null && TelegramChat().IsMatch(target) && TelegramKey().IsMatch(secret),
            "LINE" => target is not null && secret is { Length: >= 20 } && LineRecipient().IsMatch(target),
            "PagerDuty" => target is null && secret is { Length: >= 20 and <= 80 } && secret.All(char.IsAsciiLetterOrDigit),
            "Webhook" => secret is { Length: >= 32 } && ValidUrl(provider, target, config),
            _ => secret is null && ValidUrl(provider, target, config)
        };
    }

    private static bool ValidUrl(string provider, string? value, IConfiguration config)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme != "https" || uri.Port != 443 ||
            uri.UserInfo.Length != 0 || uri.Fragment.Length != 0 || uri.HostNameType != UriHostNameType.Dns) return false;
        var host = uri.IdnHost;
        var path = uri.AbsolutePath;
        return provider switch
        {
            "Slack" => host is "hooks.slack.com" or "hooks.slack-gov.com" && path.StartsWith("/services/", StringComparison.Ordinal),
            "Teams" => (host.EndsWith(".logic.azure.com", StringComparison.Ordinal) ||
                host.EndsWith(".api.powerplatform.com", StringComparison.Ordinal)) && path.EndsWith("/invoke", StringComparison.Ordinal) &&
                path.Contains("/triggers/", StringComparison.Ordinal),
            "Discord" => host == "discord.com" && path.StartsWith("/api/webhooks/", StringComparison.Ordinal),
            "GoogleChat" => host == "chat.googleapis.com" && path.StartsWith("/v1/spaces/", StringComparison.Ordinal) &&
                path.EndsWith("/messages", StringComparison.Ordinal),
            "Webhook" => (config["KOSMOS_NOTIFICATION_WEBHOOK_HOSTS"] ?? "").Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                .Contains(host, StringComparer.OrdinalIgnoreCase),
            _ => false
        };
    }

    internal sealed record Outcome(bool Sent, bool Retry, string? Error);

    internal static async Task<Outcome> Send(string provider, Destination destination, NotificationDelivery job,
        IHttpClientFactory clients, IConfiguration config, CancellationToken ct)
    {
        if (!Valid(provider, destination, config)) return new(false, false, "Destination configuration is unavailable or disallowed.");
        var link = ItemLink(config, job);
        var text = link is null ? job.Text : $"{job.Text}\n{link}";
        try
        {
            if (provider == "Email") return await SendMail(destination.Target!, text, job, config, ct);
            using var request = BuildRequest(provider, destination, job, text, link);
            using var client = clients.CreateClient("Notifications");
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            if (response.IsSuccessStatusCode || provider == "LINE" && response.StatusCode == HttpStatusCode.Conflict &&
                response.Headers.Contains("x-line-accepted-request-id")) return new(true, false, null);
            var code = (int)response.StatusCode;
            return new(false, code is 408 or 429 || code >= 500, $"Provider HTTP {code}");
        }
        catch (Exception ex) when (!ct.IsCancellationRequested &&
            ex is HttpRequestException or OperationCanceledException or SmtpException or InvalidOperationException or FormatException)
        {
            return new(false, true, "Provider connection failed.");
        }
    }

    private static string? ItemLink(IConfiguration config, NotificationDelivery job)
    {
        if (!Uri.TryCreate(config["PUBLIC_ORIGIN"], UriKind.Absolute, out var origin) ||
            origin.Scheme != Uri.UriSchemeHttps || origin.UserInfo.Length != 0) return null;
        if (job.Kind == "Network") return $"{origin.GetLeftPart(UriPartial.Authority)}/?view=operations";
        if (job.SubjectId is null) return null;
        var view = job.Kind == "Alerts" ? "alert" : "incident";
        return $"{origin.GetLeftPart(UriPartial.Authority)}/?view={view}&id={job.SubjectId}";
    }

    internal static HttpRequestMessage BuildRequest(string provider, Destination destination, NotificationDelivery job, string text, string? link)
    {
        var url = provider switch
        {
            "Telegram" => $"https://api.telegram.org/bot{destination.Secret}/sendMessage",
            "LINE" => "https://api.line.me/v2/bot/message/push",
            "PagerDuty" => "https://events.pagerduty.com/v2/enqueue",
            _ => destination.Target!
        };
        object payload = provider switch
        {
            "Slack" => new { text, mrkdwn = false, unfurl_links = false, unfurl_media = false },
            "Teams" => new
            {
                type = "message", attachments = new[] { new { contentType = "application/vnd.microsoft.card.adaptive", content = new
                {
                    type = "AdaptiveCard", version = "1.2",
                    body = new[] { new { type = "TextBlock", text, wrap = true } }
                } } }
            },
            "Discord" => new { content = text, allowed_mentions = new { parse = Array.Empty<string>() } },
            "Telegram" => new { chat_id = destination.Target, text, link_preview_options = new { is_disabled = true } },
            "LINE" => new { to = destination.Target, messages = new[] { new { type = "text", text } } },
            "PagerDuty" => new
            {
                routing_key = destination.Secret, event_action = "trigger", dedup_key = $"kosmos:{job.ChannelId}:{job.EventKey}",
                payload = new { summary = job.Text, source = "Kosmos", severity = job.Severity >= 4 ? "critical" :
                    job.Severity >= 3 ? "error" : job.Severity >= 2 ? "warning" : "info", timestamp = job.CreatedAt },
                links = link is null ? Array.Empty<object>() : new object[] { new { href = link, text = "Open in KOSMOS core" } }
            },
            "Webhook" => new { id = job.Id, kind = job.Kind, severity = job.Severity, message = job.Text, link, occurredAt = job.CreatedAt },
            _ => new { text }
        };
        var body = JsonSerializer.SerializeToUtf8Bytes(payload, Ingestion.Json);
        var request = new HttpRequestMessage(HttpMethod.Post, url) { Content = new ByteArrayContent(body) };
        request.Content.Headers.ContentType = new("application/json");
        if (provider == "LINE")
        {
            request.Headers.Authorization = new("Bearer", destination.Secret);
            request.Headers.Add("X-Line-Retry-Key", job.Id.ToString());
        }
        if (provider == "Webhook")
        {
            var signature = HMACSHA256.HashData(System.Text.Encoding.UTF8.GetBytes(destination.Secret!), body);
            request.Headers.Add("X-Kosmos-Delivery", job.Id.ToString());
            request.Headers.Add("X-Kosmos-Signature", "sha256=" + Convert.ToHexStringLower(signature));
        }
        return request;
    }

    private static async Task<Outcome> SendMail(string target, string text, NotificationDelivery job, IConfiguration config, CancellationToken ct)
    {
        var port = Math.Clamp(config.GetValue("KOSMOS_SMTP_PORT", 587), 1, 65535);
        using var client = new SmtpClient(config["KOSMOS_SMTP_HOST"]!, port) { EnableSsl = true, UseDefaultCredentials = false };
        if (config["KOSMOS_SMTP_USERNAME"] is { Length: > 0 } username)
            client.Credentials = new NetworkCredential(username, config["KOSMOS_SMTP_PASSWORD"]);
        using var message = new MailMessage(config["KOSMOS_SMTP_FROM"]!, target) { Subject = $"KOSMOS core · {job.Kind}", Body = text };
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(12));
        await client.SendMailAsync(message, deadline.Token);
        return new(true, false, null);
    }
}
