using System.Net;
using System.Threading.RateLimiting;
using Kosmos;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Npgsql;

var command = args.FirstOrDefault();
if (command == "uptime-probe")
{
    await UptimeProbeRunner.Run();
    return;
}
if (command == "ingress-agent")
{
    await IngressAgentRunner.Run();
    return;
}
var builder = WebApplication.CreateBuilder(command is "migrate" or "bootstrap-admin" ? [] : args);
var config = builder.Configuration;
builder.Logging.AddJsonConsole();
builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = 128 * 1024);
var passwordFile = config["DB_PASSWORD_FILE"];
var connection = new NpgsqlConnectionStringBuilder(config.GetConnectionString("Kosmos") ??
    "Host=localhost;Database=kosmos;Username=kosmos");
connection.GssEncryptionMode = GssEncryptionMode.Disable;
connection.Password = config["DB_PASSWORD"] ?? connection.Password;
if (!string.IsNullOrEmpty(passwordFile)) connection.Password = File.ReadAllText(passwordFile).TrimEnd('\r', '\n');
builder.Services.AddDbContext<Store>(o => o.UseNpgsql(connection.ConnectionString));
builder.Services.AddIdentity<IdentityUser, IdentityRole>(o =>
{
    o.Password.RequiredLength = 14;
    o.Password.RequireNonAlphanumeric = false;
    o.Lockout.MaxFailedAccessAttempts = 5;
    o.SignIn.RequireConfirmedAccount = false;
}).AddEntityFrameworkStores<Store>().AddClaimsPrincipalFactory<KosmosPrincipalFactory>();
builder.Services.Configure<SecurityStampValidatorOptions>(o => o.ValidationInterval = TimeSpan.FromMinutes(1));
var secure = !string.Equals(config["ALLOW_INSECURE_HTTP"], "true", StringComparison.OrdinalIgnoreCase);
var cookiePolicy = secure ? CookieSecurePolicy.Always : CookieSecurePolicy.SameAsRequest;
builder.Services.ConfigureApplicationCookie(o =>
{
    o.Cookie.Name = "kosmos.session";
    o.Cookie.HttpOnly = true;
    o.ExpireTimeSpan = TimeSpan.FromHours(8);
    o.SlidingExpiration = false;
    o.Cookie.SameSite = SameSiteMode.Lax;
    o.Cookie.SecurePolicy = cookiePolicy;
    o.Events.OnRedirectToLogin = c => { c.Response.StatusCode = 401; return Task.CompletedTask; };
    o.Events.OnRedirectToAccessDenied = c => { c.Response.StatusCode = 403; return Task.CompletedTask; };
});
builder.Services.AddAntiforgery(o =>
{
    o.HeaderName = "X-CSRF-Token";
    o.Cookie.Name = "kosmos.csrf";
    o.Cookie.SameSite = SameSiteMode.Lax;
    o.Cookie.SecurePolicy = cookiePolicy;
});
var protection = builder.Services.AddDataProtection().SetApplicationName("Kosmos");
if (config["KEY_DIRECTORY"] is { Length: > 0 } keys)
    protection.PersistKeysToFileSystem(Directory.CreateDirectory(keys));
