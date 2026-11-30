using System.Text.Json;
using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Tests;

public sealed class ProtocolTests
{
    private const string DispatchedFromServer = """
        {
          "jobId": "11111111-2222-4333-8444-555555555555",
          "cardId": "66666666-7777-4888-9999-000000000000",
          "cardSerialNo": "670-2026-000042",
          "frontUrl": "https://pass.example/api/v1/print/assets/j/front.png?exp=1&sig=abc",
          "backUrl": null,
          "uvUrl": null,
          "duplex": false,
          "encodeRfid": true,
          "frontSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "backSha256": null,
          "expiresAt": "2026-12-01T10:20:30.123Z"
        }
        """;

    [Fact]
    public void Reads_the_exact_payload_the_server_dispatches()
    {
        var job = WireJson.Deserialize<PrintJobDispatched>(DispatchedFromServer)!;

        Assert.Equal(Guid.Parse("11111111-2222-4333-8444-555555555555"), job.JobId);
        Assert.Equal("670-2026-000042", job.CardSerialNo);
        Assert.Null(job.BackUrl);
        Assert.Null(job.UvUrl);
        Assert.True(job.EncodeRfid);
        Assert.Equal(new DateTimeOffset(2026, 12, 1, 10, 20, 30, 123, TimeSpan.Zero), job.ExpiresAt);
    }

    [Fact]
    public void Timestamps_are_written_in_utc_with_milliseconds_whatever_the_offset()
    {
        var local = new DateTimeOffset(2026, 12, 1, 19, 20, 30, 123, TimeSpan.FromHours(9)); // Dili time
        var json = WireJson.Serialize(new PrintJobCompleted(Guid.Empty, null, 1, local));

        Assert.Contains("\"finishedAt\":\"2026-12-01T10:20:30.123Z\"", json);
    }

    [Fact]
    public void Nulls_are_omitted_and_names_are_camel_case()
    {
        var json = WireJson.Serialize(new AgentHello("PC-1", "1.0.0", null, new AgentCapabilities(true, false, true, "File"), []));
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;

        Assert.False(root.TryGetProperty("printerModel", out _));
        Assert.Equal("PC-1", root.GetProperty("machineName").GetString());
        Assert.Equal("1.0.0", root.GetProperty("agentVersion").GetString());
        Assert.True(root.GetProperty("capabilities").GetProperty("rfidEncoder").GetBoolean());
        Assert.Equal(JsonValueKind.Array, root.GetProperty("activeJobIds").ValueKind);
    }

    [Fact]
    public void Failure_reports_carry_everything_the_server_validates()
    {
        var json = WireJson.Serialize(new PrintJobFailed(Guid.Parse("11111111-2222-4333-8444-555555555555"), "CARD_JAM", "Card jam", false,
            new DateTimeOffset(2026, 12, 1, 0, 0, 0, TimeSpan.Zero)));
        using var doc = JsonDocument.Parse(json);

        Assert.Equal(
            ["errorCode", "errorMessage", "failedAt", "jobId", "retryable"],
            doc.RootElement.EnumerateObject().Select(p => p.Name).Order().ToArray());
        Assert.False(doc.RootElement.GetProperty("retryable").GetBoolean());
    }

    [Fact]
    public void Heartbeats_round_trip_with_optional_measurements()
    {
        var json = WireJson.Serialize(new AgentHeartbeat(true, "Ready", 82.5, null));
        var back = WireJson.Deserialize<AgentHeartbeat>(json)!;

        Assert.Equal(new AgentHeartbeat(true, "Ready", 82.5, null), back);
        Assert.DoesNotContain("cardsRemaining", json);
    }

    [Fact]
    public void Acks_parse_both_shapes()
    {
        Assert.Equal(Ack.Success, WireJson.Deserialize<Ack>("{\"ok\":true}"));
        Assert.Equal(new Ack(false, "JOB_NOT_ACTIVE"), WireJson.Deserialize<Ack>("{\"ok\":false,\"error\":\"JOB_NOT_ACTIVE\"}"));
    }

    [Theory]
    [InlineData("JOB_NOT_FOUND", true)]
    [InlineData("JOB_NOT_ACTIVE", true)]
    [InlineData("INVALID_PAYLOAD", true)]
    [InlineData("INTERNAL_ERROR", false)]
    [InlineData(null, false)]
    public void Only_permanent_errors_stop_a_resend(string? error, bool final) => Assert.Equal(final, AckErrors.IsFinal(error));

    [Fact]
    public void Event_names_match_the_shared_protocol()
    {
        Assert.Equal("AGENT_HELLO", PrintEvents.AgentHello);
        Assert.Equal("PRINT_JOB_DISPATCHED", PrintEvents.PrintJobDispatched);
        Assert.Equal("PRINT_JOB_CANCELLED", PrintEvents.PrintJobCancelled);
        Assert.Equal("AGENT_REVOKED", PrintEvents.AgentRevoked);
        Assert.Equal("/agents", PrintEvents.AgentsNamespace);
    }
}
