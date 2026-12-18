using System.Net;
using System.Security.Claims;
using MaxMind.GeoIP2;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class GeoIp : IDisposable
{
    private readonly DatabaseReader? country;
    private readonly DatabaseReader? asn;
    private readonly bool city;
    private readonly DatabaseReader? secondaryCountry;
    private readonly DatabaseReader? secondaryAsn;

    public GeoIp(IConfiguration config, ILogger<GeoIp> log)
    {
        country = Open(config["GEOIP_DATABASE"], log);
        asn = Open(config["GEOIP_ASN_DATABASE"], log);
        secondaryCountry = Open(config["GEOIP_SECONDARY_DATABASE"], log);
        secondaryAsn = Open(config["GEOIP_SECONDARY_ASN_DATABASE"], log);
        city = country?.Metadata.DatabaseType.Contains("City", StringComparison.Ordinal) == true;
    }

    private static DatabaseReader? Open(string? path, ILogger log)
    {
        if (string.IsNullOrWhiteSpace(path)) return null;
        try { return new DatabaseReader(path, MaxMind.Db.FileAccessMode.Memory); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or MaxMind.Db.InvalidDatabaseException)
        {
            log.LogWarning("GeoIP database unavailable ({ErrorType})", e.GetType().Name);
            return null;
        }
    }

    public bool HasCountryDatabase => country is not null || secondaryCountry is not null;
    public bool CountryUsesDbIp => UsesDbIp(country) || UsesDbIp(secondaryCountry);
    public bool UsesMaxMind => new[] { country, secondaryCountry, asn, secondaryAsn }.Any(database => database?.Metadata.DatabaseType.StartsWith("GeoLite2", StringComparison.OrdinalIgnoreCase) == true);
    public bool AuditUsesDbIp => CountryUsesDbIp || UsesDbIp(asn) || UsesDbIp(secondaryAsn);

    private static bool UsesDbIp(DatabaseReader? database) =>
        database?.Metadata.DatabaseType.StartsWith("DBIP", StringComparison.OrdinalIgnoreCase) == true;

    public sealed record CountryResult(string? Country, string? Source, string? SecondaryCountry, string? SecondarySource);
    private static string? LookupCountry(DatabaseReader? database, IPAddress ip)
    {
        if (database is null) return null;
        try
        {
            return database.Metadata.DatabaseType.Contains("City", StringComparison.OrdinalIgnoreCase)
                ? database.TryCity(ip, out var city) ? city.Country.IsoCode : null
                : database.TryCountry(ip, out var nation) ? nation.Country.IsoCode : null;
        }
        catch (InvalidOperationException) { return null; }
    }

    public CountryResult Countries(IPAddress ip)
    {
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        var primary = LookupCountry(country, ip);
        var secondary = LookupCountry(secondaryCountry, ip);
        return new(primary ?? secondary, primary is not null ? country?.Metadata.DatabaseType : secondary is not null ? secondaryCountry?.Metadata.DatabaseType : null,
            secondary, secondary is not null ? secondaryCountry?.Metadata.DatabaseType : null);
    }

    public string? CountryCode(IPAddress ip) => Countries(ip).Country;

    public void Populate(Activity entry, IPAddress? ip)
    {
        if (ip is null || !UptimeProbe.IsPublic(ip)) return;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        try
        {
            if (city && country!.TryCity(ip, out var place))
            {
                entry.Country = place.Country.IsoCode;
                entry.Region = AuthAudit.Limit(place.MostSpecificSubdivision.Name, 100);
                entry.City = AuthAudit.Limit(place.City.Name, 100);
            }
            else if (!city && country is not null && country.TryCountry(ip, out var nation))
                entry.Country = nation.Country.IsoCode;
            entry.Country ??= LookupCountry(secondaryCountry, ip);
            if (entry.City is null && secondaryCountry is not null && secondaryCountry.Metadata.DatabaseType.Contains("City", StringComparison.OrdinalIgnoreCase) && secondaryCountry.TryCity(ip, out var extra) && (entry.Country is null || entry.Country == extra.Country.IsoCode))
            {
                entry.Region ??= AuthAudit.Limit(extra.MostSpecificSubdivision.Name, 100);
                entry.City = AuthAudit.Limit(extra.City.Name, 100);
            }
            if (asn is not null && asn.TryAsn(ip, out var network))
            {
                entry.Asn = network.AutonomousSystemNumber;
                entry.Network = AuthAudit.Limit(network.AutonomousSystemOrganization, 180);
            }
            else if (secondaryAsn is not null && secondaryAsn.TryAsn(ip, out var alternate))
            {
                entry.Asn = alternate.AutonomousSystemNumber;
                entry.Network = AuthAudit.Limit(alternate.AutonomousSystemOrganization, 180);
            }
        }
        catch (InvalidOperationException) { /* An incompatible database leaves optional fields blank. */ }
    }

    public void Dispose()
    {
        country?.Dispose();
        asn?.Dispose();
        secondaryCountry?.Dispose();
        secondaryAsn?.Dispose();
    }
}

