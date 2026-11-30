using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Connection;
using Pass670.PrintAgent.Ipc;
using Pass670.PrintAgent.Jobs;
using Pass670.PrintAgent.Pairing;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.State;
using Pass670.PrintAgent.Windows;

namespace Pass670.PrintAgent.Service;

internal static class AgentServices
{
    public static IServiceCollection AddPrintAgent(this IServiceCollection services, AgentOptions options)
    {
        var dataDirectory = string.IsNullOrWhiteSpace(options.DataDirectory) ? AgentStateStore.DefaultDirectory() : options.DataDirectory;
        services.AddSingleton(options);
        services.AddSingleton(_ => new AgentStateStore(dataDirectory, new DpapiSecretProtector()));
        services.AddSingleton<ICardPrinterDriver>(sp =>
            PrinterDriverFactory.Create(options, sp.GetRequiredService<AgentStateStore>(), sp.GetRequiredService<ILoggerFactory>()));
        services.AddSingleton<IServerConnectionFactory>(sp =>
            new SocketIoConnectionFactory(sp.GetRequiredService<ILoggerFactory>(), options.CertificateSha256Pin));
        services.AddSingleton(_ => new PairingClient(PinnedHttp.CreateClient(options.CertificateSha256Pin, TimeSpan.FromSeconds(30))));
        services.AddSingleton<IAssetDownloader>(_ => new HttpAssetDownloader(PinnedHttp.CreateClient(options.CertificateSha256Pin, TimeSpan.FromMinutes(2))));
        services.AddSingleton(sp => new Outbox(sp.GetRequiredService<AgentStateStore>()));
        services.AddSingleton(sp => new AgentRuntime(
            options,
            sp.GetRequiredService<AgentStateStore>(),
            sp.GetRequiredService<IServerConnectionFactory>(),
            sp.GetRequiredService<ICardPrinterDriver>(),
            options.Pcsc.Enabled ? new PcscRfidReader(options.Pcsc, sp.GetRequiredService<ILogger<PcscRfidReader>>()) : null,
            sp.GetRequiredService<IAssetDownloader>(),
            sp.GetRequiredService<PairingClient>(),
            sp.GetRequiredService<Outbox>(),
            sp.GetRequiredService<ILoggerFactory>()));
        services.AddSingleton(sp =>
        {
            var runtime = sp.GetRequiredService<AgentRuntime>();
            return new IpcCommandHandler(
                runtime,
                sp.GetRequiredService<AgentStateStore>(),
                ct => runtime.PrintLocalAsync(new PrintRequest("CALIBRATION", CalibrationCard.Render(), null, null, false, false), ct));
        });
        services.AddSingleton<PipeServer>();
        services.AddHostedService<AgentWorker>();
        return services;
    }
}
