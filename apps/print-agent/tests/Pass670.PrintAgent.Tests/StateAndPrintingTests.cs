using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using Pass670.PrintAgent.Configuration;
using Pass670.PrintAgent.Connection;
using Pass670.PrintAgent.Ipc;
using Pass670.PrintAgent.Jobs;
using Pass670.PrintAgent.Printing;
using Pass670.PrintAgent.State;

namespace Pass670.PrintAgent.Tests;

public sealed class AgentStateStoreTests : IDisposable
{
    private readonly TempDirectory _dir = new();

    public void Dispose() => _dir.Dispose();

    [Fact]
    public void Pairing_round_trips_and_the_token_is_never_stored_in_clear()
    {
        var store = new AgentStateStore(_dir.Path, new XorProtector());
        var id = Guid.NewGuid();
        store.SavePairing("https://pass.example/", id, "p670a_topsecret");

        var loaded = store.LoadPairing()!.Value;

        Assert.Equal(("https://pass.example", id, "p670a_topsecret"), (loaded.ServerUrl, loaded.AgentId, loaded.Token));
        Assert.DoesNotContain("topsecret", File.ReadAllText(Path.Combine(_dir.Path, "state.json")));
    }

    [Fact]
    public void A_state_file_copied_to_another_machine_requires_re_pairing()
    {
        new AgentStateStore(_dir.Path, new ThrowingProtector()).SavePairing("https://pass.example", Guid.NewGuid(), "tok");

        Assert.Null(new AgentStateStore(_dir.Path, new ThrowingProtector { FailOnUnprotect = true }).LoadPairing());
    }

    [Fact]
    public void A_corrupt_state_file_is_treated_as_unpaired()
    {
        File.WriteAllText(Path.Combine(_dir.Path, "state.json"), "{ not json");
        Assert.Null(new AgentStateStore(_dir.Path, new XorProtector()).LoadPairing());
    }

    [Fact]
    public void Clearing_the_pairing_removes_the_file_and_is_idempotent()
    {
        var store = new AgentStateStore(_dir.Path, new XorProtector());
        store.SavePairing("https://pass.example", Guid.NewGuid(), "tok");
        store.ClearPairing();
        store.ClearPairing();

        Assert.Null(store.LoadPairing());
        Assert.False(File.Exists(Path.Combine(_dir.Path, "state.json")));
    }

    [Fact]
    public void Writes_leave_no_temp_files_behind()
    {
        var store = new AgentStateStore(_dir.Path, new XorProtector());
        store.SavePairing("https://pass.example", Guid.NewGuid(), "tok");
        store.SaveCalibration(new CalibrationOptions(0.5, -0.5, 100));

        Assert.Empty(Directory.GetFiles(_dir.Path, "*.tmp"));
    }

    [Fact]
    public void Calibration_defaults_to_identity_and_persists()
    {
        var store = new AgentStateStore(_dir.Path, new XorProtector());
        Assert.Equal(CalibrationOptions.Default, store.LoadCalibration());

        store.SaveCalibration(new CalibrationOptions(0.35, -0.2, 99.6));

        Assert.Equal(new CalibrationOptions(0.35, -0.2, 99.6), store.LoadCalibration());
    }

    [Fact]
    public void Absurd_calibration_values_are_clamped_so_a_typo_cannot_ruin_a_card_run()
    {
        var store = new AgentStateStore(_dir.Path, new XorProtector());
        store.SaveCalibration(new CalibrationOptions(40, -40, 300));

        Assert.Equal(new CalibrationOptions(3, -3, 105), store.LoadCalibration());
    }

    [Fact]
    public void Outbox_is_durable_across_instances_and_removes_by_content()
    {
        var store = new AgentStateStore(_dir.Path, new XorProtector());
        var now = DateTimeOffset.UtcNow;
        new Outbox(store).Add("PRINT_JOB_COMPLETED", "{\"jobId\":\"a\"}", now);
        new Outbox(store).Add("PRINT_JOB_FAILED", "{\"jobId\":\"b\"}", now);

        var reopened = new Outbox(new AgentStateStore(_dir.Path, new XorProtector()));
        var items = reopened.Items();
        Assert.Equal(["PRINT_JOB_COMPLETED", "PRINT_JOB_FAILED"], items.Select(i => i.Event));

        reopened.Remove(items[0]);
        Assert.Equal("PRINT_JOB_FAILED", Assert.Single(reopened.Items()).Event);
    }

    private sealed class ThrowingProtector : ISecretProtector
    {
        public bool FailOnUnprotect { get; init; }

        public byte[] Protect(byte[] plain) => plain;

        public byte[] Unprotect(byte[] protectedData) =>
            FailOnUnprotect ? throw new CryptographicException("wrong machine") : protectedData;
    }
}

public sealed class PrintingBasicsTests : IDisposable
{
    private readonly TempDirectory _dir = new();

