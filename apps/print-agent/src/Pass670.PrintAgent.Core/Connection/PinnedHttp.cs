namespace Pass670.PrintAgent.Connection;

/// <summary>HTTP handler that honours the optional server-certificate pin (pairing and asset downloads).</summary>
public static class PinnedHttp
{
    public static HttpClientHandler CreateHandler(string? certificateSha256Pin) => new()
    {
        ServerCertificateCustomValidationCallback = (_, cert, _, errors) =>
            SocketIoServerConnection.PinMatches(cert, certificateSha256Pin ?? "", errors),
    };

    public static HttpClient CreateClient(string? certificateSha256Pin, TimeSpan timeout) =>
        new(CreateHandler(certificateSha256Pin)) { Timeout = timeout };
}
