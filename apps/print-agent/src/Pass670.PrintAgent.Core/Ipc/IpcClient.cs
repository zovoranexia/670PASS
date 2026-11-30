using System.IO.Pipes;

namespace Pass670.PrintAgent.Ipc;

/// <summary>Talks to the service's control pipe (used by the tray app and by the service's own CLI).</summary>
public static class IpcClient
{
    /// <summary>The service is not running (or the pipe is not reachable).</summary>
    public const string ServiceUnavailable = "SERVICE_UNAVAILABLE";

    public static async Task<IpcResponse> SendAsync(IpcRequest request, TimeSpan timeout, CancellationToken ct = default)
    {
        await using var pipe = new NamedPipeClientStream(".", IpcProtocol.PipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
        try
        {
            await pipe.ConnectAsync(2000, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is TimeoutException or IOException or UnauthorizedAccessException)
        {
            return new IpcResponse(false, ServiceUnavailable);
        }

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(timeout);
        try
        {
            await IpcProtocol.WriteAsync(pipe, request, cts.Token).ConfigureAwait(false);
            return await IpcProtocol.ReadAsync<IpcResponse>(pipe, cts.Token).ConfigureAwait(false)
                ?? new IpcResponse(false, "The service did not answer.");
        }
        catch (Exception ex) when (ex is IOException or System.Text.Json.JsonException || (ex is OperationCanceledException && !ct.IsCancellationRequested))
        {
            return new IpcResponse(false, ex is OperationCanceledException ? "The service did not answer in time." : ex.Message);
        }
    }
}
