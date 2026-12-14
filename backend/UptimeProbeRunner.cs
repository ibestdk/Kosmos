using System.Net;
using System.Net.Http.Headers;

namespace Kosmos;

internal static class UptimeProbeRunner
{
    internal static async Task Run()
    {
        var config = new ConfigurationBuilder().AddEnvironmentVariables().Build();
        var central = UptimeProbe.Parse(config["KOSMOS_PROBE_SERVER"]);
        var token = config["KOSMOS_PROBE_TOKEN"];
        if (config["KOSMOS_PROBE_TOKEN_FILE"] is { Length: > 0 } file) token = File.ReadAllText(file).Trim();
        var allowed = (config["KOSMOS_PROBE_TARGET_ORIGINS"] ?? "")
            .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .Select(UptimeProbe.Parse).Where(u => u is { AbsolutePath: "/" }).Select(u => u!.GetLeftPart(UriPartial.Authority))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (central is not { Scheme: "https", AbsolutePath: "/" } || token is not { Length: 97 } || allowed.Count == 0)
            throw new InvalidOperationException("Set the KOSMOS HTTPS server, probe credential and allowed target origins.");
        using var stop = new CancellationTokenSource();
        using var signal = System.Runtime.InteropServices.PosixSignalRegistration.Create(System.Runtime.InteropServices.PosixSignal.SIGTERM, ctx =>
        {
            ctx.Cancel = true;
            stop.Cancel();
        });
        Console.CancelKeyPress += (_, e) => { e.Cancel = true; stop.Cancel(); };
        using var client = new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, UseProxy = false })
        {
            BaseAddress = central, Timeout = TimeSpan.FromSeconds(8),
            MaxResponseContentBufferSize = 8192
        };
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var probe = new UptimeProbe(config);
        Console.WriteLine("KOSMOS uptime probe started.");
        var healthy = true;
        try
        {
            while (!stop.IsCancellationRequested)
            {
                try
                {
                    using var response = await client.PostAsync(UptimeAgents.Route + "/poll", null, stop.Token);
                    response.EnsureSuccessStatusCode();
                    if (!healthy) Console.WriteLine("KOSMOS connection restored.");
                    healthy = true;
                    if (response.StatusCode == HttpStatusCode.OK)
                    {
                        var job = await response.Content.ReadFromJsonAsync<UptimeAgents.Job>(cancellationToken: stop.Token);
                        if (job != null)
                        {
                            var target = UptimeProbe.Parse(job.Url);
                            var result = target is not null && allowed.Contains(target.GetLeftPart(UriPartial.Authority)) &&
                                job.TimeoutSeconds is >= 1 and <= 15 && job.ExpectedStatus is >= 200 and <= 599
                                ? await probe.Check(new UptimeCheck { Url = job.Url, TimeoutSeconds = job.TimeoutSeconds,
                                    ExpectedStatus = job.ExpectedStatus }, stop.Token)
                                : new UptimeProbe.Result("Blocked", null, 0, null, "Target is outside this probe's allowed origins");
                            var report = new UptimeAgents.Report(new(job.CheckId, job.Lease, job.Configuration), result.Outcome,
                                result.StatusCode, result.DurationMs, result.CertificateUntil, result.Reason);
                            await Submit(client, report, stop.Token);
                        }
                    }
                }
                catch (Exception e) when (!stop.IsCancellationRequested &&
                    e is HttpRequestException or OperationCanceledException or System.Text.Json.JsonException)
                {
                    if (healthy) Console.Error.WriteLine("KOSMOS could not be reached or rejected the probe credentials.");
                    healthy = false;
                }
                await Task.Delay(TimeSpan.FromSeconds(5), stop.Token);
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
    }

    private static async Task Submit(HttpClient client, UptimeAgents.Report report, CancellationToken ct)
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            try
            {
                using var response = await client.PostAsJsonAsync(UptimeAgents.Route + "/result", report, ct);
                if (response.IsSuccessStatusCode || response.StatusCode == HttpStatusCode.Conflict) return;
                response.EnsureSuccessStatusCode();
            }
            catch (HttpRequestException ex) when (attempt < 2 && (ex.StatusCode is null || (int)ex.StatusCode >= 500)) { }
            catch (OperationCanceledException) when (attempt < 2 && !ct.IsCancellationRequested) { }
            await Task.Delay(500, ct);
        }
    }
}
