using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pass670.PrintAgent.Connection;
using Pass670.PrintAgent.Jobs;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.Protocol;
using Pass670.PrintAgent.State;

namespace Pass670.PrintAgent.Tests;

/// <summary>A clock the test moves by hand.</summary>
internal sealed class ManualTime(DateTimeOffset start) : TimeProvider
{
    private DateTimeOffset _now = start;

    public override DateTimeOffset GetUtcNow() => _now;

    public void Advance(TimeSpan by) => _now += by;
}

/// <summary>Reversible "protection" so tests can tell the token was transformed without needing DPAPI.</summary>
internal sealed class XorProtector(byte key = 0x5A) : ISecretProtector
{
    public byte[] Protect(byte[] plain) => [.. plain.Select(b => (byte)(b ^ key))];

    public byte[] Unprotect(byte[] protectedData) => [.. protectedData.Select(b => (byte)(b ^ key))];
}

internal sealed class TempDirectory : IDisposable
{
    public string Path { get; } = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "670pass-agent-" + Guid.NewGuid().ToString("N"));

    public TempDirectory() => Directory.CreateDirectory(Path);

    public void Dispose()
    {
        try
        {
            Directory.Delete(Path, recursive: true);
        }
        catch (IOException)
        {
            // best effort
        }
    }
}

internal sealed class FakeDriver : ICardPrinterDriver
{
    public PrinterStatus Status { get; set; } = new(true, "Ready");

    public Func<PrintRequest, CancellationToken, Task<PrintResult>>? OnPrint { get; set; }

    public List<PrintRequest> Printed { get; } = [];

    public string Name => "Fake";

    public string? PrinterModel => "Fake CR80";

    public AgentCapabilities Capabilities { get; } = new(true, false, false, "Fake");

    public Task<PrinterStatus> GetStatusAsync(CancellationToken ct) => Task.FromResult(Status);

    public Task<PrintResult> PrintAsync(PrintRequest request, CancellationToken ct)
    {
        lock (Printed) Printed.Add(request);
        return OnPrint?.Invoke(request, ct) ?? Task.FromResult(new PrintResult());
    }
}

internal sealed class FakeRfid(Func<string?> read) : IRfidReader
{
    public Task<string?> ReadUidAsync(CancellationToken ct) => Task.FromResult(read());
}

/// <summary>Serves artwork by URL and counts requests.</summary>
internal sealed class FakeDownloader : IAssetDownloader
{
    public Dictionary<string, byte[]> Assets { get; } = [];

    public List<string> Requested { get; } = [];

    public Task<byte[]> DownloadAsync(string url, string? expectedSha256, CancellationToken ct)
    {
        lock (Requested) Requested.Add(url);
        if (!Assets.TryGetValue(url, out var source)) throw new AssetDownloadException("DOWNLOAD_FAILED", "404");
        var copy = (byte[])source.Clone(); // the processor wipes what it receives
        if (expectedSha256 is not null) HttpAssetDownloader.VerifyHash(copy, expectedSha256);
        return Task.FromResult(copy);
    }
}

internal sealed class RecordingReporter : IJobReporter
{
    private readonly TaskCompletionSource<object> _terminal = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public bool AllowStart { get; set; } = true;

    public List<Guid> Started { get; } = [];

    public List<PrintJobCompleted> Completed { get; } = [];

    public List<PrintJobFailed> Failed { get; } = [];

    public Task<object> Terminal => _terminal.Task;

    public Task<bool> ReportStartedAsync(Guid jobId, CancellationToken ct)
    {
        lock (Started) Started.Add(jobId);
        return Task.FromResult(AllowStart);
    }

    public Task ReportCompletedAsync(PrintJobCompleted completed, CancellationToken ct)
    {
        lock (Completed) Completed.Add(completed);
        _terminal.TrySetResult(completed);
        return Task.CompletedTask;
    }

    public Task ReportFailedAsync(PrintJobFailed failed, CancellationToken ct)
    {
        lock (Failed) Failed.Add(failed);
        _terminal.TrySetResult(failed);
        return Task.CompletedTask;
    }
}

internal sealed class FakeConnection : IServerConnection
{
    private readonly object _gate = new();

    public bool IsConnected { get; set; }

    public bool ConnectedOnStart { get; set; } = true;

    public Func<string, object, Ack> Respond { get; set; } = (_, _) => Ack.Success;