public static class AuthAudit
{
    public static string? Limit(string? value, int max)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var text = new string(value.Where(c => !char.IsControl(c)).Take(max).ToArray()).Trim();
        return text.Length == 0 ? null : text;
    }

    internal static Activity Context(HttpContext c, Activity entry)
    {
        var ip = c.Connection.RemoteIpAddress;
        entry.IpAddress = (ip?.IsIPv4MappedToIPv6 == true ? ip.MapToIPv4() : ip)?.ToString();
        entry.RequestId = Limit(c.TraceIdentifier, 128);
        entry.ActorId = c.User.FindFirstValue(ClaimTypes.NameIdentifier);
        entry.UserAgent = Limit(c.Request.Headers.UserAgent.ToString(), 512);
        entry.Platform = Limit(c.Request.Headers["Sec-CH-UA-Platform"].ToString(), 80);
        entry.AuthenticationMethod = c.User.FindFirstValue("kosmos_auth_method");
        return entry;
    }

    public static async Task Write(HttpContext c, string method, string action, string outcome, string? actor = null,
        string? actorId = null, string? device = null, string? deviceSource = null, string? error = null, string? subject = null,
        string? issuer = null, string? assurance = null, string? methods = null, string? role = null)
    {
        var db = c.RequestServices.GetRequiredService<Store>();
        var entry = Context(c, new Activity { Entity = action is "Login" or "Logout" ? "Authentication" : "AuditAccess", EntityId = actorId ?? "-", Action = action,
            Actor = Limit(actor ?? c.User.Identity?.Name, 100) ?? "anonymous", Detail = error });
        entry.ActorId = actorId ?? entry.ActorId;
        entry.AuthenticationMethod = method;
        entry.Outcome = outcome;
        entry.DeviceName = Limit(device, 128);
        entry.DeviceSource = entry.DeviceName is null ? null : deviceSource;
        entry.ProviderSubject = Limit(subject, 255);
        entry.Issuer = Limit(issuer, 512);
        entry.Assurance = Limit(assurance, 128);
        entry.AuthenticationFactors = Limit(methods, 128);
        entry.Role = role;
        var geo = c.RequestServices.GetRequiredService<GeoIp>();
        geo.Populate(entry, c.Connection.RemoteIpAddress);
        await c.RequestServices.GetRequiredService<OpenVpnAudit>().Enrich(entry, c.Connection.RemoteIpAddress, geo);
        db.Activities.Add(entry);
        await db.SaveChangesAsync(CancellationToken.None);
        var log = c.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger("Kosmos.AuthenticationAudit");
        log.LogInformation("Authentication audit {AuditId} {Action} {Outcome} {Method} {RequestId}",
            entry.Id, entry.Action, entry.Outcome, entry.AuthenticationMethod, entry.RequestId);
    }

    internal static void Map(RouteGroupBuilder admin)
    {
        admin.MapGet("/auth-audit", async (HttpContext c, Store db, GeoIp geo, string? actor, string? outcome, string? country,
            string? ip, DateTimeOffset? after, DateTimeOffset? before, int? page, CancellationToken ct) =>
        {
            var data = await Operations.GetPage(Query(db, actor, outcome, country, ip, after, before), page, ct);
            await Write(c, c.User.FindFirstValue("kosmos_auth_method") ?? "session", "Read authentication audit", "Success");
            return Results.Ok(new { data.Items, data.Total, data.Page, data.PageSize, dbIpAttribution = geo.AuditUsesDbIp, maxMindAttribution = geo.UsesMaxMind });
        });
        admin.MapGet("/auth-audit/export", async (HttpContext c, Store db, DateTimeOffset? after, DateTimeOffset? before, long? cursor, CancellationToken ct) =>
        {
            var rows = await Query(db, null, null, null, null, after, before).Where(x => x.Id > (cursor ?? 0))
                .OrderBy(x => x.Id).Take(1000).ToListAsync(ct);
            await Write(c, c.User.FindFirstValue("kosmos_auth_method") ?? "session", "Export authentication audit", "Success",
                error: $"{rows.Count} records, after id {cursor ?? 0}");
            c.Response.Headers.ContentDisposition = "attachment; filename=kosmos-auth-audit.json";
            return Results.Ok(new { items = rows, nextCursor = rows.LastOrDefault()?.Id });
        });
    }

    private static IOrderedQueryable<Activity> Query(Store db, string? actor, string? outcome, string? country, string? ip,
        DateTimeOffset? after, DateTimeOffset? before)
    {
        var rows = db.Activities.AsNoTracking().Where(x => x.Entity == "Authentication");
        if (actor is { Length: > 0 and <= 100 }) rows = rows.Where(x => x.Actor == actor);
        if (outcome is not null) rows = rows.Where(x => x.Outcome == outcome);
        if (country is not null) rows = rows.Where(x => x.Country == country);
        if (ip is not null) rows = rows.Where(x => x.IpAddress == ip);
        if (after is not null) rows = rows.Where(x => x.At >= after.Value.ToUniversalTime());
        if (before is not null) rows = rows.Where(x => x.At < before.Value.ToUniversalTime());
        return rows.OrderByDescending(x => x.At).ThenByDescending(x => x.Id);
    }
}

public sealed class KosmosPrincipalFactory(UserManager<IdentityUser> users, RoleManager<IdentityRole> roles,
    Microsoft.Extensions.Options.IOptions<IdentityOptions> options)
    : UserClaimsPrincipalFactory<IdentityUser, IdentityRole>(users, roles, options)
{
    protected override async Task<ClaimsIdentity> GenerateClaimsAsync(IdentityUser user)
    {
        var identity = await base.GenerateClaimsAsync(user);
        var providers = await UserManager.GetLoginsAsync(user);
        identity.AddClaim(new("kosmos_auth_method", providers.Any(x => x.LoginProvider == Authentik.Scheme) ? "Authentik" : "Local"));
        return identity;
    }
}
