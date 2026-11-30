using System.Text.Json;
using Pass670.PrintAgent.Configuration;

namespace Pass670.PrintAgent.Ipc;

/// <summary>Commands the tray app sends to the service over the local named pipe.</summary>
public static class IpcCommands
{
    public const string Status = "status";
    public const string Pair = "pair";
    public const string Unpair = "unpair";
    public const string GetCalibration = "calibration.get";
    public const string SetCalibration = "calibration.set";
    public const string TestPrint = "testprint";
}

public sealed record IpcRequest(
    string Command,
    string? ServerUrl = null,
    string? PairingCode = null,
    CalibrationOptions? Calibration = null);

public sealed record IpcResponse(
    bool Ok,
    string? Error = null,
    AgentStatus? Status = null,
    CalibrationOptions? Calibration = null);

/// <summary>One JSON document per line, request then response, on a per-connection basis.</summary>
public static class IpcProtocol
{
    public const string PipeName = "Pass670PrintAgent";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() },
    };

    public static async Task WriteAsync<T>(Stream stream, T message, CancellationToken ct)
    {
        var line = JsonSerializer.SerializeToUtf8Bytes(message, Json);
        await stream.WriteAsync(line, ct).ConfigureAwait(false);
        await stream.WriteAsync("\n"u8.ToArray(), ct).ConfigureAwait(false);
        await stream.FlushAsync(ct).ConfigureAwait(false);
    }

    public static async Task<T?> ReadAsync<T>(Stream stream, CancellationToken ct)
    {
        using var buffer = new MemoryStream();
        var one = new byte[1];
        while (buffer.Length < 64 * 1024)
        {
            if (await stream.ReadAsync(one, ct).ConfigureAwait(false) == 0) break;
            if (one[0] == (byte)'\n') break;
            buffer.WriteByte(one[0]);
        }

        return buffer.Length == 0 ? default : JsonSerializer.Deserialize<T>(buffer.ToArray(), Json);
    }
}
