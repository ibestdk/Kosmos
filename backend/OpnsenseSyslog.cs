using System.Buffers;
using System.Data;
using System.IO.Pipelines;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using NpgsqlTypes;

namespace Kosmos;

internal sealed class OpnsenseSyslog(IConfiguration config, IServiceScopeFactory scopes, ILogger<OpnsenseSyslog> log)
    : BackgroundService
{
    private const int Port = 6514;
    private const int MaxFrame = 16 * 1024;
    private const int BatchSize = 500;
    private const int ChannelCapacity = 8192;
    private const int MaxConnections = 4;
    private static readonly UTF8Encoding Utf8 = new(false, true);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var firewall = config["OPNSENSE_SYSLOG_FIREWALL"]?.Trim();
        var fingerprint = config["OPNSENSE_SYSLOG_CLIENT_SHA256"]?.Replace(":", "").Trim();
        if (firewall is not { Length: > 0 and <= 128 } || firewall.Any(char.IsControl) ||
            fingerprint is not { Length: 64 } || !fingerprint.All(Uri.IsHexDigit))
            throw new InvalidOperationException("Set the OPNsense firewall name and SHA-256 client certificate fingerprint.");
        var pin = Convert.FromHexString(fingerprint);
        var directory = config["OPNSENSE_SYSLOG_CERT_DIRECTORY"] ?? "/run/opnsense-tls";
        using var certificate = X509Certificate2.CreateFromPemFile(Path.Combine(directory, "server.crt"), Path.Combine(directory, "server.key"));
        var chain = new X509Certificate2Collection();
        var chainFile = Path.Combine(directory, "chain.crt");
        if (File.Exists(chainFile)) chain.ImportFromPemFile(chainFile);
        try
        {
            var tls = new SslServerAuthenticationOptions
            {
                ServerCertificateContext = SslStreamCertificateContext.Create(certificate, chain, offline: true),
                ClientCertificateRequired = true,
                EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13
            };
            var buffer = Channel.CreateBounded<FirewallEvent>(new BoundedChannelOptions(ChannelCapacity) { SingleReader = true });
            using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
            var listener = new TcpListener(IPAddress.IPv6Any, Port);
            listener.Server.DualMode = true;
            listener.Start(backlog: 8);
            log.LogInformation("OPNsense syslog receiver listening on TCP {Port} with client certificate authentication", Port);
            var receive = Listen(listener, tls, pin, firewall, buffer.Writer, lifetime.Token);
            var persist = Persist(buffer.Reader, lifetime.Token);
            try { await await Task.WhenAny(receive, persist); }
            finally
            {
                await lifetime.CancelAsync();
                listener.Stop();
                try { await Task.WhenAll(receive, persist); }
                catch (OperationCanceledException) when (lifetime.IsCancellationRequested) { }
            }
        }
        finally
        {
            foreach (var item in chain) item.Dispose();
        }
    }

    private async Task Listen(TcpListener listener, SslServerAuthenticationOptions tls, byte[] pin, string firewall,
        ChannelWriter<FirewallEvent> output, CancellationToken ct)
    {
        var active = new List<Task>(MaxConnections);
        try
        {
            while (!ct.IsCancellationRequested)
            {
                var client = await listener.AcceptTcpClientAsync(ct);
                active.RemoveAll(task => task.IsCompletedSuccessfully);
                if (active.Count == MaxConnections) client.Dispose();
                else active.Add(Receive(client, tls, pin, firewall, output, ct));
            }
        }
        catch (SocketException) when (ct.IsCancellationRequested) { }
        finally { await Task.WhenAll(active); }
    }

    private async Task Receive(TcpClient client, SslServerAuthenticationOptions tls, byte[] pin, string firewall,
        ChannelWriter<FirewallEvent> output, CancellationToken ct)
    {
        using (client)
        {
            await using var ssl = new SslStream(client.GetStream(), leaveInnerStreamOpen: false,
                (_, peer, _, _) => MatchesClient(peer, pin));
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
            try
            {
                deadline.CancelAfter(TimeSpan.FromSeconds(10));
                await ssl.AuthenticateAsServerAsync(tls, deadline.Token);
                var reader = PipeReader.Create(ssl, new StreamPipeReaderOptions(leaveOpen: true));
                try
                {
                    while (!ct.IsCancellationRequested)
                    {
                        deadline.CancelAfter(TimeSpan.FromMinutes(2));
                        var read = await reader.ReadAsync(deadline.Token);
                        var remaining = read.Buffer;
                        while (TryFrame(ref remaining, out var frame))
                        {
                            var message = Utf8.GetString(frame.ToArray()).TrimEnd('\r');
                            if (OpnsenseLog.Parse(message, firewall, DateTimeOffset.UtcNow) is { } item)
                                await output.WriteAsync(item, ct);
                        }
                        reader.AdvanceTo(remaining.Start, remaining.End);
                        if (read.IsCompleted) break;
                    }
                }
                finally { await reader.CompleteAsync(); }
            }
            catch (OperationCanceledException) when (deadline.IsCancellationRequested) { }
            catch (Exception ex) when (ex is IOException or AuthenticationException or SocketException or DecoderFallbackException)
            {
                log.LogDebug("OPNsense syslog connection ended ({Type})", ex.GetType().Name);
            }
        }
    }

    private static bool MatchesClient(X509Certificate? peer, byte[] pin)
    {
        if (peer is not X509Certificate2 certificate) return false;
        var now = DateTime.UtcNow;
        return now >= certificate.NotBefore.ToUniversalTime() && now <= certificate.NotAfter.ToUniversalTime() &&
            CryptographicOperations.FixedTimeEquals(certificate.GetCertHash(HashAlgorithmName.SHA256), pin);
    }

    private static bool TryFrame(ref ReadOnlySequence<byte> input, out ReadOnlySequence<byte> frame)
    {
        frame = default;
        var reader = new SequenceReader<byte>(input);
        if (!reader.TryPeek(out var first)) return false;
        if (first == (byte)'<')
        {
            if (!reader.TryReadTo(out ReadOnlySequence<byte> line, (byte)'\n'))
            {
                if (input.Length > MaxFrame) throw new IOException("Syslog frame is too large.");
                return false;
            }
            if (line.Length > MaxFrame) throw new IOException("Syslog frame is too large.");
            frame = line;
        }
        else
        {
            var length = 0;
            var digits = 0;
            var complete = false;
            while (reader.TryRead(out var next))
            {
                if (next == (byte)' ') { complete = true; break; }
                if (next is < (byte)'0' or > (byte)'9' || ++digits > 5)
                    throw new IOException("Invalid syslog frame prefix.");
                length = length * 10 + next - (byte)'0';
            }
            if (!complete) return false;
            if (length is < 1 or > MaxFrame) throw new IOException("Invalid syslog frame length.");
            if (reader.Remaining < length) return false;
            frame = input.Slice(reader.Position, length);
            reader.Advance(length);
        }
        input = input.Slice(reader.Position);
        return true;
    }

    private async Task Persist(ChannelReader<FirewallEvent> input, CancellationToken ct)
    {
        while (await input.WaitToReadAsync(ct))
        {
            await Task.Delay(TimeSpan.FromMilliseconds(250), ct);
            var batch = new List<FirewallEvent>(BatchSize);
            while (batch.Count < BatchSize && input.TryRead(out var item)) batch.Add(item);
            var retry = false;
            while (true)
            {
                try
                {
                    await using var scope = scopes.CreateAsyncScope();
                    var db = scope.ServiceProvider.GetRequiredService<Store>();
                    if (!retry && batch.Count > 0 && db.Database.GetDbConnection() is NpgsqlConnection npgConn)
                    {
                        if (npgConn.State != ConnectionState.Open)
                            await npgConn.OpenAsync(ct);

                        await using var writer = await npgConn.BeginBinaryImportAsync(
                            """
                            COPY "FirewallEvents" (
                                "Id", "ReceivedAt", "OccurredAt", "Firewall", "Kind", "Action",
                                "SourceIp", "DestinationIp", "DestinationPort", "Interface",
                                "Direction", "Protocol", "Rule", "Signature", "RequestId",
                                "Frontend", "Backend", "BackendServer", "HttpStatus", "DurationMs"
                            ) FROM STDIN (FORMAT BINARY)
                            """, ct);

                        foreach (var e in batch)
                        {
                            await writer.StartRowAsync(ct);
                            await writer.WriteAsync(e.Id, NpgsqlDbType.Uuid, ct);
                            await writer.WriteAsync(e.ReceivedAt.ToUniversalTime(), NpgsqlDbType.TimestampTz, ct);
                            if (e.OccurredAt.HasValue) await writer.WriteAsync(e.OccurredAt.Value.ToUniversalTime(), NpgsqlDbType.TimestampTz, ct);
                            else await writer.WriteNullAsync(ct);
                            await writer.WriteAsync(e.Firewall, NpgsqlDbType.Text, ct);
                            await writer.WriteAsync(e.Kind, NpgsqlDbType.Text, ct);
                            await writer.WriteAsync(e.Action, NpgsqlDbType.Text, ct);
                            await writer.WriteAsync(e.SourceIp, NpgsqlDbType.Text, ct);
                            await writer.WriteAsync(e.DestinationIp, NpgsqlDbType.Text, ct);
                            if (e.DestinationPort.HasValue) await writer.WriteAsync(e.DestinationPort.Value, NpgsqlDbType.Integer, ct);
                            else await writer.WriteNullAsync(ct);
                            await writer.WriteAsync(e.Interface, NpgsqlDbType.Text, ct);
                            await writer.WriteAsync(e.Direction, NpgsqlDbType.Text, ct);
                            await writer.WriteAsync(e.Protocol, NpgsqlDbType.Text, ct);
                            await writer.WriteAsync(e.Rule, NpgsqlDbType.Text, ct);
                            if (e.Signature is not null) await writer.WriteAsync(e.Signature, NpgsqlDbType.Text, ct);
                            else await writer.WriteNullAsync(ct);
                            if (e.RequestId is not null) await writer.WriteAsync(e.RequestId, NpgsqlDbType.Text, ct);
                            else await writer.WriteNullAsync(ct);
                            if (e.Frontend is not null) await writer.WriteAsync(e.Frontend, NpgsqlDbType.Text, ct);
                            else await writer.WriteNullAsync(ct);
                            if (e.Backend is not null) await writer.WriteAsync(e.Backend, NpgsqlDbType.Text, ct);
                            else await writer.WriteNullAsync(ct);
                            if (e.BackendServer is not null) await writer.WriteAsync(e.BackendServer, NpgsqlDbType.Text, ct);
                            else await writer.WriteNullAsync(ct);
                            if (e.HttpStatus.HasValue) await writer.WriteAsync(e.HttpStatus.Value, NpgsqlDbType.Integer, ct);
                            else await writer.WriteNullAsync(ct);
                            if (e.DurationMs.HasValue) await writer.WriteAsync(e.DurationMs.Value, NpgsqlDbType.Integer, ct);
                            else await writer.WriteNullAsync(ct);
                        }

                        await writer.CompleteAsync(ct);
                    }
                    else
                    {
                        if (retry)
                        {
                            var ids = batch.Select(x => x.Id).ToArray();
                            var saved = await db.FirewallEvents.Where(x => ids.Contains(x.Id)).Select(x => x.Id).ToListAsync(ct);
                            batch.RemoveAll(x => saved.Contains(x.Id));
                        }
                        if (batch.Count > 0)
                        {
                            db.FirewallEvents.AddRange(batch);
                            await db.SaveChangesAsync(ct);
                        }
                    }
                    break;
                }
                catch (Exception ex) when (!ct.IsCancellationRequested && ex is DbUpdateException or NpgsqlException or TimeoutException)
                {
                    log.LogWarning("OPNsense syslog persistence will retry ({Type})", ex.GetType().Name);
                    retry = true;
                    await Task.Delay(TimeSpan.FromSeconds(5), ct);
                }
            }
        }
    }
}
