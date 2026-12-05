using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;

namespace Kosmos;

public sealed class OpenRouterPolicy
{
    public int Id { get; set; }
    public bool Managed { get; set; }
    public bool Enabled { get; set; }
    public string? Primary { get; set; }
    public string? Fallback { get; set; }
    public bool PrimaryFree { get; set; }
    public bool FallbackFree { get; set; }
    public bool AllowPaid { get; set; }
    public bool RequireZdr { get; set; } = true;
    public bool AutoTriage { get; set; }
    public decimal MaxPerRequest { get; set; }
    public bool UseEnvironmentKey { get; set; } = true;
    public string? ProtectedKey { get; set; }
}

public sealed class OpenRouterSettings(IConfiguration config, IDataProtectionProvider protection,
    IHttpClientFactory clients, IHostEnvironment environment)
{
    internal const long WorkerLock = 712904013;
    private static readonly Regex ModelId = new(@"\A[A-Za-z0-9._~-]+/[A-Za-z0-9._:-]+\z",
        RegexOptions.NonBacktracking | RegexOptions.CultureInvariant);
    private static readonly Regex Token = new(@"\Ask-or-v1-[A-Za-z0-9_-]{16,200}\z",
        RegexOptions.NonBacktracking | RegexOptions.CultureInvariant);
    private readonly IDataProtector protector = protection.CreateProtector("Kosmos.OpenRouter.ApiKey.v1");
    private readonly SemaphoreSlim catalogGate = new(1, 1);
    private CatalogModel[]? catalog;
    private DateTimeOffset catalogExpires;
    private bool Fixture => environment.IsEnvironment("Testing") && config["OPENROUTER_API_KEY"] == "kosmos-test-only";

    internal sealed class Runtime
    {
        public required OpenRouterPolicy Policy { get; init; }
        public string? Key { get; init; }
        public string KeySource { get; init; } = "None";
        public bool Active => Policy.Enabled && Key is not null && Policy.Primary is not null;
        public bool CanRequest => Active && (Policy.Managed ? !Policy.AllowPaid || Policy.MaxPerRequest > 0 : Policy.MaxPerRequest > 0);
        public bool AutoTriage => CanRequest && Policy.AutoTriage;
        public string Fingerprint => Ingestion.Hash(JsonSerializer.Serialize(new
        {
            Policy.Managed, Policy.Primary, Policy.Fallback, Policy.PrimaryFree, Policy.FallbackFree,
            Policy.AllowPaid, Policy.RequireZdr, Policy.MaxPerRequest
        }));
    }

    public sealed record CatalogModel(string Id, string Name, bool Free, decimal PromptPerMillion, decimal CompletionPerMillion, decimal PerRequest);
    public sealed record PolicyInput([property: JsonRequired] bool Enabled, string? Primary, string? Fallback,
        [property: JsonRequired] bool AllowPaid, [property: JsonRequired] bool RequireZdr, [property: JsonRequired] bool AutoTriage,
        [property: JsonRequired] decimal MaxPerRequest, [property: JsonRequired] decimal DailyBudget, [property: JsonRequired] decimal MonthlyBudget);
    public sealed record CredentialInput(string Mode, string? ApiKey);

    public static void Map(RouteGroupBuilder admin)
    {
        admin.MapGet("/openrouter", Describe);
        admin.MapGet("/openrouter/models", ListModels);
        admin.MapPut("/openrouter", Update);
        admin.MapPut("/openrouter/credential", UpdateCredential);
    }

    internal Uri Endpoint(string route)
    {
        if (Fixture && Uri.TryCreate(config["OPENROUTER_TEST_ENDPOINT"], UriKind.Absolute, out var endpoint))
            return route == "chat/completions" ? endpoint : new Uri(endpoint.AbsoluteUri.TrimEnd('/') + "/" + route);
        return new Uri("https://openrouter.ai/api/v1/" + route);
    }

    internal async Task<Runtime> Resolve(Store db, CancellationToken ct)
    {
        var saved = await db.OpenRouterPolicies.AsNoTracking().SingleOrDefaultAsync(x => x.Id == 1, ct);
        var selected = saved is { Managed: true } ? saved : new OpenRouterPolicy
        {
            Enabled = true, Primary = BlankToNull(config["OPENROUTER_MODEL"]), Fallback = BlankToNull(config["OPENROUTER_FALLBACK_MODEL"]),
            AutoTriage = config["OPERATIONS_AUTO_TRIAGE"] == "true", AllowPaid = true, RequireZdr = false,
            MaxPerRequest = decimal.TryParse(config["OPENROUTER_MAX_COST_PER_ATTEMPT_USD"], CultureInfo.InvariantCulture, out var cap) ? cap : 0m
        };
        if (saved is { UseEnvironmentKey: false })
        {
            if (saved.ProtectedKey is null) return new Runtime { Policy = selected };
            try { return new Runtime { Policy = selected, Key = protector.Unprotect(saved.ProtectedKey), KeySource = "Stored" }; }
            catch (CryptographicException) { return new Runtime { Policy = selected, KeySource = "Unavailable" }; }
        }
        var key = BlankToNull(config["OPENROUTER_API_KEY"]);
        return new Runtime { Policy = selected, Key = key, KeySource = key is null ? "None" : "Environment" };
    }

    private static string? BlankToNull(string? input) => string.IsNullOrWhiteSpace(input) ? null : input.Trim();

    private static async Task<IResult> Describe(Store db, OpenRouterSettings settings, CancellationToken ct)
    {
        var current = await settings.Resolve(db, ct);
        var policy = current.Policy;
        return Results.Ok(new
        {
            state = current.Active ? "Configured" : "Disabled", policy.Managed, policy.Enabled, policy.Primary, policy.Fallback,
            policy.AllowPaid, policy.RequireZdr, policy.AutoTriage, policy.MaxPerRequest, current.KeySource,
            dailyBudget = await Operations.Number(db, "AiDailyBudget", 1m, ct),
            monthlyBudget = await Operations.Number(db, "AiMonthlyBudget", 10m, ct)
        });
    }

    private static async Task<IResult> ListModels(OpenRouterSettings settings, CancellationToken ct)
    {
        var models = await settings.Catalog(ct);
        return models is null ? Results.Json(new { error = "The OpenRouter model catalog is temporarily unavailable." }, statusCode: 503) : Results.Ok(models);
    }

    private async Task<CatalogModel[]?> Catalog(CancellationToken ct)
    {
        await catalogGate.WaitAsync(ct);
        try
        {
            if (catalog is not null && catalogExpires > DateTimeOffset.UtcNow) return catalog;
            using var client = clients.CreateClient("OpenRouterCatalog");
            using var response = await client.GetAsync(Endpoint("models"), ct);
            if (!response.IsSuccessStatusCode) return null;
            using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
            if (!document.RootElement.TryGetProperty("data", out var rows) || rows.ValueKind != JsonValueKind.Array) return null;
            var models = new List<CatalogModel>();
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var row in rows.EnumerateArray())
            {
                if (!row.TryGetProperty("id", out var jsonId) || jsonId.GetString() is not { Length: > 0 and <= 200 } id ||
                    !ModelId.IsMatch(id) || !ids.Add(id) || !CanFormat(row) || !row.TryGetProperty("pricing", out var pricing) ||
                    pricing.ValueKind != JsonValueKind.Object || !Price(pricing, "prompt", out var prompt) ||
                    !Price(pricing, "completion", out var completion)) continue;
                var request = 0m;
                if (pricing.TryGetProperty("request", out _) && !Price(pricing, "request", out request)) continue;
                var allFree = pricing.EnumerateObject().All(entry => ParsePrice(entry.Value, out var price) && price == 0m);
                var name = row.TryGetProperty("name", out var label) && label.GetString() is { Length: > 0 and <= 160 } text ? text : id;
                models.Add(new CatalogModel(id, name, allFree, prompt * 1_000_000, completion * 1_000_000, request));
            }
            catalog = models.OrderBy(x => x.Name, StringComparer.OrdinalIgnoreCase).Take(4000).ToArray();
            catalogExpires = DateTimeOffset.UtcNow.AddMinutes(5);
            return catalog;
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && ex is HttpRequestException or JsonException or InvalidOperationException or OperationCanceledException)
        {
            return null;
        }
        finally { catalogGate.Release(); }
    }

    private static bool CanFormat(JsonElement row) =>
        row.TryGetProperty("architecture", out var architecture) &&
        HasString(architecture, "input_modalities", "text") && HasString(architecture, "output_modalities", "text") &&
        HasString(row, "supported_parameters", "response_format");

    private static bool HasString(JsonElement obj, string field, string value) =>
        obj.ValueKind == JsonValueKind.Object && obj.TryGetProperty(field, out var fieldValue) &&
        fieldValue.ValueKind == JsonValueKind.Array && fieldValue.EnumerateArray().Any(x => x.ValueKind == JsonValueKind.String && x.GetString() == value);

    private static bool ParsePrice(JsonElement value, out decimal price)
    {
        price = 0m;
        return (value.ValueKind == JsonValueKind.String
            ? decimal.TryParse(value.GetString(), NumberStyles.Float, CultureInfo.InvariantCulture, out price)
            : value.ValueKind == JsonValueKind.Number && value.TryGetDecimal(out price)) && price is >= 0 and <= 1000;
    }

    private static bool Price(JsonElement pricing, string name, out decimal price)
    {
        price = 0m;
        return pricing.TryGetProperty(name, out var value) && ParsePrice(value, out price);
    }

    private static async Task<bool> TryLock(Store db, CancellationToken ct) =>
        await db.Database.SqlQuery<bool>($"SELECT pg_try_advisory_xact_lock({WorkerLock}) AS \"Value\"").SingleAsync(ct);

    private static IResult Busy() => Results.Conflict(new { error = "An AI request is in progress. Retry after the analysis finishes." });

    private static async Task<IResult> Update(PolicyInput input, Store db, OpenRouterSettings settings, HttpContext c, CancellationToken ct)
    {
        var primary = BlankToNull(input.Primary);
        var fallback = BlankToNull(input.Fallback);
        if (input.MaxPerRequest is < 0 or > 1000 || input.DailyBudget is < 0 or > 100000 ||
            input.MonthlyBudget is < 0 or > 100000 || (primary is not null && (primary.Length > 200 || !ModelId.IsMatch(primary))) ||
            (fallback is not null && (fallback.Length > 200 || !ModelId.IsMatch(fallback))) ||
            input.Enabled && (primary is null || fallback is not null && fallback == primary))
            return Results.BadRequest(new { error = "Check the model choices and USD budget limits." });
        if (input.Enabled && input.AllowPaid && (input.MaxPerRequest <= 0 || input.MaxPerRequest > input.DailyBudget || input.MaxPerRequest > input.MonthlyBudget))
            return Results.BadRequest(new { error = "Paid routing requires a positive per-attempt limit covered by both budgets." });

        // Turning AI off remains available while the provider catalog is unreachable.
        CatalogModel? main = null, backup = null;
        if (input.Enabled)
        {
            var available = await settings.Catalog(ct);
            if (available is null)
                return Results.Json(new { error = "Model availability could not be verified. Try again later." }, statusCode: 503);
            main = available.FirstOrDefault(x => x.Id == primary);
            backup = available.FirstOrDefault(x => x.Id == fallback);
            if (main is null || fallback is not null && backup is null)
                return Results.BadRequest(new { error = "Choose supported models from the OpenRouter catalog." });
            if (!input.AllowPaid && (!main.Free || backup is { Free: false }))
                return Results.BadRequest(new { error = "Free-only routing requires free primary and fallback models." });
        }

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (!await TryLock(db, ct)) return Busy();
        var policy = await GetOrCreate(db, ct);
        var current = await settings.Resolve(db, ct);
        if (input.Enabled && current.Key is null) return Results.Conflict(new { error = "Configure a working OpenRouter API key first." });
        policy.Managed = true;
        policy.Enabled = input.Enabled;
        policy.Primary = primary;
        policy.Fallback = fallback;
        policy.PrimaryFree = main?.Free ?? false;
        policy.FallbackFree = backup?.Free ?? false;
        policy.RequireZdr = input.RequireZdr;
        policy.AllowPaid = input.AllowPaid;
        policy.AutoTriage = input.AutoTriage;
        policy.MaxPerRequest = input.AllowPaid ? input.MaxPerRequest : 0m;
        await SaveBudget(db, "AiDailyBudget", input.DailyBudget, ct);
        await SaveBudget(db, "AiMonthlyBudget", input.MonthlyBudget, ct);
        Operations.Record(db, c, "OpenRouter", "policy", "AI routing settings updated",
            $"Enabled={policy.Enabled}; Primary={policy.Primary}; Fallback={policy.Fallback}; Paid={policy.AllowPaid}; ZDR={policy.RequireZdr}; AutoTriage={policy.AutoTriage}; AttemptUSD={policy.MaxPerRequest}");
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private static Task SaveBudget(Store db, string key, decimal amount, CancellationToken ct) =>
        db.Database.ExecuteSqlInterpolatedAsync($"""
            INSERT INTO "Settings" ("Key","Value") VALUES ({key},{amount.ToString(CultureInfo.InvariantCulture)})
            ON CONFLICT ("Key") DO UPDATE SET "Value"=EXCLUDED."Value"
            """, ct);

    private static async Task<OpenRouterPolicy> GetOrCreate(Store db, CancellationToken ct)
    {
        var policy = await db.OpenRouterPolicies.FindAsync([1], ct);
        if (policy is not null) return policy;
        policy = new OpenRouterPolicy { Id = 1 };
        db.OpenRouterPolicies.Add(policy);
        return policy;
    }

    private static async Task<IResult> UpdateCredential(CredentialInput input, Store db, OpenRouterSettings settings, HttpContext c, CancellationToken ct)
    {
        if (input.Mode is not ("Store" or "Environment" or "Clear")) return Results.BadRequest();
        var key = BlankToNull(input.ApiKey);
        if (input.Mode == "Store")
        {
            if (!c.Request.IsHttps && !settings.Fixture)
                return Results.BadRequest(new { error = "Open the HTTPS version of Kosmos to enter an API key." });
            if (key is null || !Token.IsMatch(key))
                return Results.BadRequest(new { error = "Enter an OpenRouter API key for model inference." });
            var validated = await settings.ValidateKey(key, ct);
            if (validated == null)
                return Results.Json(new { error = "OpenRouter could not validate the API key. Try again later." }, statusCode: 503);
            if (!validated.Value) return Results.BadRequest(new { error = "OpenRouter rejected this inference API key." });
        }
        else if (key is not null) return Results.BadRequest();

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (!await TryLock(db, ct)) return Busy();
        var policy = await GetOrCreate(db, ct);
        policy.UseEnvironmentKey = input.Mode == "Environment";
        policy.ProtectedKey = input.Mode == "Store" ? settings.protector.Protect(key!) : null;
        Operations.Record(db, c, "OpenRouter", "credential", "Credential source changed", input.Mode);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Results.NoContent();
    }

    private async Task<bool?> ValidateKey(string key, CancellationToken ct)
    {
        try
        {
            using var client = clients.CreateClient("OpenRouterCatalog");
            using var request = new HttpRequestMessage(HttpMethod.Get, Endpoint("key"));
            request.Headers.Authorization = new("Bearer", key);
            using var response = await client.SendAsync(request, ct);
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden) return false;
            if (!response.IsSuccessStatusCode) return null;
            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
            if (!doc.RootElement.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Object) return null;
            return !new[] { "is_management_key", "is_provisioning_key" }.Any(name =>
                data.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.True);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested && ex is HttpRequestException or JsonException or InvalidOperationException or OperationCanceledException)
        {
            return null;
        }
    }
}