    public void Dispose() => _dir.Dispose();

    [Fact]
    public void Cr80_dimensions_match_the_shared_constants()
    {
        Assert.Equal(1011, Cr80.MmToPx(Cr80.WidthMm));
        Assert.Equal(638, Cr80.MmToPx(Cr80.HeightMm));
        Assert.Equal(25.4, Cr80.PxToMm(300), 6);
    }

    [Fact]
    public void Png_header_reveals_orientation_without_decoding()
    {
        Assert.True(PngInfo.TryReadSize(Samples.BuildPng(1011, 638, 1), out var w, out var h));
        Assert.Equal((1011, 638), (w, h));
        Assert.False(PngInfo.IsPortrait(Samples.BuildPng(1011, 638, 1)));
        Assert.True(PngInfo.IsPortrait(Samples.BuildPng(638, 1011, 1)));
        Assert.False(PngInfo.TryReadSize([1, 2, 3], out _, out _));
        Assert.False(PngInfo.TryReadSize(new byte[64], out _, out _)); // wrong signature
    }

    [Fact]
    public async Task The_file_driver_writes_each_side_and_reports_the_simulated_uid()
    {
        var driver = new FilePrinterDriver(new FileDriverOptions { SimulatedRfidUid = "04ABCDEF" }, _dir.Path);
        var front = Samples.BuildPng(1011, 638, 1);
        var back = Samples.BuildPng(1011, 638, 2);

        var result = await driver.PrintAsync(new PrintRequest("670/2026:7", front, back, Samples.BuildPng(1011, 638, 3), true, true), CancellationToken.None);

        Assert.Equal("04ABCDEF", result.RfidUid);
        Assert.Equal(front, await File.ReadAllBytesAsync(Path.Combine(_dir.Path, "670_2026_7-front.png")));
        Assert.Equal(back, await File.ReadAllBytesAsync(Path.Combine(_dir.Path, "670_2026_7-back.png")));
        Assert.True(File.Exists(Path.Combine(_dir.Path, "670_2026_7-uv.png")));
        Assert.True(driver.Capabilities.RfidEncoder);
        Assert.True((await driver.GetStatusAsync(CancellationToken.None)).Ready);
    }

    [Fact]
    public async Task The_file_driver_skips_the_back_for_single_sided_jobs_and_has_no_uid_unless_asked()
    {
        var driver = new FilePrinterDriver(new FileDriverOptions(), _dir.Path);

        var result = await driver.PrintAsync(new PrintRequest("A1", Samples.Png, Samples.Png, null, false, true), CancellationToken.None);

        Assert.Null(result.RfidUid);
        Assert.False(File.Exists(Path.Combine(_dir.Path, "A1-back.png")));
        Assert.False(driver.Capabilities.RfidEncoder);
    }
}

public sealed class CertificatePinTests
{
    private static X509Certificate2 SelfSigned()
    {
        using var key = RSA.Create(2048);
        var request = new CertificateRequest("CN=670pass.local", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        return request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddDays(30));
    }

    [Fact]
    public void A_certificate_the_system_already_trusts_never_needs_a_pin()
    {
        using var cert = SelfSigned();
        Assert.True(SocketIoServerConnection.PinMatches(cert, "", SslPolicyErrors.None));
    }

    [Fact]
    public void An_untrusted_certificate_is_accepted_only_when_its_sha256_matches_the_pin()
    {
        using var cert = SelfSigned();
        var pin = Convert.ToHexString(SHA256.HashData(cert.RawData));

        Assert.True(SocketIoServerConnection.PinMatches(cert, pin, SslPolicyErrors.RemoteCertificateChainErrors));
        Assert.True(SocketIoServerConnection.PinMatches(cert, pin.ToLowerInvariant(), SslPolicyErrors.RemoteCertificateChainErrors));
        Assert.True(SocketIoServerConnection.PinMatches(cert, string.Join(':', pin.Chunk(2).Select(c => new string(c))), SslPolicyErrors.RemoteCertificateChainErrors));
    }

    [Fact]
    public void A_different_certificate_or_no_pin_is_refused()
    {
        using var cert = SelfSigned();
        using var other = SelfSigned();
        var otherPin = Convert.ToHexString(SHA256.HashData(other.RawData));

        Assert.False(SocketIoServerConnection.PinMatches(cert, otherPin, SslPolicyErrors.RemoteCertificateChainErrors));
        Assert.False(SocketIoServerConnection.PinMatches(cert, "", SslPolicyErrors.RemoteCertificateChainErrors));
        Assert.False(SocketIoServerConnection.PinMatches(null, otherPin, SslPolicyErrors.RemoteCertificateNotAvailable));
    }
}

public sealed class IpcTests : IDisposable
{
    private readonly TempDirectory _dir = new();
    private readonly AgentStateStore _store;
    private readonly AgentRuntime _runtime;
    private int _testPrints;

