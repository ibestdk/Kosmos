using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.OpenIdConnect;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Protocols.OpenIdConnect;

namespace Kosmos;

public static class Authentik
{
    public const string Scheme = "Authentik";
    private const string Callback = "/signin-authentik";
    public static bool Enabled(IConfiguration c) => !string.IsNullOrWhiteSpace(c["AUTHENTIK_AUTHORITY"]);

    public static void Configure(WebApplicationBuilder builder)
    {
        var c = builder.Configuration;
        if (!Enabled(c)) return;
        var authority = Https(c["AUTHENTIK_AUTHORITY"], "AUTHENTIK_AUTHORITY");
        var origin = Https(c["PUBLIC_ORIGIN"], "PUBLIC_ORIGIN");
        if (origin.AbsolutePath != "/") throw new InvalidOperationException("PUBLIC_ORIGIN must be an HTTPS origin.");
        var client = c["AUTHENTIK_CLIENT_ID"];
        var secret = c["AUTHENTIK_CLIENT_SECRET_FILE"] is { Length: > 0 } path
            ? File.ReadAllText(path).TrimEnd('\r', '\n') : c["AUTHENTIK_CLIENT_SECRET"];
        var mapping = new[] { ("Admin", c["AUTHENTIK_ADMIN_GROUP"]), ("Operator", c["AUTHENTIK_OPERATOR_GROUP"]),
            ("Viewer", c["AUTHENTIK_VIEWER_GROUP"]) }.Where(x => !string.IsNullOrWhiteSpace(x.Item2)).ToArray();
        if (string.IsNullOrWhiteSpace(client) || string.IsNullOrWhiteSpace(secret) || mapping.Length == 0 ||
            mapping.Select(x => x.Item2).Distinct(StringComparer.Ordinal).Count() != mapping.Length)
            throw new InvalidOperationException("Authentik requires a confidential client and distinct mapped groups.");

        builder.Services.AddAuthentication().AddOpenIdConnect(Scheme, o =>
        {
            o.Authority = authority.AbsoluteUri;
            o.ClientId = client;
            o.ClientSecret = secret;
            o.CallbackPath = Callback;
            o.SignInScheme = IdentityConstants.ApplicationScheme;
            o.ResponseType = OpenIdConnectResponseType.Code;
            o.ResponseMode = OpenIdConnectResponseMode.Query;
            o.UsePkce = true;
            o.MapInboundClaims = false;
            // Keep validated claims used for account binding and assurance evidence.
            o.ClaimActions.Remove("iss");
            o.ClaimActions.Remove("acr");
            o.SaveTokens = false;
            o.GetClaimsFromUserInfoEndpoint = false;
            o.RequireHttpsMetadata = true;
            o.Scope.Clear();
            foreach (var scope in new[] { "openid", "profile", "kosmos" }) o.Scope.Add(scope);
            o.Events.OnRedirectToIdentityProvider = x =>
            {
                x.ProtocolMessage.RedirectUri = origin.GetLeftPart(UriPartial.Authority) + Callback;
                return Task.CompletedTask;
            };
            o.TokenValidationParameters.ValidateIssuerSigningKey = true;
            o.Events.OnTokenValidated = x =>
            {
                if (x.SecurityToken is not System.IdentityModel.Tokens.Jwt.JwtSecurityToken { RawSignature.Length: > 0 })
                    x.Fail("A signed identity token is required.");
                return Task.CompletedTask;
            };
            o.Events.OnTicketReceived = async x =>
            {
                var principal = x.Principal;
                var issuer = principal?.FindFirstValue("iss");
                var subject = principal?.FindFirstValue("sub");
                var name = principal?.FindFirstValue("preferred_username");
                var groupSet = ClaimValues(principal, "groups").ToHashSet(StringComparer.Ordinal);
                var role = mapping.FirstOrDefault(x => groupSet.Contains(x.Item2!)).Item1;
                if (issuer is null || subject is null || subject.Length > 255 || role is null)
                {
                    await AuthAudit.Write(x.HttpContext, Scheme, "Login", "Denied", actor: name,
                        error: "No allowed group or required identity claim", subject: subject, issuer: issuer);
                    x.HandleResponse();
                    x.Response.Redirect("/?auth=denied");
                    return;
                }

                var sp = x.HttpContext.RequestServices;
                var db = sp.GetRequiredService<Store>();
                var users = sp.GetRequiredService<UserManager<IdentityUser>>();
                var roles = sp.GetRequiredService<RoleManager<IdentityRole>>();
                var loginKey = Ingestion.Hash(issuer + "\n" + subject);
                await using var tx = await db.Database.BeginTransactionAsync(x.HttpContext.RequestAborted);
                await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(712904011)", x.HttpContext.RequestAborted);
                var user = await users.FindByLoginAsync(Scheme, loginKey);
                if (user is null)
                {
                    var label = new string((name ?? "user").Where(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_').Take(60).ToArray());
                    user = new IdentityUser($"oidc-{label}-{loginKey[..16].ToLowerInvariant()}");
                    Check(await users.CreateAsync(user));
                    Check(await users.AddLoginAsync(user, new UserLoginInfo(Scheme, loginKey, Scheme)));
                    Operations.Record(db, x.HttpContext, "User", user.Id, "Provisioned by Authentik", role);
                }
                foreach (var r in Bootstrap.Roles)
                    if (!await roles.RoleExistsAsync(r)) Check(await roles.CreateAsync(new IdentityRole(r)));
                var prior = await users.GetRolesAsync(user);
                if (prior.Count != 1 || prior[0] != role)
                {
                    Check(await users.RemoveFromRolesAsync(user, prior));
                    Check(await users.AddToRoleAsync(user, role));
                    Check(await users.UpdateSecurityStampAsync(user));
                    Operations.Record(db, x.HttpContext, "User", user.Id, "Authentik role synchronized", $"{string.Join(", ", prior)} → {role}");
                }
                x.Principal = await sp.GetRequiredService<IUserClaimsPrincipalFactory<IdentityUser>>().CreateAsync(user);
                await AuthAudit.Write(x.HttpContext, Scheme, "Login", "Success", user.UserName, user.Id,
                    c["AUTHENTIK_DEVICE_CLAIM"] is { Length: > 0 } claim ? principal?.FindFirstValue(claim) : null,
                    "Identity provider claim", subject: subject, issuer: issuer,
                    assurance: principal?.FindFirstValue("acr"), methods: string.Join(",", ClaimValues(principal, "amr")), role: role);
                await tx.CommitAsync(x.HttpContext.RequestAborted);
            };
            o.Events.OnRemoteFailure = async x =>
            {
                x.HandleResponse();
                await AuthAudit.Write(x.HttpContext, Scheme, "Login", "Failure", error: "OIDC request did not complete");
                x.Response.Redirect("/?auth=failed");
            };
        });
    }

    public static IResult Start(IConfiguration c) => Enabled(c)
        ? Results.Challenge(new AuthenticationProperties { RedirectUri = "/" }, [Scheme]) : Results.NotFound();

    private static IEnumerable<string> ClaimValues(ClaimsPrincipal? principal, string name)
    {
        foreach (var claim in principal?.FindAll(name) ?? [])
        {
            if (claim.ValueType != "JSON_ARRAY") { yield return claim.Value; continue; }
            using var array = JsonDocument.Parse(claim.Value);
            if (array.RootElement.ValueKind != JsonValueKind.Array) continue;
            foreach (var item in array.RootElement.EnumerateArray())
                if (item.ValueKind == JsonValueKind.String) yield return item.GetString()!;
        }
    }

    private static Uri Https(string? given, string name)
    {
        if (!Uri.TryCreate(given, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps ||
            uri.UserInfo.Length > 0 || uri.Query.Length > 0 || uri.Fragment.Length > 0)
            throw new InvalidOperationException($"{name} must be an HTTPS URL.");
        return uri;
    }

    private static void Check(IdentityResult result)
    {
        if (!result.Succeeded) throw new InvalidOperationException("Authentik account synchronization failed.");
    }
}
