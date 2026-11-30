using System.IO.Pipes;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Extensions.Logging;
using Pass670.PrintAgent.Ipc;

namespace Pass670.PrintAgent.Windows;

/// <summary>
/// Local control channel for the tray app. Every interactive user may connect (status is harmless), but
/// the caller's token is inspected with <c>RunAsClient</c> and only administrators may pair, unpair,
/// calibrate or test print. Remote clients are rejected outright.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class PipeServer(IpcCommandHandler handler, ILogger<PipeServer> logger)
{
    public async Task RunAsync(CancellationToken stop)
    {
        while (!stop.IsCancellationRequested)
        {
            NamedPipeServerStream pipe;
            try
            {
                pipe = Create();
            }
            catch (IOException ex)
            {
                logger.LogError("Cannot open the control pipe: {Message}", ex.Message);
                await Task.Delay(TimeSpan.FromSeconds(5), stop).ConfigureAwait(false);
                continue;
            }

            try
            {
                await pipe.WaitForConnectionAsync(stop).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                await pipe.DisposeAsync().ConfigureAwait(false);
                return;
            }

            _ = Task.Run(() => ServeAsync(pipe, stop), CancellationToken.None);
        }
    }

    private static NamedPipeServerStream Create()
    {
        var security = new PipeSecurity();
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null), PipeAccessRights.ReadWrite, AccessControlType.Allow));
        security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
        return NamedPipeServerStreamAcl.Create(
            IpcProtocol.PipeName,
            PipeDirection.InOut,
            NamedPipeServerStream.MaxAllowedServerInstances,
            PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous,
            4096,
            4096,
            security);
    }

    private async Task ServeAsync(NamedPipeServerStream pipe, CancellationToken stop)
    {
        await using (pipe.ConfigureAwait(false))
        {
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
                timeout.CancelAfter(TimeSpan.FromMinutes(2)); // a test print can take a while
                var request = await IpcProtocol.ReadAsync<IpcRequest>(pipe, timeout.Token).ConfigureAwait(false);
                if (request is null) return;

                var admin = false;
                pipe.RunAsClient(() =>
                {
                    using var identity = WindowsIdentity.GetCurrent();
                    admin = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
                });
                var response = await handler.HandleAsync(request, admin, timeout.Token).ConfigureAwait(false);
                await IpcProtocol.WriteAsync(pipe, response, timeout.Token).ConfigureAwait(false);
                pipe.WaitForPipeDrain();
            }
            catch (Exception ex) when (ex is IOException or OperationCanceledException or System.Text.Json.JsonException or ObjectDisposedException)
            {
                logger.LogDebug("Control connection ended: {Message}", ex.Message);
            }
        }
    }
}
