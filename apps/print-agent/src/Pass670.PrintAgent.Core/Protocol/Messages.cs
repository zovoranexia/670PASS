using System.Text.Json;
using System.Text.Json.Serialization;

namespace Pass670.PrintAgent.Protocol;

/// <summary>Socket.IO event names — identical to PRINT_EVENTS in @670pass/shared.</summary>
public static class PrintEvents
{
    // agent -> server
    public const string AgentHello = "AGENT_HELLO";
    public const string AgentHeartbeat = "AGENT_HEARTBEAT";
    public const string PrintJobStarted = "PRINT_JOB_STARTED";
    public const string PrintJobCompleted = "PRINT_JOB_COMPLETED";
    public const string PrintJobFailed = "PRINT_JOB_FAILED";

    // server -> agent
    public const string PrintJobDispatched = "PRINT_JOB_DISPATCHED";
    public const string PrintJobCancelled = "PRINT_JOB_CANCELLED";
    public const string AgentRevoked = "AGENT_REVOKED";

    public const string AgentsNamespace = "/agents";
}

public sealed record AgentCapabilities(bool Duplex, bool UvPanel, bool RfidEncoder, string Driver);

public sealed record PairRequest(
    string PairingCode,
    string MachineName,
    string AgentVersion,
    string? PrinterModel,
    AgentCapabilities Capabilities);

public sealed record PairResponse(Guid AgentId, string AgentToken);

public sealed record AgentHello(
    string MachineName,
    string AgentVersion,
    string? PrinterModel,
    AgentCapabilities Capabilities,
    IReadOnlyList<Guid> ActiveJobIds);

public sealed record AgentHeartbeat(
    bool PrinterReady,
    string? PrinterStatus,
    double? RibbonRemainingPercent,
    int? CardsRemaining);

/// <summary>PRINT_JOB_DISPATCHED. The asset URLs are short-lived signed HTTPS links.</summary>
public sealed record PrintJobDispatched(
    Guid JobId,
    Guid CardId,
    string CardSerialNo,
    string FrontUrl,
    string? BackUrl,
    string? UvUrl,
    bool Duplex,
    bool EncodeRfid,
    string FrontSha256,
    string? BackSha256,
    DateTimeOffset ExpiresAt);

public sealed record PrintJobStarted(Guid JobId);

public sealed record PrintJobCompleted(Guid JobId, string? RfidUid, int CardsPrinted, DateTimeOffset FinishedAt);

public sealed record PrintJobFailed(
    Guid JobId,
    string ErrorCode,
    string ErrorMessage,
    bool Retryable,
    DateTimeOffset FailedAt);

public sealed record JobCancelled(Guid JobId);

/// <summary>The acknowledgement every server handler returns.</summary>
public sealed record Ack(bool Ok, string? Error = null)
{
    public static Ack Success { get; } = new(true);
}

/// <summary>Error codes the server answers with that mean "do not send this again".</summary>
public static class AckErrors
{
    public const string JobNotFound = "JOB_NOT_FOUND";
    public const string JobNotActive = "JOB_NOT_ACTIVE";
    public const string InvalidPayload = "INVALID_PAYLOAD";

    public static bool IsFinal(string? error) =>
        error is JobNotFound or JobNotActive or InvalidPayload;
}

/// <summary>JSON conventions of the wire protocol: camelCase, nulls omitted, UTC timestamps with milliseconds.</summary>
public static class WireJson
{
    public static JsonSerializerOptions Options { get; } = Create();

    private static JsonSerializerOptions Create()
    {
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web)
        {
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
            WriteIndented = false,
        };
        options.Converters.Add(new UtcTimestampConverter());
        return options;
    }

    public static string Serialize<T>(T value) => JsonSerializer.Serialize(value, Options);

    public static T? Deserialize<T>(string json) => JsonSerializer.Deserialize<T>(json, Options);

    private sealed class UtcTimestampConverter : JsonConverter<DateTimeOffset>
    {
        // The server validates with z.iso.datetime({ offset: true }); a plain "Z" form is always accepted.
        private const string Format = "yyyy-MM-dd'T'HH:mm:ss.fff'Z'";

        public override DateTimeOffset Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) =>
            DateTimeOffset.Parse(reader.GetString()!, System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.RoundtripKind);

        public override void Write(Utf8JsonWriter writer, DateTimeOffset value, JsonSerializerOptions options) =>
            writer.WriteStringValue(value.UtcDateTime.ToString(Format, System.Globalization.CultureInfo.InvariantCulture));
    }
}
