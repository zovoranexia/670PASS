namespace Pass670.PrintAgent.Printing;

/// <summary>
/// Extension point for the card-printer vendors' proprietary SDKs (HID Fargo Workbench SDK, Evolis
/// Premium SDK, Zebra Link-OS / ZXP SDK). Those SDKs are licensed per vendor and cannot be shipped with
/// 670PASS, so the agent defines this small contract and loads an implementation from a plug-in
/// assembly named <c>Pass670.PrintAgent.Vendor.*.dll</c> placed next to the service executable.
/// Everything the generic Windows spooler driver can already do (colour, duplex, calibration) does
/// not need an SDK — only the UV panel and chip encoding do.
/// </summary>
public interface IVendorSdk
{
    /// <summary>Matches <c>Agent:Driver</c>: <c>HidFargo</c>, <c>Evolis</c> or <c>Zebra</c>.</summary>
    string Vendor { get; }

    /// <summary>True when <see cref="PrintUvPanelAsync"/> is implemented (UV / fluorescent panel ribbon).</summary>
    bool SupportsUv { get; }

    /// <summary>True when <see cref="EncodeChipAsync"/> is implemented (in-printer smart-card encoder).</summary>
    bool SupportsRfid { get; }

    /// <summary>Printer health from the vendor's own channel (ribbon, cards, cover). Null = use the spooler status.</summary>
    Task<PrinterStatus?> GetStatusAsync(string printerName, CancellationToken ct);

    /// <summary>Prints the single-ink UV artwork (300 DPI PNG, black = UV ink) on the card that was just printed.</summary>
    Task PrintUvPanelAsync(string printerName, string serialNo, byte[] uvPng, CancellationToken ct);

    /// <summary>Reads (or writes the serial and reads) the chip of the card in the encoder; returns the hex UID.</summary>
    Task<string?> EncodeChipAsync(string printerName, string serialNo, CancellationToken ct);
}
