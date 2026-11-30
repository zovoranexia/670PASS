using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Pairing;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.State;

namespace Pass670.PrintAgent.Ipc;

/// <summary>
/// Executes tray commands. Reading status and calibration is open to every local user; anything that
/// changes the agent (pair, unpair, calibration, test print) needs an administrator — the pipe server
/// works out who the caller is and passes <c>isAdministrator</c>.
/// </summary>
public sealed class IpcCommandHandler(
    AgentRuntime runtime,
    AgentStateStore store,
    Func<CancellationToken, Task> testPrint)
{
    public const string AdminRequired = "ADMIN_REQUIRED";

    public async Task<IpcResponse> HandleAsync(IpcRequest request, bool isAdministrator, CancellationToken ct)
    {
        try
        {
            switch (request.Command)
            {
                case IpcCommands.Status:
                    return new IpcResponse(true, Status: runtime.Status);

                case IpcCommands.GetCalibration:
                    return new IpcResponse(true, Calibration: store.LoadCalibration());
            }

            if (!isAdministrator) return new IpcResponse(false, AdminRequired);

            switch (request.Command)
            {
                case IpcCommands.Pair:
                    if (string.IsNullOrWhiteSpace(request.ServerUrl) || string.IsNullOrWhiteSpace(request.PairingCode))
                        return new IpcResponse(false, "The server address and the pairing code are required.");
                    await runtime.PairAsync(request.ServerUrl, request.PairingCode, ct).ConfigureAwait(false);
                    return new IpcResponse(true, Status: runtime.Status);

                case IpcCommands.Unpair:
                    await runtime.UnpairAsync().ConfigureAwait(false);
                    return new IpcResponse(true, Status: runtime.Status);

                case IpcCommands.SetCalibration:
                    if (request.Calibration is null) return new IpcResponse(false, "Calibration values are missing.");
                    store.SaveCalibration(request.Calibration);
                    return new IpcResponse(true, Calibration: store.LoadCalibration());

                case IpcCommands.TestPrint:
                    await testPrint(ct).ConfigureAwait(false);
                    return new IpcResponse(true);

                default:
                    return new IpcResponse(false, $"Unknown command '{request.Command}'.");
            }
        }
        catch (PairingException ex)
        {
            return new IpcResponse(false, ex.Message);
        }
        catch (PrinterException ex)
        {
            return new IpcResponse(false, ex.Message);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            return new IpcResponse(false, ex.Message);
        }
    }
}
