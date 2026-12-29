using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Kosmos;

internal static class ChartWidgets
{
    private sealed record Point(DateTimeOffset? Bucket, string Label, double Value);
    private sealed record Chart(string Sql, string? Role = null);

    private static readonly Dictionary<string, Chart> Charts = new(StringComparer.Ordinal)
    {
        ["fw-volume"] = Network(Time("\"FirewallEvents\"", "\"ReceivedAt\"", "\"Action\"", NetworkKind("Firewall"))),
        ["fw-actions"] = Network(Rank("\"FirewallEvents\"", "\"Action\"", NetworkRange("Firewall"))),
        ["fw-protocols"] = Network(Rank("\"FirewallEvents\"", "upper(\"Protocol\")", NetworkRange("Firewall"))),
        ["fw-interfaces"] = Network(Rank("\"FirewallEvents\"", "\"Interface\"", NetworkRange("Firewall"))),
        ["fw-directions"] = Network(Rank("\"FirewallEvents\"", "CASE WHEN \"Direction\" = 'in' THEN 'Inbound' ELSE 'Outbound' END",
            NetworkRange("Firewall") + """ AND "Direction" IN ('in','out')""")),
        ["fw-block-heatmap"] = Network(Time("\"FirewallEvents\"", "\"ReceivedAt\"", "'Blocks'",
            NetworkKind("Firewall") + """ AND "Action" = 'Blocked'""")),
        ["ids-volume"] = Network(Time("\"FirewallEvents\"", "\"ReceivedAt\"", "'Alerts'", NetworkKind("Suricata"))),
        ["ids-protocols"] = Network(Rank("\"FirewallEvents\"", "upper(\"Protocol\")", NetworkRange("Suricata"))),
        ["proxy-volume"] = Network(Time("\"FirewallEvents\"", "\"ReceivedAt\"", "'Requests'", NetworkKind("HAProxy"))),
        ["proxy-status"] = Network(Rank("\"FirewallEvents\"", """("HttpStatus" / 100)::text || 'xx'""",
            NetworkRange("HAProxy") + """ AND "HttpStatus" BETWEEN 100 AND 599""")),
        ["proxy-p95-trend"] = Network(Time("\"FirewallEvents\"", "\"ReceivedAt\"", "'p95'",
            NetworkKind("HAProxy") + """ AND "DurationMs" IS NOT NULL""", """percentile_disc(0.95) WITHIN GROUP (ORDER BY "DurationMs")""")),
        ["proxy-frontends"] = Network(Rank("\"FirewallEvents\"", "\"Frontend\"", NetworkRange("HAProxy"))),
        ["wazuh-severity-chart"] = new(Rank("\"Alerts\"", "\"Severity\"::text",
            "\"Source\" = 'wazuh' AND \"LastSeen\" >= @start")),
        ["wazuh-mitre"] = new(Rank("\"Alerts\" CROSS JOIN LATERAL unnest(\"Mitre\") AS technique(code)", "technique.code",
            "\"Source\" = 'wazuh' AND \"LastSeen\" >= @start")),
        ["wazuh-trend-chart"] = new(Time(
            "\"Deliveries\" JOIN \"Integrations\" ON \"Integrations\".\"Id\" = \"Deliveries\".\"IntegrationId\"",
            "\"Deliveries\".\"OccurredAt\"", "'Alerts'",
            "\"Integrations\".\"Source\" = 'wazuh' AND \"Deliveries\".\"AlertId\" IS NOT NULL")),
        ["zabbix-trend-chart"] = new(Time(
            "\"Deliveries\" JOIN \"Integrations\" ON \"Integrations\".\"Id\" = \"Deliveries\".\"IntegrationId\"",
            "\"Deliveries\".\"OccurredAt\"", "'Problems'",
            "\"Integrations\".\"Source\" = 'zabbix' AND \"Deliveries\".\"EventType\" = 'problem' AND \"Deliveries\".\"AlertId\" IS NOT NULL")),
        ["zabbix-severity-chart"] = new(Rank("\"Alerts\"", "\"Severity\"::text",
            "\"Source\" = 'zabbix' AND \"SourceStatus\" = 'Active'")),
        ["assets-resource-chart"] = new(Time(
            "\"Metrics\" CROSS JOIN LATERAL (VALUES ('CPU',\"Cpu\"),('RAM',\"Ram\")) AS sample(label,value)",
            "\"OccurredAt\"", "sample.label", "sample.value IS NOT NULL", "avg(sample.value)")),
        ["incident-lifecycle"] = new(Time(
            "\"Incidents\" CROSS JOIN LATERAL (VALUES ('Opened',\"OpenedAt\"),('Resolved / closed',\"ClosedAt\")) AS milestone(label,at)",
            "milestone.at", "milestone.label", "TRUE")),
        ["sign-in-failures-chart"] = new(Time("\"Activities\"", "\"At\"", "coalesce(\"Outcome\",'Unknown')",
            "\"Entity\" = 'Authentication' AND \"Action\" = 'Login' AND \"Outcome\" IN ('Failure','Denied')"), "Admin"),
    };

