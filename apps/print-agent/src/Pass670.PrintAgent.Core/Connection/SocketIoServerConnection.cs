using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Pass670.PrintAgent.Protocol;
using SocketIOClient;
using SocketIOClient.Common;
using SocketIOClient.Protocol.WebSocket;

namespace Pass670.PrintAgent.Connection;

/// <summary>Socket.IO v4 client for the server's <c>/agents</c> namespace.</summary>
public sealed class SocketIoServerConnection : IServerConnection
{
    private readonly SocketIOClient.SocketIO _client;
    private readonly ILogger _logger;
    private bool _stopped;

    public SocketIoServerConnection(Uri server, Guid agentId, string token, ILogger logger, string? certificateSha256Pin)
    {
        _logger = logger;
        var uri = new Uri(server, PrintEvents.AgentsNamespace);
        var options = new SocketIOOptions
        {
            Path = "/socket.io",
            Auth = new { agentId = agentId.ToString(), token },
            Reconnection = true,
            ReconnectionAttempts = int.MaxValue,
            ReconnectionDelayMax = 15_000,
            ConnectionTimeout = TimeSpan.FromSeconds(20),
            Transport = TransportProtocol.WebSocket,
            AutoUpgrade = false,
        };
        _client = new SocketIOClient.SocketIO(uri, options, services =>
        {
            services.AddSystemTextJson(WireJson.Options);
            if (!string.IsNullOrWhiteSpace(certificateSha256Pin))
            {
                services.AddSingleton(new WebSocketOptions
                {
                    RemoteCertificateValidationCallback = (_, cert, _, errors) => PinMatches(cert, certificateSha256Pin, errors),
                });
                services.AddSingleton<HttpClient>(_ => new HttpClient(new HttpClientHandler
                {
                    ServerCertificateCustomValidationCallback = (_, cert, _, errors) => PinMatches(cert, certificateSha256Pin, errors),
                }));
            }
        });

        _client.OnConnected += async (_, _) =>
        {
            _logger.LogInformation("Connected to {Server}", server);
            if (Connected is { } handler) await handler().ConfigureAwait(false);
        };
        _client.OnDisconnected += async (_, reason) =>
        {
            _logger.LogWarning("Disconnected: {Reason}", reason);
            if (Disconnected is { } handler) await handler(reason).ConfigureAwait(false);
        };
        _client.OnError += async (_, message) =>
        {
            _logger.LogWarning("Socket error: {Message}", message);
            if (message.Contains("UNAUTHORIZED", StringComparison.OrdinalIgnoreCase) && Rejected is { } handler)
            {
                _stopped = true;
                await handler(message).ConfigureAwait(false);
            }
        };

        _client.On(PrintEvents.PrintJobDispatched, async ctx =>
        {
            var job = ctx.GetValue<PrintJobDispatched>(0);
            if (job is not null && JobDispatched is { } handler) await handler(job).ConfigureAwait(false);
        });
        _client.On(PrintEvents.PrintJobCancelled, async ctx =>
        {
            var cancelled = ctx.GetValue<JobCancelled>(0);
            if (cancelled is not null && JobCancelled is { } handler) await handler(cancelled.JobId).ConfigureAwait(false);
        });
        _client.On(PrintEvents.AgentRevoked, async _ =>
        {
            _stopped = true;
            if (Revoked is { } handler) await handler().ConfigureAwait(false);
        });
    }

    public bool IsConnected => _client.Connected;

    public event Func<Task>? Connected;

    public event Func<string?, Task>? Disconnected;

    public event Func<string, Task>? Rejected;

    public event Func<PrintJobDispatched, Task>? JobDispatched;

    public event Func<Guid, Task>? JobCancelled;

    public event Func<Task>? Revoked;

    public Task ConnectAsync(CancellationToken ct) => _client.ConnectAsync(ct);

    public async Task<Ack> EmitAsync(string eventName, object payload, TimeSpan timeout, CancellationToken ct)
    {
        if (!_client.Connected) throw new InvalidOperationException("Not connected to the server.");
        var tcs = new TaskCompletionSource<Ack>(TaskCreationOptions.RunContinuationsAsynchronously);
        await _client.EmitAsync(eventName, [payload], ack =>
        {
            try
            {
                var element = ack.GetValue<JsonElement>(0);
                tcs.TrySetResult(element.Deserialize<Ack>(WireJson.Options) ?? new Ack(false, "EMPTY_ACK"));
            }
            catch (Exception ex)
            {
                tcs.TrySetException(ex);
            }

            return Task.CompletedTask;
        }, ct).ConfigureAwait(false);

        using var timer = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timer.CancelAfter(timeout);
        try
        {
            return await tcs.Task.WaitAsync(timer.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new TimeoutException($"The server did not acknowledge {eventName} in time.");
        }
    }

    public async Task DisconnectAsync()
    {
        _stopped = true;
        if (_client.Connected) await _client.DisconnectAsync().ConfigureAwait(false);
    }

    public ValueTask DisposeAsync()
    {
        _ = _stopped;
        _client.Dispose();
        return ValueTask.CompletedTask;
    }

    /// <summary>
    /// Accepts the server certificate when its SHA-256 matches the configured pin. This is how a site
    /// with a private CA trusts exactly one server certificate without installing a root.
    /// </summary>
    public static bool PinMatches(X509Certificate? certificate, string pinHex, SslPolicyErrors errors)
    {
        if (errors == SslPolicyErrors.None) return true; // a normally trusted certificate is always fine
        if (certificate is null) return false;
        var pin = pinHex.Replace(":", "", StringComparison.Ordinal).Replace(" ", "", StringComparison.Ordinal);
        var actual = Convert.ToHexString(SHA256.HashData(certificate.GetRawCertData()));
        return string.Equals(actual, pin, StringComparison.OrdinalIgnoreCase);
    }
}

public sealed class SocketIoConnectionFactory(ILoggerFactory loggers, string? certificateSha256Pin) : IServerConnectionFactory
{
    public IServerConnection Create(Uri server, Guid agentId, string token) =>
        new SocketIoServerConnection(server, agentId, token, loggers.CreateLogger<SocketIoServerConnection>(), certificateSha256Pin);
}
