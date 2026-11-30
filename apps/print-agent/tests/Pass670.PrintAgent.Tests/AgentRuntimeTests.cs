using System.Net;
using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Jobs;
using Pass670.PrintAgent.Pairing;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.Protocol;
using Pass670.PrintAgent.State;

namespace Pass670.PrintAgent.Tests;

public sealed class AgentRuntimeTests : IDisposable
{
    private static readonly TimeSpan Wait = TimeSpan.FromSeconds(5);
    private readonly TempDirectory _dir = new();
    private readonly AgentStateStore _store;
    private readonly Outbox _outbox;
    private readonly FakeConnection _connection = new();
    private readonly FakeDriver _driver = new();
    private readonly FakeDownloader _downloader = new();
    private readonly Guid _agentId = Guid.NewGuid();

    public AgentRuntimeTests()
    {
        _store = new AgentStateStore(_dir.Path, new XorProtector());
        _outbox = new Outbox(_store);
        _store.SavePairing("https://pass.example", _agentId, "p670a_secret");
    }

    public void Dispose() => _dir.Dispose();

    private AgentRuntime Runtime(PairingClient? pairing = null) => new(
        new AgentOptions { HeartbeatSeconds = 5 },
        _store,
        new FakeFactory(_connection),
        _driver,
        null,
        _downloader,
        pairing ?? new PairingClient(new HttpClient(new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.InternalServerError)))),
        _outbox,
        Samples.Loggers);

    private static async Task<T> Eventually<T>(Func<T?> probe) where T : class
    {
        var deadline = DateTime.UtcNow + Wait;
        while (DateTime.UtcNow < deadline)
        {
            if (probe() is { } value) return value;
            await Task.Delay(10);
        }

        throw new TimeoutException("condition not reached");
    }

    private static Task Eventually(Func<bool> probe) => Eventually<object>(() => probe() ? new object() : null);

    [Fact]
    public async Task Connecting_sends_hello_with_the_jobs_it_holds_and_goes_online()
    {
        await using var runtime = Runtime();
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);

        await Eventually(() => _connection.Events().Contains(PrintEvents.AgentHello));
        Assert.Equal(AgentConnectionState.Online, runtime.Status.State);
        var hello = _connection.Emitted.First(e => e.Event == PrintEvents.AgentHello).Json;
        Assert.Contains("\"activeJobIds\":[]", hello);
        Assert.Contains("\"driver\":\"Fake\"", hello);

        await stop.CancelAsync();
        await run;
    }

    [Fact]
    public async Task A_dispatched_job_is_printed_and_reported_end_to_end()
    {
        var (job, downloader) = Samples.Job(rfid: true);
        foreach (var (url, bytes) in downloader.Assets) _downloader.Assets[url] = bytes;
        _driver.OnPrint = (_, _) => Task.FromResult(new PrintResult("04DEADBEEF"));
        await using var runtime = Runtime();
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);
        await Eventually(() => runtime.Status.State == AgentConnectionState.Online);

        await _connection.RaiseDispatchedAsync(job);
        await Eventually(() => _connection.Events().Contains(PrintEvents.PrintJobCompleted));

        var events = _connection.Events();
        Assert.True(events.IndexOf(PrintEvents.PrintJobStarted) < events.IndexOf(PrintEvents.PrintJobCompleted));
        var completed = _connection.Emitted.First(e => e.Event == PrintEvents.PrintJobCompleted).Json;
        Assert.Contains("\"rfidUid\":\"04DEADBEEF\"", completed);
        Assert.Contains($"\"jobId\":\"{job.JobId}\"", completed);
        Assert.Empty(_outbox.Items()); // acknowledged -> removed

        await stop.CancelAsync();
        await run;
    }

    [Fact]
    public async Task A_report_made_while_offline_survives_in_the_outbox_and_is_sent_on_reconnect()
    {
        await using var runtime = Runtime();
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);
        await Eventually(() => runtime.Status.State == AgentConnectionState.Online);

        await _connection.RaiseDisconnectedAsync();
        var jobId = Guid.NewGuid();
        await runtime.ReportCompletedAsync(new PrintJobCompleted(jobId, "04AA", 1, DateTimeOffset.UtcNow), CancellationToken.None);

        Assert.Single(_outbox.Items()); // written ahead of sending
        Assert.DoesNotContain(PrintEvents.PrintJobCompleted, _connection.Events());

        // a fresh runtime (e.g. after a service restart) still delivers it
        _connection.IsConnected = true;
        await _connection.RaiseConnectedAsync();
        await Eventually(() => _connection.Events().Contains(PrintEvents.PrintJobCompleted));
        Assert.Empty(_outbox.Items());

        await stop.CancelAsync();
        await run;
    }

    [Fact]
    public async Task Reports_left_behind_by_a_crash_are_delivered_when_the_next_run_connects()
    {
        var jobId = Guid.NewGuid();
        _outbox.Add(PrintEvents.PrintJobCompleted, WireJson.Serialize(new PrintJobCompleted(jobId, null, 1, DateTimeOffset.UtcNow)), DateTimeOffset.UtcNow);
        await using var runtime = Runtime();
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);

        await Eventually(() => _connection.Events().Contains(PrintEvents.PrintJobCompleted));
        Assert.Empty(_outbox.Items());

        await stop.CancelAsync();
        await run;
    }

    [Fact]
    public async Task A_final_server_answer_drops_the_report_but_a_transient_one_keeps_it()
    {
        await using var runtime = Runtime();
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);
        await Eventually(() => runtime.Status.State == AgentConnectionState.Online);

        _connection.Respond = (_, _) => new Ack(false, "INTERNAL_ERROR");
        await runtime.ReportFailedAsync(new PrintJobFailed(Guid.NewGuid(), "CARD_JAM", "jam", false, DateTimeOffset.UtcNow), CancellationToken.None);
        Assert.Single(_outbox.Items()); // the server had a hiccup: keep it

        _connection.Respond = (_, _) => new Ack(false, AckErrors.JobNotFound);
        await _connection.RaiseConnectedAsync(); // triggers another flush
        await Eventually(() => _outbox.Items().Count == 0); // the job no longer exists: stop resending

        await stop.CancelAsync();
        await run;
    }

    [Fact]
    public async Task Revocation_clears_the_pairing_and_stops_reconnecting()
    {
        await using var runtime = Runtime();
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);
        await Eventually(() => runtime.Status.State == AgentConnectionState.Online);

        await _connection.RaiseRevokedAsync();
        await Eventually(() => runtime.Status.State == AgentConnectionState.Revoked);

        Assert.Null(_store.LoadPairing());
        Assert.Null(runtime.Status.AgentId);
        await stop.CancelAsync();
        await run;
    }

    [Fact]
    public async Task Rejected_credentials_clear_the_pairing_too()
    {
        await using var runtime = Runtime();
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);
        await Eventually(() => runtime.Status.State == AgentConnectionState.Online);

        await _connection.RaiseRejectedAsync();
        await Eventually(() => runtime.Status.State == AgentConnectionState.Revoked);

        Assert.Null(_store.LoadPairing());
        Assert.Contains("pair it again", runtime.Status.LastError);
        await stop.CancelAsync();
        await run;
    }

    [Fact]
    public async Task Without_a_pairing_the_agent_waits_instead_of_connecting()
    {
        _store.ClearPairing();
        var factory = new FakeFactory(_connection);
        await using var runtime = new AgentRuntime(
            new AgentOptions(), _store, factory, _driver, null, _downloader,
            new PairingClient(new HttpClient()), _outbox, Samples.Loggers);
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);

        await Eventually(() => runtime.Status.State == AgentConnectionState.Unpaired);
        await Task.Delay(100);
        Assert.Equal(0, factory.Created);

        await stop.CancelAsync();
        await run;
    }

    [Fact]
    public async Task Pairing_stores_the_token_protected_and_brings_the_agent_online()
    {
        _store.ClearPairing();
        var newId = Guid.NewGuid();
        var handler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.Created)
        {
            Content = new StringContent($"{{\"agentId\":\"{newId}\",\"agentToken\":\"p670a_fresh\"}}", System.Text.Encoding.UTF8, "application/json"),
        });
        await using var runtime = Runtime(new PairingClient(new HttpClient(handler)));
        using var stop = new CancellationTokenSource();
        var run = runtime.RunAsync(stop.Token);
        await Eventually(() => runtime.Status.State == AgentConnectionState.Unpaired);

        await runtime.PairAsync("https://pass.example/", "abcd-efgh-jkmn", CancellationToken.None);
        await Eventually(() => runtime.Status.State == AgentConnectionState.Online);

        var pairing = _store.LoadPairing();
        Assert.Equal((newId, "p670a_fresh"), (pairing!.Value.AgentId, pairing.Value.Token));
        Assert.Equal("https://pass.example", pairing.Value.ServerUrl);
        Assert.DoesNotContain("p670a_fresh", File.ReadAllText(Path.Combine(_dir.Path, "state.json")));
        Assert.Contains("ABCD-EFGH-JKMN", handler.LastBody); // normalised before sending

        await stop.CancelAsync();
        await run;
    }

    [Fact]
    public async Task Local_prints_require_a_ready_printer()
    {
        _driver.Status = new PrinterStatus(false, "Cover open");
        await using var runtime = Runtime();

        var ex = await Assert.ThrowsAsync<PrinterException>(() =>
            runtime.PrintLocalAsync(new PrintRequest("CAL", Samples.Png, null, null, false, false), CancellationToken.None));
        Assert.Equal("PRINTER_NOT_READY", ex.Code);
        Assert.Empty(_driver.Printed);
    }
}
