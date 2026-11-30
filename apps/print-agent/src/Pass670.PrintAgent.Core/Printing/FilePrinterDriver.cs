using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Printing;

/// <summary>
/// "Printer" that writes the card artwork to a folder instead of a device. It is the commissioning
/// tool (check what the server sends before a real card is wasted), the demo driver and the driver
/// the end-to-end tests run against.
/// </summary>
public sealed class FilePrinterDriver(FileDriverOptions options, string defaultDirectory) : ICardPrinterDriver
{
    private readonly string _directory = string.IsNullOrWhiteSpace(options.OutputDirectory)
        ? defaultDirectory
        : options.OutputDirectory;

    public string Name => "File";

    public string? PrinterModel => "File output (no printer)";

    public AgentCapabilities Capabilities { get; } =
        new(Duplex: true, UvPanel: true, RfidEncoder: !string.IsNullOrEmpty(options.SimulatedRfidUid), Driver: "File");

    public Task<PrinterStatus> GetStatusAsync(CancellationToken ct) =>
        Task.FromResult(new PrinterStatus(true, "Writing to " + _directory, 100, 999));

    public async Task<PrintResult> PrintAsync(PrintRequest request, CancellationToken ct)
    {
        if (options.SimulatedDelayMs > 0) await Task.Delay(options.SimulatedDelayMs, ct).ConfigureAwait(false);
        Directory.CreateDirectory(_directory);
        var safe = string.Concat(request.SerialNo.Select(c => char.IsLetterOrDigit(c) || c is '-' or '_' ? c : '_'));
        await File.WriteAllBytesAsync(Path.Combine(_directory, $"{safe}-front.png"), request.Front, ct).ConfigureAwait(false);
        if (request.Duplex && request.Back is not null)
            await File.WriteAllBytesAsync(Path.Combine(_directory, $"{safe}-back.png"), request.Back, ct).ConfigureAwait(false);
        if (request.Uv is not null)
            await File.WriteAllBytesAsync(Path.Combine(_directory, $"{safe}-uv.png"), request.Uv, ct).ConfigureAwait(false);
        return new PrintResult(request.EncodeRfid ? options.SimulatedRfidUid : null);
    }
}
