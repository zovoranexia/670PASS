using Pass670.PrintAgent.Ipc;
using Pass670.PrintAgent.Pairing;

namespace Pass670.PrintAgent.Service;

/// <summary>
/// Command line for headless set-up (no tray needed): <c>pair --server https://… --code XXXX-XXXX-XXXX</c>,
/// <c>unpair</c>, <c>status</c>. Commands go through the running service's control pipe so it reconnects
/// immediately; if the service is not running the pairing is written straight to the state store and
/// picked up when the service starts.
/// </summary>
internal static class Cli
{
    private static readonly string[] Commands = ["pair", "unpair", "status", "help", "--help", "-h", "/?"];

    public static bool IsCommand(string[] args) => args.Length > 0 && Commands.Contains(args[0], StringComparer.OrdinalIgnoreCase);

    public static async Task<int> RunAsync(string[] args, IServiceProvider services)
    {
        var command = args[0].ToLowerInvariant();
        return command switch
        {
            "pair" => await PairAsync(args, services).ConfigureAwait(false),
            "unpair" => await UnpairAsync(services).ConfigureAwait(false),
            "status" => await StatusAsync().ConfigureAwait(false),
            _ => Usage(),
        };
    }

    private static async Task<int> PairAsync(string[] args, IServiceProvider services)
    {
        var server = Option(args, "--server");
        var code = Option(args, "--code");
        if (server is null || code is null) return Usage();

        var viaService = await IpcClient.SendAsync(new IpcRequest(IpcCommands.Pair, server, code), TimeSpan.FromSeconds(45)).ConfigureAwait(false);
        if (viaService.Ok) return Done($"Paired. The agent is {viaService.Status?.State}.");
        if (viaService.Error == IpcCommandHandler.AdminRequired) return Fail("Run this command from an elevated (administrator) prompt.");
        if (viaService.Error != IpcClient.ServiceUnavailable) return Fail(viaService.Error);

        try
        {
            var runtime = services.GetRequiredService<AgentRuntime>();
            await runtime.PairAsync(server, code, CancellationToken.None).ConfigureAwait(false);
            return Done("Paired. Start the 670PASS Print Agent service to bring it online.");
        }
        catch (PairingException ex)
        {
            return Fail(ex.Message);
        }
    }

    private static async Task<int> UnpairAsync(IServiceProvider services)
    {
        var response = await IpcClient.SendAsync(new IpcRequest(IpcCommands.Unpair), TimeSpan.FromSeconds(15)).ConfigureAwait(false);
        if (response.Ok) return Done("Pairing removed.");
        if (response.Error == IpcCommandHandler.AdminRequired) return Fail("Run this command from an elevated (administrator) prompt.");
        if (response.Error != IpcClient.ServiceUnavailable) return Fail(response.Error);

        await services.GetRequiredService<AgentRuntime>().UnpairAsync().ConfigureAwait(false);
        return Done("Pairing removed.");
    }

    private static async Task<int> StatusAsync()
    {
        var response = await IpcClient.SendAsync(new IpcRequest(IpcCommands.Status), TimeSpan.FromSeconds(10)).ConfigureAwait(false);
        if (response.Status is not { } s)
            return Fail(response.Error == IpcClient.ServiceUnavailable ? "The 670PASS Print Agent service is not running." : response.Error);

        Console.WriteLine($"State:    {s.State}");
        Console.WriteLine($"Server:   {s.ServerUrl ?? "-"}");
        Console.WriteLine($"Agent id: {s.AgentId?.ToString() ?? "-"}");
        Console.WriteLine($"Driver:   {s.DriverName} ({s.PrinterModel ?? "?"})");
        Console.WriteLine($"Printer:  {(s.PrinterReady ? "ready" : "NOT ready")} {s.PrinterMessage}");
        Console.WriteLine($"Jobs:     {s.PendingJobs} pending");
        if (s.LastError is not null) Console.WriteLine($"Last error: {s.LastError}");
        return 0;
    }

    private static string? Option(string[] args, string name)
    {
        var index = Array.FindIndex(args, a => string.Equals(a, name, StringComparison.OrdinalIgnoreCase));
        return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
    }

    private static int Done(string message)
    {
        Console.WriteLine(message);
        return 0;
    }

    private static int Fail(string? message)
    {
        Console.Error.WriteLine(message ?? "Failed.");
        return 1;
    }

    private static int Usage()
    {
        Console.WriteLine("""
            670PASS Print Agent

              Pass670.PrintAgent.Service.exe                       run (as a Windows service or in a console)
              Pass670.PrintAgent.Service.exe pair --server <url> --code <XXXX-XXXX-XXXX>
              Pass670.PrintAgent.Service.exe unpair
              Pass670.PrintAgent.Service.exe status
            """);
        return 2;
    }
}
