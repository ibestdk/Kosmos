using System.Collections.Concurrent;
using System.Diagnostics;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Caching.Memory;

namespace Kosmos;

/// <summary>
/// Single-flight request-coalescing in-memory query cache for heavy aggregate dashboard endpoints.
/// Prevents thundering-herd PostgreSQL CPU spikes during synchronized 30-second UI refreshes while
/// remaining transparent for small/fresh datasets via adaptive caching predicates.
/// </summary>
public sealed class QueryCache
{
    private readonly IMemoryCache _cache;
    private readonly TimeSpan _defaultTtl;
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _locks = new(StringComparer.Ordinal);

    public QueryCache(IMemoryCache cache, IConfiguration config)
    {
        _cache = cache;
        var seconds = Math.Clamp(config.GetValue("KOSMOS_QUERY_CACHE_SECONDS", 15), 0, 120);
        _defaultTtl = TimeSpan.FromSeconds(seconds);
    }

    public async Task<T> GetOrCreateAsync<T>(
        string key,
        Func<CancellationToken, Task<T>> factory,
        Func<T, bool>? shouldCache = null,
        TimeSpan? ttl = null,
        CancellationToken ct = default)
    {
        var effectiveTtl = ttl ?? _defaultTtl;
        if (effectiveTtl <= TimeSpan.Zero)
            return await factory(ct);

        if (_cache.TryGetValue(key, out T? cached) && cached is not null)
            return cached;

        var gate = _locks.GetOrAdd(key, static _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(ct);
        try
        {
            if (_cache.TryGetValue(key, out cached) && cached is not null)
                return cached;

            var sw = Stopwatch.StartNew();
            var value = await factory(ct);
            sw.Stop();

            // Adaptive cache: cache immediately when predicate matches production volume,
            // or when no predicate is supplied and the query is non-trivial.
            var cacheable = shouldCache is not null
                ? shouldCache(value)
                : sw.ElapsedMilliseconds >= 40;

            if (cacheable && value is not null)
            {
                _cache.Set(key, value, new MemoryCacheEntryOptions
                {
                    AbsoluteExpirationRelativeToNow = effectiveTtl,
                });
            }

            return value;
        }
        finally
        {
            gate.Release();
            if (_locks.Count > 2048)
                PruneLocks();
        }
    }

    private void PruneLocks()
    {
        foreach (var kv in _locks)
        {
            if (kv.Value.CurrentCount == 1 && !_cache.TryGetValue(kv.Key, out _))
                _locks.TryRemove(kv.Key, out _);
        }
    }
}

/// <summary>
/// Per-source SignalR broadcast throttler so high-frequency ingestion agents do not trigger
/// browser reload storms across connected NOC/SOC dashboards.
/// </summary>
public sealed class SignalRThrottle
{
    private readonly ConcurrentDictionary<string, long> _lastSentMs = new(StringComparer.Ordinal);

    public Task TrySendAsync(
        IHubContext<Updates> hub,
        string throttleKey,
        string method,
        object payload,
        TimeSpan minInterval,
        CancellationToken ct = default)
    {
        var nowMs = Environment.TickCount64;
        var intervalMs = (long)Math.Max(100, minInterval.TotalMilliseconds);

        while (true)
        {
            if (!_lastSentMs.TryGetValue(throttleKey, out var lastMs))
            {
                if (_lastSentMs.TryAdd(throttleKey, nowMs))
                    break;
                continue;
            }

            if (nowMs - lastMs < intervalMs)
                return Task.CompletedTask;

            if (_lastSentMs.TryUpdate(throttleKey, nowMs, lastMs))
                break;
        }

        return hub.Clients.All.SendAsync(method, payload, ct);
    }
}
