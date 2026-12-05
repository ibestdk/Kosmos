using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

internal static class FirstRunSetup
{
    public sealed record SetupInput(string Token, string Username, string Password);

    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api/v1/setup");
        api.MapGet("/status", async (HttpContext c, IConfiguration config, Store db, CancellationToken ct) =>
            Results.Ok(new { available = CanBootstrap(c, config) && !await db.Users.AnyAsync(ct) }));
        api.MapPost("/administrator", Create).RequireRateLimiting("login");
        api.MapGet("/wizard", Wizard).RequireAuthorization("Admin");
        api.MapPost("/complete", Complete).RequireAuthorization("Admin");
    }

    private static bool CanBootstrap(HttpContext c, IConfiguration config) => c.Request.IsHttps &&
        config["DISABLE_LOCAL_LOGIN"] != "true" && config["KOSMOS_SETUP_TOKEN"] is { Length: >= 32 and <= 200 };

    private static async Task<IResult> Create(SetupInput input, HttpContext c, IConfiguration config, Store db,
        UserManager<IdentityUser> users, RoleManager<IdentityRole> roles, CancellationToken ct)
    {
        if (!CanBootstrap(c, config)) return Results.NotFound();
        if (input.Token is not { Length: >= 32 and <= 200 } ||
            !CryptographicOperations.FixedTimeEquals(SHA256.HashData(Encoding.UTF8.GetBytes(input.Token)),
                SHA256.HashData(Encoding.UTF8.GetBytes(config["KOSMOS_SETUP_TOKEN"]!)))) return Results.Unauthorized();
        var name = input.Username?.Trim();
        if (!Ingestion.Required(name, 100) || input.Password is not { Length: >= 14 and <= 256 }) return Results.BadRequest();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(Bootstrap.Lock, ct);
        if (await db.Users.AnyAsync(ct)) return Results.Conflict(new { error = "First-time administrator setup is already closed." });
        var result = await Bootstrap.CreateAdministrator(users, roles, name!, input.Password);
        if (!result.Succeeded) return Results.BadRequest(new { error = "Choose a valid username and a password that meets the password policy." });
        var user = await users.FindByNameAsync(name!);
        db.Settings.Add(new Setting { Key = "SetupStarted", Value = "true" });
        Operations.Record(db, c, "User", user!.Id, "First administrator created", null);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static async Task<IResult> Wizard(Store db, CancellationToken ct)
    {
        var site = await db.Sites.AnyAsync(x => !x.Name.StartsWith("demo-"), ct);
        var complete = await db.Settings.AnyAsync(x => x.Key == "SetupCompleted", ct);
        var started = await db.Settings.AnyAsync(x => x.Key == "SetupStarted", ct);
        return Results.Ok(new
        {
            completed = complete, needsSetup = !complete && (!site || started), site,
            integrations = await db.Integrations.AnyAsync(x => !x.Demo && x.KeyHash != null, ct),
            notifications = await db.NotificationChannels.AnyAsync(x => x.Enabled, ct)
        });
    }

    private static async Task<IResult> Complete(Store db, HttpContext c, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlRawAsync(Bootstrap.Lock, ct);
        if (!await db.Sites.AnyAsync(x => !x.Name.StartsWith("demo-"), ct))
            return Results.Conflict(new { error = "Create a site before finishing the setup wizard." });
        if (!await db.Settings.AnyAsync(x => x.Key == "SetupCompleted", ct))
        {
            db.Settings.Add(new Setting { Key = "SetupCompleted", Value = "true" });
            Operations.Record(db, c, "Setup", "wizard", "Setup completed", null);
            await db.SaveChangesAsync(ct);
        }
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }
}
