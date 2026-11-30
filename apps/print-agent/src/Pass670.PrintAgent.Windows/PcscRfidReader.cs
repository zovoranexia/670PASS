using System.Runtime.Versioning;
using Microsoft.Extensions.Logging;
using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Printing;
using PCSC;
using PCSC.Exceptions;

namespace Pass670.PrintAgent.Windows;

/// <summary>
/// Reads the chip UID with a PC/SC reader using the standard "Get Data / UID" pseudo-APDU
/// <c>FF CA 00 00 00</c> (works for MIFARE Classic/Ultralight/DESFire and ISO 14443 readers such as the
/// ACR122U/ACR1252). <see cref="WriteBlockAsync"/> is the MIFARE write hook for encoders that need the
/// card serial written into a data block.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class PcscRfidReader(PcscOptions options, ILogger<PcscRfidReader> logger) : IRfidReader
{
    private static readonly byte[] GetUid = [0xFF, 0xCA, 0x00, 0x00, 0x00];
    private static readonly TimeSpan PollFor = TimeSpan.FromSeconds(6);

    public async Task<string?> ReadUidAsync(CancellationToken ct)
    {
        var deadline = DateTime.UtcNow + PollFor;
        do
        {
            ct.ThrowIfCancellationRequested();
            var uid = await Task.Run(TryReadOnce, ct).ConfigureAwait(false);
            if (uid is not null) return uid;
            await Task.Delay(500, ct).ConfigureAwait(false); // the card may still be moving into the field
        }
        while (DateTime.UtcNow < deadline);

        return null;
    }

    private string? TryReadOnce()
    {
        try
        {
            using var context = ContextFactory.Instance.Establish(SCardScope.System);
            var reader = PickReader(context);
            if (reader is null) return null;
            using var card = context.ConnectReader(reader, SCardShareMode.Shared, SCardProtocol.Any);
            var response = new byte[256];
            var length = card.Transmit(GetUid, response);
            // payload ... SW1 SW2 (90 00 = success)
            if (length < 3 || response[length - 2] != 0x90 || response[length - 1] != 0x00) return null;
            return Convert.ToHexString(response, 0, length - 2);
        }
        catch (PCSCException ex)
        {
            logger.LogDebug("PC/SC: {Message}", ex.Message); // no reader service, no card in the field...
            return null;
        }
    }

    private string? PickReader(ISCardContext context)
    {
        var readers = context.GetReaders();
        if (readers is null || readers.Length == 0) return null;
        if (string.IsNullOrWhiteSpace(options.ReaderNameContains)) return readers[0];
        return readers.FirstOrDefault(r => r.Contains(options.ReaderNameContains, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// Hook for site-specific encoding: writes <paramref name="data"/> (16 bytes) to a MIFARE Classic block
    /// after authenticating with key A (<c>FF 86</c> general authenticate, <c>FF D6</c> update binary).
    /// Not called by default — 670PASS only needs the UID — but kept here so a deployment that must
    /// personalise the chip can do it without touching the job pipeline.
    /// </summary>
    public Task<bool> WriteBlockAsync(byte block, byte[] data, byte keySlot, CancellationToken ct) => Task.Run(() =>
    {
        if (data.Length != 16) throw new ArgumentException("A MIFARE block is 16 bytes", nameof(data));
        using var context = ContextFactory.Instance.Establish(SCardScope.System);
        var reader = PickReader(context) ?? throw new PrinterException("RFID_NO_READER", "No PC/SC reader found.", retryable: false);
        using var card = context.ConnectReader(reader, SCardShareMode.Shared, SCardProtocol.Any);
        var response = new byte[16];
        byte[] auth = [0xFF, 0x86, 0x00, 0x00, 0x05, 0x01, 0x00, block, 0x60, keySlot];
        var n = card.Transmit(auth, response);
        if (n < 2 || response[n - 2] != 0x90) return false;
        var update = new byte[5 + 16];
        update[0] = 0xFF; update[1] = 0xD6; update[2] = 0x00; update[3] = block; update[4] = 0x10;
        Array.Copy(data, 0, update, 5, 16);
        n = card.Transmit(update, response);
        return n >= 2 && response[n - 2] == 0x90 && response[n - 1] == 0x00;
    }, ct);
}
