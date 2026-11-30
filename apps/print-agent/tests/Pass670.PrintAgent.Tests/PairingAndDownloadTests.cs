using System.Net;
using System.Text;
using Pass670.PrintAgent.Jobs;
using Pass670.PrintAgent.Pairing;
using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Tests;

internal sealed class StubHandler(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
{
    public HttpRequestMessage? LastRequest { get; private set; }

    public string LastBody { get; private set; } = "";

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        LastRequest = request;
        LastBody = request.Content is null ? "" : await request.Content.ReadAsStringAsync(cancellationToken);
        return respond(request);
    }
}

public sealed class PairingClientTests
{
    private static readonly PairRequest Request =
        new("abcd-efgh-jkmn", "FRONTDESK-01", "1.0.0", "Fargo DTC", new AgentCapabilities(true, false, false, "WindowsSpooler"));

    [Fact]
    public async Task Posts_the_normalised_code_with_camel_case_json_and_returns_the_token()
    {
        var id = Guid.NewGuid();
        var handler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.Created)
        {
            Content = new StringContent($"{{\"agentId\":\"{id}\",\"agentToken\":\"p670a_abc\"}}", Encoding.UTF8, "application/json"),
        });

        var result = await new PairingClient(new HttpClient(handler)).PairAsync("https://pass.example/", Request, CancellationToken.None);

        Assert.Equal(new PairResponse(id, "p670a_abc"), result);
        Assert.Equal("https://pass.example/api/v1/print/agents/pair", handler.LastRequest!.RequestUri!.ToString());
        Assert.Equal(HttpMethod.Post, handler.LastRequest.Method);
        Assert.Contains("\"pairingCode\":\"ABCD-EFGH-JKMN\"", handler.LastBody);
        Assert.Contains("\"machineName\":\"FRONTDESK-01\"", handler.LastBody);
        Assert.Contains("\"uvPanel\":false", handler.LastBody);
    }

    [Fact]
    public async Task Server_errors_surface_the_servers_own_message()
    {
        var handler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.Unauthorized)
        {
            Content = new StringContent("{\"statusCode\":401,\"code\":\"X\",\"message\":\"The pairing code is invalid or expired.\"}", Encoding.UTF8, "application/json"),
        });

        var ex = await Assert.ThrowsAsync<PairingException>(() =>
            new PairingClient(new HttpClient(handler)).PairAsync("https://pass.example", Request, CancellationToken.None));

        Assert.Equal("The pairing code is invalid or expired.", ex.Message);
        Assert.Equal(HttpStatusCode.Unauthorized, ex.Status);
    }

    [Fact]
    public async Task Non_json_errors_fall_back_to_a_generic_message()
    {
        var handler = new StubHandler(_ => new HttpResponseMessage(HttpStatusCode.BadGateway) { Content = new StringContent("<html>bad gateway</html>") });

        var ex = await Assert.ThrowsAsync<PairingException>(() =>
            new PairingClient(new HttpClient(handler)).PairAsync("https://pass.example", Request, CancellationToken.None));

        Assert.Contains("502", ex.Message);
    }

    [Fact]
    public async Task Unreachable_servers_are_reported_plainly()
    {
        var handler = new StubHandler(_ => throw new HttpRequestException("No such host is known."));

        var ex = await Assert.ThrowsAsync<PairingException>(() =>
            new PairingClient(new HttpClient(handler)).PairAsync("https://pass.example", Request, CancellationToken.None));

        Assert.StartsWith("Cannot reach the server", ex.Message);
    }

    [Theory]
    [InlineData("ABCD-EFGH-JKMN", true)]
    [InlineData("  abcd-efgh-jkmn ", true)]
    [InlineData("ABCDEFGHJKMN", false)]
    [InlineData("ABCD-EFGH", false)]
    [InlineData("ABCD-EFGH-JKM!", false)]
    public void Validates_the_code_shape(string code, bool valid) => Assert.Equal(valid, PairingClient.IsValidCode(code));

    [Theory]
    [InlineData("ftp://pass.example")]
    [InlineData("pass.example")]
    [InlineData("")]
    public async Task Rejects_server_addresses_that_are_not_http(string address)
    {
        var handler = new StubHandler(_ => throw new InvalidOperationException("must not be called"));
        await Assert.ThrowsAsync<PairingException>(() =>
            new PairingClient(new HttpClient(handler)).PairAsync(address, Request, CancellationToken.None));
        Assert.Null(handler.LastRequest);
    }

    [Fact]
    public async Task A_malformed_code_is_rejected_before_any_request()
    {
        var handler = new StubHandler(_ => throw new InvalidOperationException("must not be called"));
        await Assert.ThrowsAsync<PairingException>(() =>
            new PairingClient(new HttpClient(handler)).PairAsync("https://pass.example", Request with { PairingCode = "nope" }, CancellationToken.None));
        Assert.Null(handler.LastRequest);
    }
}

