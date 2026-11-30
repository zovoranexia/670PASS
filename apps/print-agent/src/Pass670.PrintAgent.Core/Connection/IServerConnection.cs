using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Connection;

/// <summary>The agent's live link to the 670PASS server (a Socket.IO connection in production).</summary>
public interface IServerConnection : IAsyncDisposable
{
    bool IsConnected { get; }

    /// <summary>Raised after every successful (re)connection — the cue to send AGENT_HELLO.</summary>
    event Func<Task>? Connected;

    event Func<string?, Task>? Disconnected;

    /// <summary>The server refused the credentials (revoked / re-paired agent). Reconnecting is pointless.</summary>
    event Func<string, Task>? Rejected;

    event Func<PrintJobDispatched, Task>? JobDispatched;

    event Func<Guid, Task>? JobCancelled;

    /// <summary>AGENT_REVOKED: an administrator removed this agent.</summary>
    event Func<Task>? Revoked;

    Task ConnectAsync(CancellationToken ct);

    /// <summary>Emits an event and waits for the server's acknowledgement (throws on timeout / no connection).</summary>
    Task<Ack> EmitAsync(string eventName, object payload, TimeSpan timeout, CancellationToken ct);

    Task DisconnectAsync();
}

public interface IServerConnectionFactory
{
    IServerConnection Create(Uri server, Guid agentId, string token);
}