builder.Services.AddAuthorization(o =>
{
    o.AddPolicy("Operate", p => p.RequireRole("Admin", "Operator"));
    o.AddPolicy("Admin", p => p.RequireRole("Admin"));
});
builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = 429;
    o.AddPolicy("login", c => RateLimitPartition.GetFixedWindowLimiter(
        c.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromMinutes(1) }));
    o.AddFixedWindowLimiter("ingress", opt => { opt.PermitLimit = 1200; opt.Window = TimeSpan.FromMinutes(1); });
    o.AddFixedWindowLimiter("ingress-batch", opt => { opt.PermitLimit = 600; opt.Window = TimeSpan.FromMinutes(1); });
});
builder.Services.AddMemoryCache();
builder.Services.AddSingleton<QueryCache>();
builder.Services.AddSingleton<SignalRThrottle>();
builder.Services.AddSingleton<FirewallRollupService>();
builder.Services.AddHostedService<FirewallRollupWorker>();
builder.Services.AddSignalR();
builder.Services.AddSingleton<GeoIp>();
builder.Services.AddSingleton<OpenVpnAudit>();
builder.Services.AddHttpClient("OpenVpnAudit", client =>
{
    client.Timeout = TimeSpan.FromSeconds(2);
    client.MaxResponseContentBufferSize = 2 * 1024 * 1024;
}).ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false });
if (command is not ("migrate" or "bootstrap-admin")) Authentik.Configure(builder);
builder.Services.AddSingleton<IngressQuota>();
builder.Services.AddHostedService<DeliveryWorker>();
builder.Services.AddHttpClient("OpenRouter", c =>
    { c.Timeout = TimeSpan.FromSeconds(30); c.MaxResponseContentBufferSize = 512 * 1024; })
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false })
    .RemoveAllLoggers();
builder.Services.AddHttpClient("OpenRouterCatalog", c =>
    { c.Timeout = TimeSpan.FromSeconds(10); c.MaxResponseContentBufferSize = 8 * 1024 * 1024; })
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false })
    .RemoveAllLoggers();
builder.Services.AddSingleton<OpenRouterSettings>();
builder.Services.AddHostedService<AiWorker>();
builder.Services.AddHostedService<RetentionWorker>();
if (config.GetValue<bool>("OPNSENSE_SYSLOG_ENABLED"))
    builder.Services.AddHostedService<OpnsenseSyslog>();
builder.Services.AddHttpClient("OperationsForwarding", c => c.Timeout = TimeSpan.FromSeconds(8))
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false })
    .RemoveAllLoggers();
builder.Services.AddHostedService<OperationsMonitor>();
builder.Services.AddSingleton<UptimeProbe>();
builder.Services.AddHostedService<UptimeWorker>();
builder.Services.AddSingleton<Notifications>();
builder.Services.AddHostedService<NotificationWorker>();
builder.Services.AddSingleton<NocWorkerState>();
builder.Services.AddHostedService<NocBackgroundWorker>();
builder.Services.AddHttpClient("NetBird", c =>
    { c.Timeout = TimeSpan.FromSeconds(10); c.MaxResponseContentBufferSize = 2 * 1024 * 1024; })
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false })
    .RemoveAllLoggers();
builder.Services.AddSingleton<NetBirdLiveStore>();
builder.Services.AddHostedService<NetBirdPollerWorker>();
builder.Services.AddHostedService<NetBirdDnsCacheWorker>();
builder.Services.AddSingleton<WazuhVulnPollerStore>();
builder.Services.AddHostedService<WazuhVulnPollerWorker>();
builder.Services.AddSingleton<HostHealthStore>();
builder.Services.AddHostedService<HostHealthSamplerWorker>();
builder.Services.AddHttpClient("InfraConnector", c =>
    { c.Timeout = TimeSpan.FromSeconds(10); c.MaxResponseContentBufferSize = 4 * 1024 * 1024; })
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false })
    .RemoveAllLoggers();
builder.Services.AddSingleton<InfraLivePollerStore>();
builder.Services.AddHostedService<InfraLivePollerWorker>();
builder.Services.AddSingleton<NocSyntheticProbeService>();
builder.Services.AddHostedService<NocSyntheticProbeWorker>();
builder.Services.AddHttpClient("Notifications", c => c.Timeout = TimeSpan.FromSeconds(12))
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false })
    .RemoveAllLoggers();
if (IPAddress.TryParse(config["TRUSTED_PROXY"], out var proxy))
    builder.Services.Configure<ForwardedHeadersOptions>(o =>
    {
        o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
        o.KnownProxies.Add(proxy);
    });