public sealed class HttpAssetDownloaderTests
{
    private static HttpAssetDownloader Downloader(Func<HttpRequestMessage, HttpResponseMessage> respond) =>
        new(new HttpClient(new StubHandler(respond)));

    [Fact]
    public async Task Downloads_and_verifies_the_checksum()
    {
        var bytes = Samples.BuildPng(1011, 638, 0x42);
        var downloader = Downloader(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) });

        var result = await downloader.DownloadAsync("https://pass.example/a.png", Samples.Sha(bytes), CancellationToken.None);

        Assert.Equal(bytes, result);
    }

    [Fact]
    public async Task A_wrong_checksum_is_rejected()
    {
        var bytes = Samples.BuildPng(1011, 638, 0x42);
        var downloader = Downloader(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) });

        var ex = await Assert.ThrowsAsync<AssetDownloadException>(() =>
            downloader.DownloadAsync("https://pass.example/a.png", new string('0', 64), CancellationToken.None));

        Assert.Equal("HASH_MISMATCH", ex.Code);
    }

    [Fact]
    public async Task A_garbage_checksum_is_a_mismatch_not_a_crash()
    {
        var downloader = Downloader(_ => new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent([1, 2, 3]) });

        var ex = await Assert.ThrowsAsync<AssetDownloadException>(() =>
            downloader.DownloadAsync("https://pass.example/a.png", "not-hex", CancellationToken.None));

        Assert.Equal("HASH_MISMATCH", ex.Code);
    }

    [Theory]
    [InlineData(HttpStatusCode.Forbidden)]
    [InlineData(HttpStatusCode.NotFound)]
    [InlineData(HttpStatusCode.InternalServerError)]
    public async Task Http_errors_are_retryable_download_failures(HttpStatusCode status)
    {
        var downloader = Downloader(_ => new HttpResponseMessage(status));

        var ex = await Assert.ThrowsAsync<AssetDownloadException>(() =>
            downloader.DownloadAsync("https://pass.example/a.png", null, CancellationToken.None));

        Assert.Equal("DOWNLOAD_FAILED", ex.Code);
        Assert.True(ex.Retryable);
        Assert.Contains(((int)status).ToString(), ex.Message);
    }

    [Fact]
    public async Task Oversized_artwork_is_refused_and_not_retryable()
    {
        var downloader = Downloader(_ => new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StreamContent(new ZeroStream(HttpAssetDownloader.MaxBytes + 1024)),
        });

        var ex = await Assert.ThrowsAsync<AssetDownloadException>(() =>
            downloader.DownloadAsync("https://pass.example/a.png", null, CancellationToken.None));

        Assert.Equal("ASSET_TOO_LARGE", ex.Code);
        Assert.False(ex.Retryable);
    }

    [Fact]
    public async Task Network_failures_are_retryable_download_failures()
    {
        var downloader = Downloader(_ => throw new HttpRequestException("connection reset"));

        var ex = await Assert.ThrowsAsync<AssetDownloadException>(() =>
            downloader.DownloadAsync("https://pass.example/a.png", null, CancellationToken.None));

        Assert.Equal("DOWNLOAD_FAILED", ex.Code);
        Assert.True(ex.Retryable);
    }

    /// <summary>A stream of zeros of a given length (no Content-Length, so the running cap is what trips).</summary>
    private sealed class ZeroStream(long length) : Stream
    {
        private long _position;

        public override bool CanRead => true;

        public override bool CanSeek => false;

        public override bool CanWrite => false;

        public override long Length => length;

        public override long Position { get => _position; set => throw new NotSupportedException(); }

        public override int Read(byte[] buffer, int offset, int count)
        {
            var n = (int)Math.Min(count, length - _position);
            Array.Clear(buffer, offset, n);
            _position += n;
            return n;
        }

        public override void Flush()
        {
        }

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
