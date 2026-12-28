using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed record ConfigSnapshotInput(
    string Device,
    string? Site,
    string Content,
    string? Notes,
    bool? SetAsBaseline);

internal sealed class ConfigSnapshotMeta
{
    public string Device { get; set; } = "";
    public int Version { get; set; } = 1;
    public string Sha256 { get; set; } = "";
    public int LineCount { get; set; }
    public bool IsBaseline { get; set; }
    public string Notes { get; set; } = "";
    public string Content { get; set; } = "";
}

internal static class ConfigBackupDiff
{
    public const string Domain = "config-snapshot";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api/v1/noc/config-backups").RequireAuthorization("Operate");

        api.MapGet("", ListSnapshots);
        api.MapPost("", CreateSnapshot);
        api.MapPost("/{id:guid}/baseline", PromoteBaseline);
        api.MapGet("/diff", DiffSnapshots);
        api.MapDelete("/{id:guid}", DeleteSnapshot);
    }

    private static ConfigSnapshotMeta ParseMeta(string? json, string fallbackDevice)
    {
        if (string.IsNullOrWhiteSpace(json)) return new ConfigSnapshotMeta { Device = fallbackDevice };
        try
        {
            var meta = JsonSerializer.Deserialize<ConfigSnapshotMeta>(json, JsonOptions) ?? new ConfigSnapshotMeta();
            if (string.IsNullOrWhiteSpace(meta.Device)) meta.Device = fallbackDevice;
            return meta;
        }
        catch
        {
            return new ConfigSnapshotMeta { Device = fallbackDevice };
        }
    }

    private static object ToDto(NocRecord rec, ConfigSnapshotMeta meta, string? baselineSha)
    {
        var drifted = !meta.IsBaseline && !string.IsNullOrEmpty(baselineSha) && !string.Equals(meta.Sha256, baselineSha, StringComparison.OrdinalIgnoreCase);
        return new
        {
            id = rec.Id,
            device = meta.Device,
            site = rec.Site,
            version = meta.Version,
            sha256 = meta.Sha256,
            shortHash = meta.Sha256.Length >= 12 ? meta.Sha256[..12] : meta.Sha256,
            lineCount = meta.LineCount,
            isBaseline = meta.IsBaseline,
            driftDetected = drifted,
            status = meta.IsBaseline ? "Baseline" : drifted ? "Drifted" : "Synced",
            notes = meta.Notes,
            createdBy = rec.CreatedBy,
            createdAt = rec.CreatedAt,
        };
    }

    private static async Task<IResult> ListSnapshots(Store db, string? device, string? site, CancellationToken ct)
    {
        var q = db.NocRecords.AsNoTracking().Where(r => r.Domain == Domain);
        if (!string.IsNullOrWhiteSpace(device))
            q = q.Where(r => r.Reference == device.Trim());
        if (!string.IsNullOrWhiteSpace(site))
            q = q.Where(r => r.Site == site.Trim());

        var rows = await q.OrderByDescending(r => r.CreatedAt).Take(200).ToListAsync(ct);
        var parsed = rows.Select(r => (Rec: r, Meta: ParseMeta(r.MetadataJson, r.Reference ?? r.Title))).ToList();

        var baselineByDevice = new Dictionary<string, ConfigSnapshotMeta>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in parsed)
        {
            if (item.Meta.IsBaseline && !baselineByDevice.ContainsKey(item.Meta.Device))
                baselineByDevice[item.Meta.Device] = item.Meta;
        }

        var devices = parsed
            .GroupBy(x => x.Meta.Device, StringComparer.OrdinalIgnoreCase)
            .Select(g =>
            {
                var ordered = g.OrderByDescending(x => x.Meta.Version).ThenByDescending(x => x.Rec.CreatedAt).ToList();
                var latest = ordered[0];
                baselineByDevice.TryGetValue(latest.Meta.Device, out var baseMeta);
                var drifted = baseMeta is not null && !string.Equals(latest.Meta.Sha256, baseMeta.Sha256, StringComparison.OrdinalIgnoreCase);
                return new
                {
                    device = latest.Meta.Device,
                    site = latest.Rec.Site,
                    snapshotCount = ordered.Count,
                    latestId = latest.Rec.Id,
                    latestVersion = latest.Meta.Version,
                    latestHash = latest.Meta.Sha256.Length >= 12 ? latest.Meta.Sha256[..12] : latest.Meta.Sha256,
                    latestAt = latest.Rec.CreatedAt,
                    baselineId = ordered.FirstOrDefault(x => x.Meta.IsBaseline).Rec?.Id,
                    baselineVersion = baseMeta?.Version,
                    driftDetected = drifted,
                    status = baseMeta is null ? "No Baseline" : drifted ? "Drifted" : "Synced",
                };
            })
            .OrderByDescending(d => d.driftDetected)
            .ThenBy(d => d.device, StringComparer.OrdinalIgnoreCase)
            .ToList();

        var snapshots = parsed
            .Select(x =>
            {
                baselineByDevice.TryGetValue(x.Meta.Device, out var bm);
                return ToDto(x.Rec, x.Meta, bm?.Sha256);
            })
            .ToList();

        return Results.Ok(new
        {
            summary = new
            {
                totalDevices = devices.Count,
                totalSnapshots = snapshots.Count,
                driftedDevices = devices.Count(d => d.driftDetected),
                syncedDevices = devices.Count(d => !d.driftDetected && d.baselineVersion != null),
            },
            devices,
            snapshots,
        });
    }

    private static async Task<IResult> CreateSnapshot(ConfigSnapshotInput input, HttpContext ctx, Store db, CancellationToken ct)
    {
        var device = (input.Device ?? "").Trim();
        if (string.IsNullOrWhiteSpace(device) || device.Length > 120)
            return Results.BadRequest(new { error = "Device name is required (max 120 characters)." });

        var content = (input.Content ?? "").Replace("\r\n", "\n");
        if (string.IsNullOrWhiteSpace(content) || content.Length > 120_000)
            return Results.BadRequest(new { error = "Configuration content is required (max 120,000 characters)." });

        var site = string.IsNullOrWhiteSpace(input.Site) ? "Default" : input.Site.Trim();
        if (site.Length > 80) site = site[..80];
        var notes = (input.Notes ?? "").Trim();
        if (notes.Length > 300) notes = notes[..300];

        var existing = await db.NocRecords
            .Where(r => r.Domain == Domain && r.Reference == device)
            .OrderByDescending(r => r.CreatedAt)
            .Take(50)
            .ToListAsync(ct);

        var existingMetas = existing.Select(r => (Rec: r, Meta: ParseMeta(r.MetadataJson, device))).ToList();
        var nextVersion = existingMetas.Count == 0 ? 1 : existingMetas.Max(x => x.Meta.Version) + 1;
        var currentBaseline = existingMetas.FirstOrDefault(x => x.Meta.IsBaseline);
        var setAsBaseline = input.SetAsBaseline == true || currentBaseline.Rec is null;

        if (setAsBaseline)
        {
            foreach (var item in existingMetas.Where(x => x.Meta.IsBaseline))
            {
                item.Meta.IsBaseline = false;
                item.Rec.Status = "Archived";
                item.Rec.MetadataJson = JsonSerializer.Serialize(item.Meta, JsonOptions);
            }
        }

        var sha256 = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(content))).ToLowerInvariant();
        var lineCount = content.Split('\n').Length;
        var baselineSha = setAsBaseline ? sha256 : currentBaseline.Meta?.Sha256;
        var drifted = !setAsBaseline && !string.IsNullOrEmpty(baselineSha) && !string.Equals(sha256, baselineSha, StringComparison.OrdinalIgnoreCase);

        var now = DateTimeOffset.UtcNow;
        var meta = new ConfigSnapshotMeta
        {
            Device = device,
            Version = nextVersion,
            Sha256 = sha256,
            LineCount = lineCount,
            IsBaseline = setAsBaseline,
            Notes = notes,
            Content = content,
        };

        var rec = new NocRecord
        {
            Id = Guid.CreateVersion7(),
            Domain = Domain,
            Site = site,
            Title = $"{device} v{nextVersion}",
            Reference = device,
            Status = setAsBaseline ? "Baseline" : drifted ? "Drifted" : "Synced",
            Summary = string.IsNullOrWhiteSpace(notes) ? $"{lineCount} lines · sha256:{sha256[..12]}" : notes,
            MetadataJson = JsonSerializer.Serialize(meta, JsonOptions),
            CreatedBy = ctx.User.Identity?.Name ?? "operator",
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.NocRecords.Add(rec);
        await db.SaveChangesAsync(ct);

        return Results.Created($"/api/v1/noc/config-backups/{rec.Id}", ToDto(rec, meta, baselineSha));
    }

    private static async Task<IResult> PromoteBaseline(Guid id, Store db, CancellationToken ct)
    {
        var target = await db.NocRecords.SingleOrDefaultAsync(r => r.Id == id && r.Domain == Domain, ct);
        if (target is null) return Results.NotFound();

        var targetMeta = ParseMeta(target.MetadataJson, target.Reference ?? target.Title);
        var siblings = await db.NocRecords
            .Where(r => r.Domain == Domain && r.Reference == target.Reference)
            .ToListAsync(ct);

        var now = DateTimeOffset.UtcNow;
        foreach (var row in siblings)
        {
            var m = ParseMeta(row.MetadataJson, targetMeta.Device);
            var isTarget = row.Id == target.Id;
            m.IsBaseline = isTarget;
            row.Status = isTarget ? "Baseline" : string.Equals(m.Sha256, targetMeta.Sha256, StringComparison.OrdinalIgnoreCase) ? "Synced" : "Drifted";
            row.MetadataJson = JsonSerializer.Serialize(m, JsonOptions);
            row.UpdatedAt = now;
        }
        await db.SaveChangesAsync(ct);
        targetMeta.IsBaseline = true;
        return Results.Ok(ToDto(target, targetMeta, targetMeta.Sha256));
    }

    private static async Task<IResult> DiffSnapshots(Store db, Guid fromId, Guid toId, CancellationToken ct)
    {
        var rows = await db.NocRecords.AsNoTracking()
            .Where(r => r.Domain == Domain && (r.Id == fromId || r.Id == toId))
            .ToListAsync(ct);

        var leftRec = rows.SingleOrDefault(r => r.Id == fromId);
        var rightRec = rows.SingleOrDefault(r => r.Id == toId);
        if (leftRec is null || rightRec is null)
            return Results.NotFound(new { error = "One or both configuration snapshots were not found." });

        var leftMeta = ParseMeta(leftRec.MetadataJson, leftRec.Reference ?? leftRec.Title);
        var rightMeta = ParseMeta(rightRec.MetadataJson, rightRec.Reference ?? rightRec.Title);

        var leftLines = leftMeta.Content.Split('\n');
        var rightLines = rightMeta.Content.Split('\n');
        var identical = string.Equals(leftMeta.Sha256, rightMeta.Sha256, StringComparison.OrdinalIgnoreCase);

        return Results.Ok(new
        {
            identical,
            from = new
            {
                id = leftRec.Id,
                device = leftMeta.Device,
                version = leftMeta.Version,
                sha256 = leftMeta.Sha256,
                isBaseline = leftMeta.IsBaseline,
                createdAt = leftRec.CreatedAt,
                lineCount = leftLines.Length,
                content = leftMeta.Content,
            },
            to = new
            {
                id = rightRec.Id,
                device = rightMeta.Device,
                version = rightMeta.Version,
                sha256 = rightMeta.Sha256,
                isBaseline = rightMeta.IsBaseline,
                createdAt = rightRec.CreatedAt,
                lineCount = rightLines.Length,
                content = rightMeta.Content,
            },
        });
    }

    private static async Task<IResult> DeleteSnapshot(Guid id, Store db, CancellationToken ct)
    {
        var deleted = await db.NocRecords
            .Where(r => r.Id == id && r.Domain == Domain)
            .ExecuteDeleteAsync(ct);
        return deleted == 0 ? Results.NotFound() : Results.NoContent();
    }
}