    public static IEnumerable<string> Ids => Charts.Keys;

    public static async Task<IResult> Get(string widget, int? hours, Store db, QueryCache cache, HttpContext http, CancellationToken ct)
    {
        if (!Charts.TryGetValue(widget, out var chart)) return Results.NotFound();
        if (chart.Role == "Admin" && !http.User.IsInRole("Admin") ||
            chart.Role == "Operate" && !http.User.IsInRole("Admin") && !http.User.IsInRole("Operator"))
            return Results.Forbid();
        var range = Math.Clamp(hours ?? 24, 1, 168);
        var step = widget == "fw-block-heatmap" ? 60 : range switch { <= 3 => 5, <= 24 => 60, <= 72 => 120, _ => 360 };

        var (payload, _) = await cache.GetOrCreateAsync(
            $"overview:chart:{widget}:{range}",
            async token =>
            {
                var end = DateTimeOffset.UtcNow;
                var start = end.AddHours(-range);
                // All SQL fragments come from the fixed chart definitions above. Request values are bound parameters.
                var rows = await db.Database.SqlQueryRaw<Point>(chart.Sql,
                    new NpgsqlParameter("start", start), new NpgsqlParameter("end", end), new NpgsqlParameter("step", step)).ToListAsync(token);
                var total = rows.Sum(r => r.Value);
                return ((object)new { rows, start, end, step }, total);
            },
            shouldCache: r => r.total >= 50,
            ct: ct);

        return Results.Ok(payload);
    }

    private static Chart Network(string sql) => new(sql, "Operate");
    private static string NetworkKind(string kind) => $"\"Kind\" = '{kind}'";
    private static string NetworkRange(string kind) => NetworkKind(kind) + """ AND "ReceivedAt" >= @start AND "ReceivedAt" <= @end""";

    private static string Time(string table, string time, string label, string filter, string aggregate = "count(*)") => $"""
        SELECT date_bin(@step * INTERVAL '1 minute', {time}, TIMESTAMPTZ 'epoch') AS "Bucket",
            {label} AS "Label", ({aggregate})::float8 AS "Value"
        FROM {table} WHERE {time} >= @start AND {time} <= @end AND ({filter})
        GROUP BY 1, 2 ORDER BY 1, 2
        """;

    private static string Rank(string table, string label, string filter) => $"""
        SELECT NULL::timestamptz AS "Bucket", {label} AS "Label", count(*)::float8 AS "Value"
        FROM {table} WHERE ({filter}) AND NULLIF({label}, '') IS NOT NULL
        GROUP BY 2 ORDER BY "Value" DESC, "Label" LIMIT 12
        """;
}
