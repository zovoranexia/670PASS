using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Printing;
using System.Management;
using System.Runtime.Versioning;
using Microsoft.Extensions.Logging;
using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Windows;

/// <summary>
/// Default driver: prints through the Windows spooler with GDI+, so it works out of the box with the
/// HID Fargo, Evolis and Zebra Windows drivers. The artwork is drawn in <b>millimetres</b> (never
/// relying on image DPI): 85.6 × 53.98 mm at the origin, shifted by the printer's hard margin and
/// the operator's calibration offsets.
/// </summary>
[SupportedOSPlatform("windows")]
public class WindowsSpoolerCardDriver : ICardPrinterDriver
{
    private readonly AgentOptions _options;
    private readonly Func<CalibrationOptions> _calibration;
    private readonly ILogger _logger;
    private readonly Lazy<bool> _canDuplex;

    public WindowsSpoolerCardDriver(AgentOptions options, Func<CalibrationOptions> calibration, ILogger logger)
    {
        _options = options;
        _calibration = calibration;
        _logger = logger;
        _canDuplex = new Lazy<bool>(() =>
        {
            try
            {
                return NewSettings().CanDuplex;
            }
            catch (InvalidPrinterException)
            {
                return false;
            }
        });
    }

    public virtual string Name => "WindowsSpooler";

    public string PrinterName => string.IsNullOrWhiteSpace(_options.PrinterName) ? NewSettings().PrinterName : _options.PrinterName;

    public string? PrinterModel => PrinterName;

    public virtual AgentCapabilities Capabilities => new(_canDuplex.Value, UvPanel: false, RfidEncoder: false, Driver: Name);

    private PrinterSettings NewSettings()
    {
        var settings = new PrinterSettings();
        if (!string.IsNullOrWhiteSpace(_options.PrinterName)) settings.PrinterName = _options.PrinterName;
        return settings;
    }

    // ───────────────────────── status ─────────────────────────

    public virtual Task<PrinterStatus> GetStatusAsync(CancellationToken ct) => Task.Run(() =>
    {
        try
        {
            var name = PrinterName.Replace("'", "''", StringComparison.Ordinal);
            using var searcher = new ManagementObjectSearcher(
                $"SELECT PrinterStatus, WorkOffline, DetectedErrorState FROM Win32_Printer WHERE Name = '{name}'");
            foreach (ManagementObject printer in searcher.Get())
            {
                var offline = printer["WorkOffline"] as bool? ?? false;
                var status = Convert.ToInt32(printer["PrinterStatus"] ?? 3);
                var error = Convert.ToInt32(printer["DetectedErrorState"] ?? 0);
                if (offline || status == 7) return new PrinterStatus(false, "Printer is offline");
                if (status == 6) return new PrinterStatus(false, "Printing stopped");
                return DescribeError(error) switch
                {
                    { Fatal: true } e => new PrinterStatus(false, e.Message),
                    { } e => new PrinterStatus(true, e.Message),
                    _ => new PrinterStatus(true, "Ready"),
                };
            }

            return new PrinterStatus(false, $"Printer '{PrinterName}' was not found");
        }
        catch (Exception ex) when (ex is ManagementException or InvalidPrinterException or System.Runtime.InteropServices.COMException)
        {
            return new PrinterStatus(false, ex.Message);
        }
    }, ct);

    /// <summary>Win32_Printer.DetectedErrorState; low supplies is a warning, everything else blocks printing.</summary>
    private static (string Message, bool Fatal)? DescribeError(int code) => code switch
    {
        3 => ("Low on cards", false),
        5 => ("Low on ribbon", false),
        4 => ("Out of cards", true),
        6 => ("Out of ribbon", true),
        7 => ("Printer cover is open", true),
        8 => ("Card jam", true),
        9 => ("Printer is offline", true),
        10 => ("Printer needs service", true),
        11 => ("Output bin is full", true),
        _ => null,
    };

    // ───────────────────────── printing ─────────────────────────

    public async Task<PrintResult> PrintAsync(PrintRequest request, CancellationToken ct)
    {
        await BeforePrintAsync(request, ct).ConfigureAwait(false);
        await Task.Run(() => Spool(request), ct).ConfigureAwait(false);
        if (request.Uv is not null) await PrintUvPanelAsync(request, ct).ConfigureAwait(false);
        var uid = request.EncodeRfid ? await EncodeRfidAsync(request, ct).ConfigureAwait(false) : null;
        return new PrintResult(uid);
    }

    /// <summary>Hook: feed / prepare the printer before the spooler job (vendor SDKs).</summary>
    protected virtual Task BeforePrintAsync(PrintRequest request, CancellationToken ct) => Task.CompletedTask;

