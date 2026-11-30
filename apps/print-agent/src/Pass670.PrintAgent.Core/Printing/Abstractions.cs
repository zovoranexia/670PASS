using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Printing;

/// <summary>CR80 (ISO/IEC 7810 ID-1) constants — the same numbers as CR80 in @670pass/shared.</summary>
public static class Cr80
{
    public const double WidthMm = 85.6;
    public const double HeightMm = 53.98;
    public const int Dpi = 300;
    public const int WidthPx = 1011;
    public const int HeightPx = 638;
    public const double MmPerInch = 25.4;

    public static double PxToMm(double px, double dpi = Dpi) => px / dpi * MmPerInch;

    public static int MmToPx(double mm, double dpi = Dpi) => (int)Math.Round(mm / MmPerInch * dpi);
}

public sealed record PrinterStatus(
    bool Ready,
    string? Message = null,
    double? RibbonRemainingPercent = null,
    int? CardsRemaining = null);

/// <summary>
/// One card. <see cref="Front"/>/<see cref="Back"/>/<see cref="Uv"/> are 300 DPI PNG bytes owned by
/// the job pipeline (wiped after printing) — drivers must not keep references to them.
/// </summary>
public sealed record PrintRequest(
    string SerialNo,
    byte[] Front,
    byte[]? Back,
    byte[]? Uv,
    bool Duplex,
    bool EncodeRfid);

/// <summary>A driver that encodes the chip while printing returns the UID here.</summary>
public sealed record PrintResult(string? RfidUid = null);

/// <summary>Raised by drivers; <see cref="Retryable"/> tells the server whether to try again.</summary>
public sealed class PrinterException(string code, string message, bool retryable = true) : Exception(message)
{
    public string Code { get; } = code;

    public bool Retryable { get; } = retryable;
}

/// <summary>Hardware abstraction layer: the rest of the agent never talks to a printer directly.</summary>
public interface ICardPrinterDriver
{
    string Name { get; }

    string? PrinterModel { get; }

    AgentCapabilities Capabilities { get; }

    Task<PrinterStatus> GetStatusAsync(CancellationToken ct);

    Task<PrintResult> PrintAsync(PrintRequest request, CancellationToken ct);
}

/// <summary>Smart-card reader (PC/SC) used to read the MIFARE/DESFire UID of a freshly printed card.</summary>
public interface IRfidReader
{
    /// <summary>Hex UID (uppercase), or null when no card is in the field.</summary>
    Task<string?> ReadUidAsync(CancellationToken ct);
}

/// <summary>PNG header peek: orientation without decoding the image.</summary>
public static class PngInfo
{
    private static readonly byte[] Signature = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    public static bool TryReadSize(ReadOnlySpan<byte> png, out int width, out int height)
    {
        width = height = 0;
        if (png.Length < 24 || !png[..8].SequenceEqual(Signature)) return false;
        width = (png[16] << 24) | (png[17] << 16) | (png[18] << 8) | png[19];
        height = (png[20] << 24) | (png[21] << 16) | (png[22] << 8) | png[23];
        return width > 0 && height > 0;
    }

    public static bool IsPortrait(ReadOnlySpan<byte> png) =>
        TryReadSize(png, out var w, out var h) && h > w;
}
