using System.Runtime.Versioning;
using Microsoft.Extensions.Logging;
using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.State;

namespace Pass670.PrintAgent.Windows;

/// <summary>Maps <c>Agent:Driver</c> to a driver instance.</summary>
[SupportedOSPlatform("windows")]
public static class PrinterDriverFactory
{
    public static readonly string[] KnownDrivers = ["WindowsSpooler", "File", "HidFargo", "Evolis", "Zebra"];

    public static ICardPrinterDriver Create(AgentOptions options, AgentStateStore store, ILoggerFactory loggers)
    {
        var logger = loggers.CreateLogger("Printer");
        Func<CalibrationOptions> calibration = store.LoadCalibration;
        switch (options.Driver.Trim().ToLowerInvariant())
        {
            case "file":
                return new FilePrinterDriver(options.File, Path.Combine(store.Directory, "output"));
            case "windowsspooler" or "":
                return new WindowsSpoolerCardDriver(options, calibration, logger);
            case "hidfargo" or "fargo" or "hid":
                return Vendor("HidFargo");
            case "evolis":
                return Vendor("Evolis");
            case "zebra":
                return Vendor("Zebra");
            default:
                throw new InvalidOperationException(
                    $"Unknown printer driver '{options.Driver}'. Use one of: {string.Join(", ", KnownDrivers)}.");
        }

        VendorSdkCardDriver Vendor(string vendor) =>
            new(vendor, options, calibration, logger, VendorSdkLoader.Load(vendor, AppContext.BaseDirectory, logger));
    }
}