    public List<(string Event, string Json)> Emitted { get; } = [];

    public event Func<Task>? Connected;

    public event Func<string?, Task>? Disconnected;

    public event Func<string, Task>? Rejected;

    public event Func<PrintJobDispatched, Task>? JobDispatched;

    public event Func<Guid, Task>? JobCancelled;

    public event Func<Task>? Revoked;

    public async Task ConnectAsync(CancellationToken ct)
    {
        if (!ConnectedOnStart) return;
        IsConnected = true;
        await RaiseConnectedAsync();
    }

    public Task RaiseConnectedAsync() => Connected?.Invoke() ?? Task.CompletedTask;

    public Task RaiseDisconnectedAsync(string? reason = "transport close")
    {
        IsConnected = false;
        return Disconnected?.Invoke(reason) ?? Task.CompletedTask;
    }

    public Task RaiseDispatchedAsync(PrintJobDispatched job) => JobDispatched?.Invoke(job) ?? Task.CompletedTask;

    public Task RaiseCancelledAsync(Guid id) => JobCancelled?.Invoke(id) ?? Task.CompletedTask;

    public Task RaiseRevokedAsync() => Revoked?.Invoke() ?? Task.CompletedTask;

    public Task RaiseRejectedAsync(string reason = "UNAUTHORIZED") => Rejected?.Invoke(reason) ?? Task.CompletedTask;

    public Task<Ack> EmitAsync(string eventName, object payload, TimeSpan timeout, CancellationToken ct)
    {
        if (!IsConnected) throw new InvalidOperationException("not connected");
        lock (_gate) Emitted.Add((eventName, payload is System.Text.Json.JsonElement e ? e.GetRawText() : WireJson.Serialize(payload)));
        return Task.FromResult(Respond(eventName, payload));
    }

    public List<string> Events()
    {
        lock (_gate) return [.. Emitted.Select(e => e.Event)];
    }

    public Task DisconnectAsync()
    {
        IsConnected = false;
        return Task.CompletedTask;
    }

    public ValueTask DisposeAsync() => ValueTask.CompletedTask;
}

internal sealed class FakeFactory(FakeConnection connection) : IServerConnectionFactory
{
    public int Created { get; private set; }

    public IServerConnection Create(Uri server, Guid agentId, string token)
    {
        Created++;
        return connection;
    }
}

internal static class Samples
{
    public static readonly byte[] Png = BuildPng(1011, 638, 0x11);

    public static string Sha(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    public static byte[] BuildPng(int width, int height, byte fill)
    {
        // Signature + IHDR is all the agent ever inspects; the rest is filler bytes.
        var png = new byte[64];
        new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }.CopyTo(png, 0);
        png[11] = 13;
        Encoding.ASCII.GetBytes("IHDR").CopyTo(png, 12);
        for (var i = 0; i < 4; i++)
        {
            png[16 + i] = (byte)(width >> (24 - 8 * i));
            png[20 + i] = (byte)(height >> (24 - 8 * i));
        }

        for (var i = 24; i < png.Length; i++) png[i] = fill;
        return png;
    }

    public static (PrintJobDispatched Job, FakeDownloader Downloader) Job(
        bool duplex = false,
        bool uv = false,
        bool rfid = false,
        DateTimeOffset? expires = null,
        string? frontSha = null)
    {
        var front = BuildPng(1011, 638, 0x21);
        var back = BuildPng(1011, 638, 0x22);
        var uvPng = BuildPng(1011, 638, 0x23);
        var id = Guid.NewGuid();
        var downloader = new FakeDownloader();
        downloader.Assets[$"https://srv/{id}/front"] = front;
        if (duplex) downloader.Assets[$"https://srv/{id}/back"] = back;
        if (uv) downloader.Assets[$"https://srv/{id}/uv"] = uvPng;
        var job = new PrintJobDispatched(
            id,
            Guid.NewGuid(),
            "670-2026-000123",
            $"https://srv/{id}/front",
            duplex ? $"https://srv/{id}/back" : null,
            uv ? $"https://srv/{id}/uv" : null,
            duplex,
            rfid,
            frontSha ?? Sha(front),
            duplex ? Sha(back) : null,
            expires ?? DateTimeOffset.UtcNow.AddMinutes(10));
        return (job, downloader);
    }

    public static ILoggerFactory Loggers => NullLoggerFactory.Instance;
}