var app = builder.Build();
if (command is "migrate" or "bootstrap-admin")
{
    await using var scope = app.Services.CreateAsyncScope();
    var db = scope.ServiceProvider.GetRequiredService<Store>();
    if (command == "migrate")
    {
        var migrations = db.Database.GetMigrations().ToHashSet();
        if ((await db.Database.GetAppliedMigrationsAsync()).Any(m => !migrations.Contains(m)))
            throw new InvalidOperationException("Database is ahead of this image. Restore its matching backup before downgrading.");
        var rolePassword = config["DB_ROLE_PASSWORD"];
        if (rolePassword is not null) RuntimeDatabase.ValidatePassword(rolePassword);
        // Concurrent index builds on retained firewall logs can outlast the normal API query timeout.
        db.Database.SetCommandTimeout(TimeSpan.FromHours(2));
        await db.Database.MigrateAsync();
        if (rolePassword is not null) await RuntimeDatabase.Provision(db, rolePassword);
        return;
    }
    await Bootstrap.Admin(scope.ServiceProvider, config);
    return;
}

app.UseForwardedHeaders();
app.UseMiddleware<RequestAudit>();
app.UseExceptionHandler(branch => branch.Run(c => Results.Problem(statusCode: 500).ExecuteAsync(c)));
app.Use(async (context, next) =>
{
    context.Response.Headers.XContentTypeOptions = "nosniff";
    if (context.Request.Path.StartsWithSegments("/api")) context.Response.Headers.CacheControl = "no-store";
    await next();
});
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();
app.Use(async (c, next) =>
{
    if (c.Request.Path.StartsWithSegments("/api/v1") && !c.Request.Path.StartsWithSegments("/api/v1/ingest") &&
        !(HttpMethods.IsGet(c.Request.Method) || HttpMethods.IsHead(c.Request.Method)))
    {
        try { await c.RequestServices.GetRequiredService<IAntiforgery>().ValidateRequestAsync(c); }
        catch (AntiforgeryValidationException) { await Results.BadRequest(new { error = "Invalid CSRF token." }).ExecuteAsync(c); return; }
    }
    await next();
});

app.MapGet("/health/live", () => Results.Ok(new { status = "live", version = IngressAgentRunner.AgentVersion }));
app.MapGet("/health/ready", async (Store db, CancellationToken ct) =>
{
    if (!await db.Database.CanConnectAsync(ct)) return Results.StatusCode(503);
    var applied = (await db.Database.GetAppliedMigrationsAsync(ct)).ToHashSet();
    return applied.SetEquals(db.Database.GetMigrations()) ? Results.Ok(new { status = "ready" }) : Results.StatusCode(503);
});
app.MapHub<Updates>("/hubs/updates").RequireAuthorization();
Auth.Map(app);
FirstRunSetup.Map(app);
TrafficTrace.Map(app);
TrafficEvidence.Map(app);
IngressPlatform.Map(app);
NetBirdForensics.Map(app);
HostHealthApi.Map(app);
Iso27001Compliance.Map(app);
Ingestion.Map(app);
Operations.Map(app);
IncidentFollowUps.Map(app);
VulnerabilitySiteAccess.Map(app);
VulnerabilityInventory.Map(app);
WazuhVulnPollerApi.Map(app);
GlobalSearch.Map(app);
InfraLivePollers.Map(app);
ExecutiveReport.Map(app);
WanHeatmap.Map(app);
IncidentWarRoom.Map(app);
StatusPage.Map(app);
NocSyntheticProber.Map(app);
NocIpam.Map(app);
NocDiagnostics.Map(app);
CapacityForecast.Map(app);
ConfigBackupDiff.Map(app);
ShiftHandoverBrief.Map(app);
UptimeAgents.Map(app);
AiApi.Map(app);
await app.RunAsync();

namespace Kosmos
{
    public sealed class Updates : Hub;
}
