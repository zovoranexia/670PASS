using System.Reflection;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Connection;
using Pass670.PrintAgent.Jobs;
using Pass670.PrintAgent.Pairing;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.Protocol;
using Pass670.PrintAgent.State;

namespace Pass670.PrintAgent;

public enum AgentConnectionState
{
    Unpaired,
    Connecting,
    Online,
    Offline,
    /// <summary>The server removed this agent (revoked or re-paired): pairing was cleared.</summary>
    Revoked,
}

/// <summary>What the tray app shows. Contains no secrets.</summary>
public sealed record AgentStatus(
    AgentConnectionState State,
    string? ServerUrl,
    Guid? AgentId,
    string DriverName,
    string? PrinterModel,
    bool PrinterReady,
    string? PrinterMessage,
    int PendingJobs,
    string? CurrentStage,
    string? LastError,
    DateTimeOffset? LastJobAt,
    string Version);

/// <summary>
/// The agent's brain: keeps the server connection alive, answers with hello/heartbeats, feeds
/// dispatched jobs to the <see cref="PrintJobProcessor"/> and guarantees that terminal job reports
/// reach the server (durable outbox). Platform neutral — drivers and the connection are injected.
/// </summary>
public sealed class AgentRuntime : IJobReporter, IAsyncDisposable
{
    public static readonly string Version =
        typeof(AgentRuntime).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0] ?? "1.0.0";

    private static readonly TimeSpan AckTimeout = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan[] Backoff = [TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(30)];

    private readonly AgentOptions _options;
    private readonly AgentStateStore _store;
    private readonly IServerConnectionFactory _factory;
    private readonly ICardPrinterDriver _driver;
    private readonly PairingClient _pairing;
    private readonly Outbox _outbox;
    private readonly ILogger<AgentRuntime> _logger;
    private readonly TimeProvider _time;
    private readonly SemaphoreSlim _wake = new(0);
    private readonly SemaphoreSlim _flushGate = new(1, 1);
    private IServerConnection? _connection;
    private AgentConnectionState _state = AgentConnectionState.Unpaired;
    private (string ServerUrl, Guid AgentId)? _identity;
    private PrinterStatus _printer = new(false, "Not checked yet");
    private string? _lastError;
    private DateTimeOffset? _lastJobAt;

    public AgentRuntime(
        AgentOptions options,
        AgentStateStore store,
        IServerConnectionFactory factory,
        ICardPrinterDriver driver,
        IRfidReader? rfid,
        IAssetDownloader downloader,
        PairingClient pairing,
        Outbox outbox,
        ILoggerFactory loggers,
        TimeProvider? time = null)
    {
        _options = options;
        _store = store;
        _factory = factory;
        _driver = driver;
        _pairing = pairing;
        _outbox = outbox;
        _time = time ?? TimeProvider.System;
        _logger = loggers.CreateLogger<AgentRuntime>();
        Processor = new PrintJobProcessor(driver, rfid, downloader, this, loggers.CreateLogger<PrintJobProcessor>(), _time);
    }

    public PrintJobProcessor Processor { get; }

    public event Action<AgentStatus>? StatusChanged;

    public AgentStatus Status => new(
        _state,
        _identity?.ServerUrl,
        _identity?.AgentId,
        _driver.Name,
        _driver.PrinterModel,
        _printer.Ready,
        _printer.Message,
        Processor.Pending,
        Processor.Snapshot().FirstOrDefault()?.Stage,
        _lastError,
        _lastJobAt,
        Version);

    private void SetState(AgentConnectionState state, string? error = null)
    {
        _state = state;
        if (error is not null) _lastError = error;
        StatusChanged?.Invoke(Status);
    }

    // ───────────────────────── pairing ─────────────────────────

    /// <summary>Pairs with the server using the one-time code and (re)starts the connection loop.</summary>
    public async Task PairAsync(string serverUrl, string code, CancellationToken ct)
    {
        var machine = Environment.MachineName;
        var response = await _pairing.PairAsync(
            serverUrl,
            new PairRequest(code, machine, Version, _driver.PrinterModel, _driver.Capabilities),
            ct).ConfigureAwait(false);
        _store.SavePairing(PairingClient.ParseServerUrl(serverUrl).GetLeftPart(UriPartial.Authority), response.AgentId, response.AgentToken);
        _lastError = null;
        await DropConnectionAsync().ConfigureAwait(false);
        _wake.Release();
    }

    public async Task UnpairAsync()
    {
        _store.ClearPairing();
        _identity = null;
        await DropConnectionAsync().ConfigureAwait(false);
        SetState(AgentConnectionState.Unpaired);
    }

    private async Task DropConnectionAsync()
    {
        var connection = Interlocked.Exchange(ref _connection, null);
        if (connection is null) return;
        try
        {
            await connection.DisconnectAsync().ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Disconnect failed");
        }

        await connection.DisposeAsync().ConfigureAwait(false);
    }

    // ───────────────────────── main loop ─────────────────────────

    public async Task RunAsync(CancellationToken stop)
    {
        var processing = Processor.RunAsync(stop);
        var attempt = 0;
        try
        {
            while (!stop.IsCancellationRequested)
            {
                var pairing = _store.LoadPairing();
                if (pairing is null)
                {
                    _identity = null;
                    if (_state != AgentConnectionState.Revoked) SetState(AgentConnectionState.Unpaired);
                    await WaitAsync(_wake, stop).ConfigureAwait(false); // until PairAsync
                    continue;
                }

                var (serverUrl, agentId, token) = pairing.Value;
                _identity = (serverUrl, agentId);
                SetState(AgentConnectionState.Connecting);
                var ended = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                var connection = _factory.Create(new Uri(serverUrl), agentId, token);
                Wire(connection, ended);
                _connection = connection;

                try
                {
                    await connection.ConnectAsync(stop).ConfigureAwait(false);
                    attempt = 0;
                    await HeartbeatUntilAsync(connection, ended.Task, stop).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (stop.IsCancellationRequested)
                {
                    break;
                }
                catch (Exception ex)
                {
                    _logger.LogWarning("Could not connect to {Server}: {Message}", serverUrl, ex.Message);
                    SetState(AgentConnectionState.Offline, ex.Message);
                    var delay = Backoff[Math.Min(attempt++, Backoff.Length - 1)];
                    await DropConnectionAsync().ConfigureAwait(false);
                    await Task.Delay(delay, _time, stop).ConfigureAwait(false);
                    continue;
                }

                if (ReferenceEquals(_connection, connection)) await DropConnectionAsync().ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested)
        {
            // normal shutdown
        }
        finally
        {
            await DropConnectionAsync().ConfigureAwait(false);
            try
            {
                await processing.ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                // processor stopped with us
            }
        }
    }

    private static async Task WaitAsync(SemaphoreSlim signal, CancellationToken ct) =>
        await signal.WaitAsync(ct).ConfigureAwait(false);

    private void Wire(IServerConnection connection, TaskCompletionSource ended)
    {
        connection.Connected += async () =>
        {
            SetState(AgentConnectionState.Online);
            await SendHelloAsync(connection).ConfigureAwait(false);
            await FlushOutboxAsync().ConfigureAwait(false);
        };
        connection.Disconnected += _ =>
        {
            if (_state != AgentConnectionState.Revoked) SetState(AgentConnectionState.Offline);
            return Task.CompletedTask;
        };
        connection.JobDispatched += job =>
        {
            if (Processor.Enqueue(job)) _logger.LogInformation("Received job {Job} for card {Serial}", job.JobId, job.CardSerialNo);
            StatusChanged?.Invoke(Status);
            return Task.CompletedTask;
        };
        connection.JobCancelled += jobId =>
        {
            Processor.Cancel(jobId);
            return Task.CompletedTask;
        };
        connection.Revoked += () =>
        {
            _logger.LogWarning("This agent was revoked by an administrator; pairing removed");
            return EndAsync(AgentConnectionState.Revoked, "Revoked by an administrator", ended);
        };
        connection.Rejected += reason =>
        {
            _logger.LogWarning("The server rejected our credentials ({Reason}); re-pairing is required", reason);
            return EndAsync(AgentConnectionState.Revoked, "The server no longer accepts this agent — pair it again", ended);
        };
    }

    private Task EndAsync(AgentConnectionState state, string reason, TaskCompletionSource ended)
    {
        _store.ClearPairing();
        _identity = null;
        SetState(state, reason);
        ended.TrySetResult();
        return Task.CompletedTask;
    }

    private async Task SendHelloAsync(IServerConnection connection)
    {
        try
        {
            _printer = await _driver.GetStatusAsync(CancellationToken.None).ConfigureAwait(false);
            var hello = new AgentHello(Environment.MachineName, Version, _driver.PrinterModel, _driver.Capabilities, Processor.ActiveJobIds);
            var ack = await connection.EmitAsync(PrintEvents.AgentHello, hello, AckTimeout, CancellationToken.None).ConfigureAwait(false);
            if (!ack.Ok) _logger.LogWarning("Server did not accept hello: {Error}", ack.Error);
        }
        catch (Exception ex)
        {
            _logger.LogWarning("Hello failed: {Message}", ex.Message);
        }
    }

    private async Task HeartbeatUntilAsync(IServerConnection connection, Task ended, CancellationToken stop)
    {
        var interval = TimeSpan.FromSeconds(Math.Clamp(_options.HeartbeatSeconds, 5, 120));
        while (!stop.IsCancellationRequested && !ended.IsCompleted)
        {
            var tick = Task.Delay(interval, _time, stop);
            if (await Task.WhenAny(tick, ended).ConfigureAwait(false) == ended) return;
            if (!connection.IsConnected) continue;
            try
            {
                _printer = await _driver.GetStatusAsync(stop).ConfigureAwait(false);
                var heartbeat = new AgentHeartbeat(_printer.Ready, Truncate(_printer.Message, 120), _printer.RibbonRemainingPercent, _printer.CardsRemaining);
                await connection.EmitAsync(PrintEvents.AgentHeartbeat, heartbeat, AckTimeout, stop).ConfigureAwait(false);
                StatusChanged?.Invoke(Status);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogDebug("Heartbeat failed: {Message}", ex.Message);
            }
        }
    }

    private static string? Truncate(string? value, int max) => value is { Length: > 0 } && value.Length > max ? value[..max] : value;

    // ───────────────────────── reporting (IJobReporter) ─────────────────────────

    public async Task<bool> ReportStartedAsync(Guid jobId, CancellationToken ct)
    {
        var connection = _connection;
        if (connection is not { IsConnected: true }) return true; // offline: print anyway, report on completion
        try
        {
            var ack = await connection.EmitAsync(PrintEvents.PrintJobStarted, new PrintJobStarted(jobId), AckTimeout, ct).ConfigureAwait(false);
            return ack.Ok || !AckErrors.IsFinal(ack.Error);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return true; // a missed STARTED is repaired by COMPLETED
        }
    }

    public Task ReportCompletedAsync(PrintJobCompleted completed, CancellationToken ct)
    {
        _lastJobAt = _time.GetUtcNow();
        _lastError = null;
        return SendFinalAsync(PrintEvents.PrintJobCompleted, WireJson.Serialize(completed));
    }

    public Task ReportFailedAsync(PrintJobFailed failed, CancellationToken ct)
    {
        _lastJobAt = _time.GetUtcNow();
        _lastError = $"{failed.ErrorCode}: {failed.ErrorMessage}";
        return SendFinalAsync(PrintEvents.PrintJobFailed, WireJson.Serialize(failed));
    }

    /// <summary>Write-ahead: persisted first, removed only after the server acknowledged it.</summary>
    private async Task SendFinalAsync(string eventName, string payloadJson)
    {
        _outbox.Add(eventName, payloadJson, _time.GetUtcNow());
        StatusChanged?.Invoke(Status);
        await FlushOutboxAsync().ConfigureAwait(false);
    }

    private async Task FlushOutboxAsync()
    {
        await _flushGate.WaitAsync().ConfigureAwait(false);
        try
        {
            foreach (var item in _outbox.Items())
            {
                var connection = _connection;
                if (connection is not { IsConnected: true }) return; // stays queued for the next connection
                try
                {
                    using var doc = JsonDocument.Parse(item.PayloadJson);
                    var ack = await connection.EmitAsync(item.Event, doc.RootElement.Clone(), AckTimeout, CancellationToken.None).ConfigureAwait(false);
                    if (ack.Ok || AckErrors.IsFinal(ack.Error))
                    {
                        if (!ack.Ok) _logger.LogWarning("Server dropped {Event}: {Error}", item.Event, ack.Error);
                        _outbox.Remove(item);
                    }
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    _logger.LogDebug("Outbox send failed ({Message}); will retry", ex.Message);
                    return;
                }
            }
        }
        finally
        {
            _flushGate.Release();
        }
    }

    // ───────────────────────── local operations ─────────────────────────

    /// <summary>Prints something that did not come from the server (the calibration card).</summary>
    public async Task PrintLocalAsync(PrintRequest request, CancellationToken ct)
    {
        var status = await _driver.GetStatusAsync(ct).ConfigureAwait(false);
        if (!status.Ready) throw new PrinterException("PRINTER_NOT_READY", status.Message ?? "The printer is not ready.");
        await _driver.PrintAsync(request, ct).ConfigureAwait(false);
    }

    public async ValueTask DisposeAsync()
    {
        await DropConnectionAsync().ConfigureAwait(false);
        _wake.Dispose();
        _flushGate.Dispose();
    }
}
