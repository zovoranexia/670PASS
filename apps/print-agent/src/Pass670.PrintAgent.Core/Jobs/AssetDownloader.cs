using System.Security.Cryptography;

namespace Pass670.PrintAgent.Jobs;

public sealed class AssetDownloadException(string code, string message, bool retryable = true) : Exception(message)
{
    public string Code { get; } = code;

    public bool Retryable { get; } = retryable;
}

public interface IAssetDownloader
{
    /// <summary>Downloads an asset into memory; verifies SHA-256 when <paramref name="expectedSha256"/> is given.</summary>
    Task<byte[]> DownloadAsync(string url, string? expectedSha256, CancellationToken ct);
}

/// <summary>
/// Fetches the signed asset links over HTTPS. Assets stay in memory (never written to disk by the
/// agent) and are bounded so a hostile or broken server cannot exhaust memory.
/// </summary>
public sealed class HttpAssetDownloader(HttpClient http) : IAssetDownloader
{
    public const long MaxBytes = 20 * 1024 * 1024;

    public async Task<byte[]> DownloadAsync(string url, string? expectedSha256, CancellationToken ct)
    {
        try
        {
            using var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode)
            {
                // 403/404: the link expired or the job was cancelled — the server will send a fresh one
                throw new AssetDownloadException("DOWNLOAD_FAILED", $"Asset download failed with HTTP {(int)response.StatusCode}.");
            }

            if (response.Content.Headers.ContentLength is > MaxBytes)
                throw new AssetDownloadException("ASSET_TOO_LARGE", "The card artwork is unexpectedly large.", retryable: false);

            await using var stream = await response.Content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            using var buffer = new MemoryStream();
            var chunk = new byte[81920];
            int read;
            while ((read = await stream.ReadAsync(chunk, ct).ConfigureAwait(false)) > 0)
            {
                buffer.Write(chunk, 0, read);
                if (buffer.Length > MaxBytes)
                    throw new AssetDownloadException("ASSET_TOO_LARGE", "The card artwork is unexpectedly large.", retryable: false);
            }

            var bytes = buffer.ToArray();
            CryptographicOperations.ZeroMemory(buffer.GetBuffer());
            if (expectedSha256 is not null) VerifyHash(bytes, expectedSha256);
            return bytes;
        }
        catch (HttpRequestException ex)
        {
            throw new AssetDownloadException("DOWNLOAD_FAILED", $"Asset download failed: {ex.Message}");
        }
    }

    public static void VerifyHash(byte[] bytes, string expectedHex)
    {
        var actual = SHA256.HashData(bytes);
        byte[] expected;
        try
        {
            expected = Convert.FromHexString(expectedHex);
        }
        catch (FormatException)
        {
            throw new AssetDownloadException("HASH_MISMATCH", "The server sent an invalid checksum.");
        }

        if (!CryptographicOperations.FixedTimeEquals(actual, expected))
        {
            CryptographicOperations.ZeroMemory(bytes);
            throw new AssetDownloadException("HASH_MISMATCH", "The downloaded artwork does not match its checksum and was discarded.");
        }
    }
}
