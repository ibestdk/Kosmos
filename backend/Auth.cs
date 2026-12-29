using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public static class Auth
{
    public static void Map(WebApplication app)
    {
        var api = app.MapGroup("/api/v1/auth");
        api.MapGet("/csrf", (HttpContext c, IAntiforgery a) => Results.Ok(new { token = a.GetAndStoreTokens(c).RequestToken }));
        api.MapGet("/me", (HttpContext c) => Results.Ok(new
        {
            username = c.User.Identity!.Name,
            role = c.User.IsInRole("Admin") ? "Admin" : c.User.IsInRole("Operator") ? "Operator" : "Viewer",
            version = IngressAgentRunner.AgentVersion,
        })).RequireAuthorization();
        api.MapGet("/options", (IConfiguration c) => Results.Ok(new { authentik = Authentik.Enabled(c), local = c["DISABLE_LOCAL_LOGIN"] != "true" }));
        api.MapGet("/authentik", Authentik.Start).RequireRateLimiting("login");
        api.MapPost("/login", async (Login input, HttpContext c, UserManager<IdentityUser> users,
            SignInManager<IdentityUser> signIn, IConfiguration config) =>
        {
            if (config["DISABLE_LOCAL_LOGIN"] == "true") return Results.NotFound();
            var user = !Ingestion.Required(input.Username, 100) || !Ingestion.Required(input.Password, 256) ? null : await users.FindByNameAsync(input.Username);
            var result = user is null || !await users.HasPasswordAsync(user)
                ? SignInResult.Failed : await signIn.CheckPasswordSignInAsync(user, input.Password, true);
            var role = result.Succeeded ? (await users.GetRolesAsync(user!)).FirstOrDefault() : null;
            await AuthAudit.Write(c, "Local", "Login", result.Succeeded ? "Success" : "Failure",
                input.Username, user?.Id, input.DeviceName, "User supplied",
                result.Succeeded ? null : result.IsLockedOut ? "Account locked" : "Invalid credentials", role: role);
            if (!result.Succeeded) return Results.Unauthorized();
            await signIn.SignInAsync(user!, false);
            return Results.NoContent();
        }).RequireRateLimiting("login");
        api.MapPost("/logout", async (HttpContext c, SignInManager<IdentityUser> signIn) =>
        {
            await AuthAudit.Write(c, c.User.FindFirst("kosmos_auth_method")?.Value ?? "session", "Logout", "Success");
            await signIn.SignOutAsync();
            return Results.NoContent();
        }).RequireAuthorization();
    }
    public sealed record Login(string Username, string Password, string? DeviceName);
}

public static class Bootstrap
{
    internal const string Lock = "SELECT pg_advisory_xact_lock(712904011)";
    public static readonly string[] Roles = ["Admin", "Operator", "Viewer"];

    public static async Task Admin(IServiceProvider services, IConfiguration config)
    {
        var name = config["ADMIN_USERNAME"];
        var password = config["ADMIN_PASSWORD_FILE"] is { Length: > 0 } path
            ? (await File.ReadAllTextAsync(path)).TrimEnd('\r', '\n') : config["ADMIN_PASSWORD"];
        if (string.IsNullOrWhiteSpace(name) || name.Length > 100 || string.IsNullOrEmpty(password) || password.Length > 256)
            throw new InvalidOperationException("Set ADMIN_USERNAME and ADMIN_PASSWORD_FILE (or ADMIN_PASSWORD).");
        var db = services.GetRequiredService<Store>();
        var users = services.GetRequiredService<UserManager<IdentityUser>>();
        var roles = services.GetRequiredService<RoleManager<IdentityRole>>();
        await using var transaction = await db.Database.BeginTransactionAsync();
        await db.Database.ExecuteSqlRawAsync(Lock);
        if ((await users.GetUsersInRoleAsync("Admin")).Count != 0)
            throw new InvalidOperationException("An administrator already exists.");
        Check(await CreateAdministrator(users, roles, name, password));
        var user = (await users.FindByNameAsync(name))!;
        db.Activities.Add(new Activity { Entity = "User", EntityId = user.Id, Actor = name, Action = "Bootstrap administrator" });
        await db.SaveChangesAsync();
        await transaction.CommitAsync();
        Console.WriteLine("Administrator created.");
    }

    internal static async Task<IdentityResult> CreateAdministrator(UserManager<IdentityUser> users,
        RoleManager<IdentityRole> roles, string name, string password)
    {
        foreach (var role in Roles)
            if (!await roles.RoleExistsAsync(role))
            {
                var created = await roles.CreateAsync(new IdentityRole(role));
                if (!created.Succeeded) return created;
            }
        var user = new IdentityUser(name);
        var result = await users.CreateAsync(user, password);
        return result.Succeeded ? await users.AddToRoleAsync(user, "Admin") : result;
    }

    private static void Check(IdentityResult result)
    {
        if (!result.Succeeded) throw new InvalidOperationException(string.Join(", ", result.Errors.Select(x => x.Code)));
    }
}

