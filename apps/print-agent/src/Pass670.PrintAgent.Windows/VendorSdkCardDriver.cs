using System.Runtime.Versioning;
using Microsoft.Extensions.Logging;
using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Windows;

/// <summary>
/// HID Fargo / Evolis / Zebra driver. Colour and duplex printing go through the vendor's Windows driver
/// exactly like <see cref="WindowsSpoolerCardDriver"/>; the vendor-specific extras (UV panel, in-printer
/// chip encoder, native status) are delegated to an <see cref="IVendorSdk"/> plug-in when one is
/// installed. Without a plug-in a job that needs UV is refused with <c>UV_NOT_SUPPORTED</c> — a card must
/// never leave the printer without the security layer the template asked for.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class VendorSdkCardDriver(
    string vendor,
    AgentOptions options,
    Func<CalibrationOptions> calibration,
    ILogger log,
    IVendorSdk? sdk)
    : WindowsSpoolerCardDriver(options, calibration, log)
{
    private readonly ILogger _log = log;

    public override string Name => vendor;

    public override AgentCapabilities Capabilities
    {
        get
        {
            var basic = base.Capabilities;
            return basic with { UvPanel = sdk?.SupportsUv ?? false, RfidEncoder = sdk?.SupportsRfid ?? false, Driver = vendor };
        }
    }

    public override async Task<PrinterStatus> GetStatusAsync(CancellationToken ct)
    {
        var spooler = await base.GetStatusAsync(ct).ConfigureAwait(false);
        if (sdk is null || !spooler.Ready) return spooler;
        try
        {
            var native = await sdk.GetStatusAsync(PrinterName, ct).ConfigureAwait(false);
            return native ?? spooler;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _log.LogWarning("{Vendor} SDK status failed: {Message}", vendor, ex.Message);
            return spooler;
        }
    }

    protected override async Task PrintUvPanelAsync(PrintRequest request, CancellationToken ct)
    {
        if (sdk is not { SupportsUv: true }) { await base.PrintUvPanelAsync(request, ct).ConfigureAwait(false); return; }
        try
        {
            await sdk.PrintUvPanelAsync(PrinterName, request.SerialNo, request.Uv!, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not (OperationCanceledException or PrinterException))
        {
            throw new PrinterException("UV_PRINT_FAILED", ex.Message);
        }
    }

    protected override async Task<string?> EncodeRfidAsync(PrintRequest request, CancellationToken ct)
    {
        if (sdk is not { SupportsRfid: true }) return null;
        try
        {
            return await sdk.EncodeChipAsync(PrinterName, request.SerialNo, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not (OperationCanceledException or PrinterException))
        {
            // The card is already printed: do not fail the job and risk a duplicate. The processor falls
            // back to the PC/SC reader and, failing that, reports the card without a UID.
            _log.LogWarning("{Vendor} chip encoding failed: {Message}", vendor, ex.Message);
            return null;
        }
    }
}
