namespace Pass670.PrintAgent.Configuration;

/// <summary>Bound from the "Agent" section of appsettings.json (and environment variables).</summary>
public sealed class AgentOptions
{
    public const string Section = "Agent";

    /// <summary>Base URL of the 670PASS server, e.g. https://670pass.org.local. Normally written by pairing.</summary>
    public string ServerUrl { get; set; } = "";

    /// <summary>WindowsSpooler (default), File (dry run / commissioning), HidFargo, Evolis or Zebra.</summary>
    public string Driver { get; set; } = "WindowsSpooler";

    /// <summary>Windows printer name; empty = the default printer.</summary>
    public string PrinterName { get; set; } = "";

    /// <summary>Where state, calibration and the outbox live. Empty = %ProgramData%\670PASS\agent.</summary>
    public string DataDirectory { get; set; } = "";

    public int HeartbeatSeconds { get; set; } = 20;

    /// <summary>Optional SHA-256 pin (hex) of the server certificate, for sites with a private CA.</summary>
    public string CertificateSha256Pin { get; set; } = "";

    public DuplexOptions Duplex { get; set; } = new();

    public FileDriverOptions File { get; set; } = new();

    public PcscOptions Pcsc { get; set; } = new();

    public SpoolerOptions Spooler { get; set; } = new();
}

public sealed class SpoolerOptions
{
    /// <summary>Paper definition in hundredths of an inch. CR80 = 337 x 213.</summary>
    public int PaperWidthHundredths { get; set; } = 337;

    public int PaperHeightHundredths { get; set; } = 213;

    /// <summary>Force the driver orientation (null = automatic from the artwork).</summary>
    public bool? Landscape { get; set; }
}

public sealed class DuplexOptions
{
    /// <summary>Horizontal = flip on the short edge (typical CR80 cards), Vertical = long edge.</summary>
    public string Mode { get; set; } = "Horizontal";
}

public sealed class FileDriverOptions
{
    public string OutputDirectory { get; set; } = "";

    /// <summary>When set, the file driver pretends a chip was encoded and returns this UID.</summary>
    public string? SimulatedRfidUid { get; set; }

    public int SimulatedDelayMs { get; set; }
}

public sealed class PcscOptions
{
    public bool Enabled { get; set; }

    /// <summary>Substring of the smart-card reader name to use; empty = the first reader.</summary>
    public string ReaderNameContains { get; set; } = "";
}

/// <summary>
/// Margin / scale correction measured with the calibration card. Offsets are millimetres from the
/// top-left of the card; scale is a percentage (100 = exact 85.6 × 53.98 mm).
/// </summary>
public sealed record CalibrationOptions(double OffsetXMm = 0, double OffsetYMm = 0, double ScalePercent = 100)
{
    public static CalibrationOptions Default { get; } = new();

    public CalibrationOptions Normalised() => new(
        Math.Clamp(OffsetXMm, -3, 3),
        Math.Clamp(OffsetYMm, -3, 3),
        Math.Clamp(ScalePercent, 95, 105));
}
