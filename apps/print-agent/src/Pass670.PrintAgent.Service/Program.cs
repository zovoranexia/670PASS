using Microsoft.Extensions.DependencyInjection.Extensions;
using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Service;
using Pass670.PrintAgent.State;

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddWindowsService(o => o.ServiceName = "670PASS Print Agent");

// Site overrides live outside the install folder so upgrades never overwrite them.
builder.Configuration.AddJsonFile(
    Path.Combine(AgentStateStore.DefaultDirectory(), "appsettings.local.json"), optional: true, reloadOnChange: false);

var options = builder.Configuration.GetSection(AgentOptions.Section).Get<AgentOptions>() ?? new AgentOptions();
builder.Services.AddPrintAgent(options);

if (Cli.IsCommand(args))
{
    // CLI mode: build the container but do not start the hosted worker.
    builder.Services.RemoveAll<IHostedService>();
    using var cliHost = builder.Build();
    return await Cli.RunAsync(args, cliHost.Services);
}

using var host = builder.Build();
await host.RunAsync();
return 0;