    /// <summary>
    /// Hook: print the single-ink UV security panel. The generic spooler cannot address a UV panel, so
    /// the default refuses instead of silently delivering a card without its security layer.
    /// </summary>
    protected virtual Task PrintUvPanelAsync(PrintRequest request, CancellationToken ct) =>
        throw new PrinterException("UV_NOT_SUPPORTED", "This printer driver cannot print a UV panel.", retryable: false);

    /// <summary>Hook: encode / read the chip in the printer's own encoder. Null = nothing encoded here.</summary>
    protected virtual Task<string?> EncodeRfidAsync(PrintRequest request, CancellationToken ct) => Task.FromResult<string?>(null);

    private void Spool(PrintRequest request)
    {
        using var frontStream = new MemoryStream(request.Front, writable: false);
        using var front = Image.FromStream(frontStream, useEmbeddedColorManagement: false, validateImageData: true);
        MemoryStream? backStream = null;
        Image? back = null;
        try
        {
            var duplex = request.Duplex && request.Back is not null;
            if (duplex)
            {
                if (!_canDuplex.Value)
                    throw new PrinterException("DUPLEX_NOT_SUPPORTED", "The selected printer cannot print both sides.", retryable: false);
                backStream = new MemoryStream(request.Back!, writable: false);
                back = Image.FromStream(backStream, useEmbeddedColorManagement: false, validateImageData: true);
            }

            var portrait = front.Height > front.Width;
            using var document = new PrintDocument { DocumentName = $"670PASS {request.SerialNo}", OriginAtMargins = false };
            if (!string.IsNullOrWhiteSpace(_options.PrinterName)) document.PrinterSettings.PrinterName = _options.PrinterName;
            if (!document.PrinterSettings.IsValid)
                throw new PrinterException("PRINTER_NOT_FOUND", $"Printer '{PrinterName}' is not installed.");

            var spooler = _options.Spooler;
            var landscape = spooler.Landscape ?? !portrait;
            document.DefaultPageSettings.PaperSize = new PaperSize("CR80", spooler.PaperWidthHundredths, spooler.PaperHeightHundredths);
            document.DefaultPageSettings.Landscape = landscape && spooler.PaperWidthHundredths < spooler.PaperHeightHundredths;
            document.DefaultPageSettings.Margins = new Margins(0, 0, 0, 0);
            document.PrinterSettings.Copies = 1;
            if (duplex)
                document.PrinterSettings.Duplex = string.Equals(_options.Duplex.Mode, "Vertical", StringComparison.OrdinalIgnoreCase)
                    ? Duplex.Vertical
                    : Duplex.Horizontal;
            else document.PrinterSettings.Duplex = Duplex.Simplex;

            var page = 0;
            document.PrintPage += (_, e) =>
            {
                var image = page == 0 ? front : back!;
                DrawCard(e, image, portrait);
                page++;
                e.HasMorePages = duplex && page == 1;
            };

            try
            {
                document.Print();
            }
            catch (InvalidPrinterException ex)
            {
                throw new PrinterException("PRINTER_NOT_FOUND", ex.Message);
            }
            catch (System.ComponentModel.Win32Exception ex)
            {
                throw new PrinterException("SPOOLER_ERROR", ex.Message);
            }

            _logger.LogInformation("Spooled {Serial} to {Printer} ({Pages} page(s))", request.SerialNo, PrinterName, duplex ? 2 : 1);
        }
        finally
        {
            back?.Dispose();
            backStream?.Dispose();
        }
    }

    private void DrawCard(PrintPageEventArgs e, Image image, bool portrait)
    {
        var g = e.Graphics ?? throw new InvalidOperationException("No graphics surface");
        var calibration = _calibration().Normalised();
        g.PageUnit = GraphicsUnit.Millimeter;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.PixelOffsetMode = PixelOffsetMode.Half;
        g.SmoothingMode = SmoothingMode.None;

        // Unprintable margin of the device (hundredths of an inch): pull the origin back to the card edge.
        var hardX = e.PageSettings.HardMarginX * 0.254f;
        var hardY = e.PageSettings.HardMarginY * 0.254f;
        g.TranslateTransform(-hardX, -hardY);

        var width = (float)((portrait ? Cr80.HeightMm : Cr80.WidthMm) * calibration.ScalePercent / 100);
        var height = (float)((portrait ? Cr80.WidthMm : Cr80.HeightMm) * calibration.ScalePercent / 100);
        g.DrawImage(image, new RectangleF((float)calibration.OffsetXMm, (float)calibration.OffsetYMm, width, height));
    }
}