    public IpcTests()
    {
        _store = new AgentStateStore(_dir.Path, new XorProtector());
        _runtime = new AgentRuntime(
            new AgentOptions(), _store, new FakeFactory(new FakeConnection()), new FakeDriver(), null, new FakeDownloader(),
            new Pairing.PairingClient(new HttpClient()), new Outbox(_store), Samples.Loggers);
    }

    public void Dispose() => _dir.Dispose();

    private IpcCommandHandler Handler() => new(_runtime, _store, _ =>
    {
        _testPrints++;
        return Task.CompletedTask;
    });

    [Fact]
    public async Task Status_and_calibration_reads_are_open_to_ordinary_users()
    {
        var handler = Handler();

        var status = await handler.HandleAsync(new IpcRequest(IpcCommands.Status), false, CancellationToken.None);
        var calibration = await handler.HandleAsync(new IpcRequest(IpcCommands.GetCalibration), false, CancellationToken.None);

        Assert.True(status.Ok);
        Assert.Equal(AgentConnectionState.Unpaired, status.Status!.State);
        Assert.Equal(CalibrationOptions.Default, calibration.Calibration);
    }

    [Theory]
    [InlineData(IpcCommands.Pair)]
    [InlineData(IpcCommands.Unpair)]
    [InlineData(IpcCommands.SetCalibration)]
    [InlineData(IpcCommands.TestPrint)]
    public async Task Changing_the_agent_requires_an_administrator(string command)
    {
        var handler = Handler();

        var response = await handler.HandleAsync(
            new IpcRequest(command, "https://pass.example", "ABCD-EFGH-JKMN", new CalibrationOptions(1, 1, 100)), false, CancellationToken.None);

        Assert.False(response.Ok);
        Assert.Equal(IpcCommandHandler.AdminRequired, response.Error);
        Assert.Equal(0, _testPrints);
        Assert.Equal(CalibrationOptions.Default, _store.LoadCalibration());
    }

    [Fact]
    public async Task Administrators_can_calibrate_and_run_a_test_print()
    {
        var handler = Handler();

        var saved = await handler.HandleAsync(new IpcRequest(IpcCommands.SetCalibration, Calibration: new CalibrationOptions(0.4, -0.3, 100.2)), true, CancellationToken.None);
        var printed = await handler.HandleAsync(new IpcRequest(IpcCommands.TestPrint), true, CancellationToken.None);

        Assert.True(saved.Ok);
        Assert.Equal(new CalibrationOptions(0.4, -0.3, 100.2), _store.LoadCalibration());
        Assert.True(printed.Ok);
        Assert.Equal(1, _testPrints);
    }

    [Fact]
    public async Task Pairing_problems_come_back_as_messages_not_exceptions()
    {
        var handler = Handler();

        var missing = await handler.HandleAsync(new IpcRequest(IpcCommands.Pair), true, CancellationToken.None);
        var badCode = await handler.HandleAsync(new IpcRequest(IpcCommands.Pair, "https://pass.example", "oops"), true, CancellationToken.None);
        var unknown = await handler.HandleAsync(new IpcRequest("nonsense"), true, CancellationToken.None);

        Assert.False(missing.Ok);
        Assert.Contains("looks like", badCode.Error);
        Assert.Contains("Unknown command", unknown.Error);
    }

    [Fact]
    public async Task Printer_failures_during_the_test_print_are_reported_to_the_tray()
    {
        var handler = new IpcCommandHandler(_runtime, _store, _ => throw new PrinterException("PRINTER_NOT_READY", "Out of cards"));

        var response = await handler.HandleAsync(new IpcRequest(IpcCommands.TestPrint), true, CancellationToken.None);

        Assert.False(response.Ok);
        Assert.Equal("Out of cards", response.Error);
    }

    [Fact]
    public async Task The_wire_format_is_one_json_line_per_message()
    {
        using var stream = new MemoryStream();
        await IpcProtocol.WriteAsync(stream, new IpcRequest(IpcCommands.Pair, "https://pass.example", "ABCD-EFGH-JKMN"), CancellationToken.None);
        var text = System.Text.Encoding.UTF8.GetString(stream.ToArray());
        Assert.EndsWith("\n", text);
        Assert.Single(text.TrimEnd().Split('\n'));

        stream.Position = 0;
        var back = await IpcProtocol.ReadAsync<IpcRequest>(stream, CancellationToken.None);
        Assert.Equal(new IpcRequest(IpcCommands.Pair, "https://pass.example", "ABCD-EFGH-JKMN"), back);
    }

    [Fact]
    public async Task Responses_carry_the_status_enum_as_text()
    {
        using var stream = new MemoryStream();
        await IpcProtocol.WriteAsync(stream, new IpcResponse(true, Status: _runtime.Status), CancellationToken.None);

        Assert.Contains("\"state\":\"Unpaired\"", System.Text.Encoding.UTF8.GetString(stream.ToArray()));
    }
}
