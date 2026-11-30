using Pass670.PrintAgent.Windows;

namespace Pass670.PrintAgent.Service;

/// <summary>Hosts the agent runtime and the tray control pipe for the lifetime of the Windows service.</summary>
internal sealed class AgentWorker(AgentRuntime runtime, PipeServer pipe, ILogger<AgentWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        logger.LogInformation("670PASS Print Agent {Version} started ({Driver})", AgentRuntime.Version, runtime.Status.DriverName);
        try
        {
            await Task.WhenAll(runtime.RunAsync(stoppingToken), pipe.RunAsync(stoppingToken)).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // service stopping
        }

        logger.LogInformation("670PASS Print Agent stopped");
    }
}
