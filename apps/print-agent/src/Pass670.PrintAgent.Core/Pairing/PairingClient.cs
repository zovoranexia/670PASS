using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Pass670.PrintAgent.Protocol;

namespace Pass670.PrintAgent.Pairing;

public sealed class PairingException(string message, HttpStatusCode? status = null) : Exception(message)
{
    public HttpStatusCode? Status { get; } = status;
}

/// <summary>Exchanges the one-time pairing code shown in the Backoffice for the persistent agent token.</summary>
public sealed class PairingClient(HttpClient http)
{
    public static readonly string CodePattern = @"^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$";

    public static string NormaliseCode(string code) => code.Trim().ToUpperInvariant();

    public static bool IsValidCode(string code) =>
        System.Text.RegularExpressions.Regex.IsMatch(NormaliseCode(code), CodePattern);

    public static Uri ParseServerUrl(string serverUrl)
    {
        if (!Uri.TryCreate(serverUrl.Trim().TrimEnd('/'), UriKind.Absolute, out var uri)
            || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
            throw new PairingException("The server address must start with https:// (or http:// on a test network).");
        return uri;
    }

    public async Task<PairResponse> PairAsync(string serverUrl, PairRequest request, CancellationToken ct)
    {
        var server = ParseServerUrl(serverUrl);
        var body = request with { PairingCode = NormaliseCode(request.PairingCode) };
        if (!IsValidCode(body.PairingCode))
            throw new PairingException("The pairing code looks like XXXX-XXXX-XXXX.");

        HttpResponseMessage response;
        try
        {
            using var content = JsonContent.Create(body, options: WireJson.Options);
            response = await http.PostAsync(new Uri(server, "/api/v1/print/agents/pair"), content, ct).ConfigureAwait(false);
        }
        catch (HttpRequestException ex)
        {
            throw new PairingException($"Cannot reach the server: {ex.Message}");
        }

        using (response)
        {
            var text = await response.Content.ReadAsStringAsync(ct).ConfigureAwait(false);
            if (response.IsSuccessStatusCode)
            {
                var result = WireJson.Deserialize<PairResponse>(text);
                if (result is null || string.IsNullOrEmpty(result.AgentToken))
                    throw new PairingException("The server answered with an unexpected response.");
                return result;
            }

            throw new PairingException(ExtractMessage(text) ?? $"Pairing failed ({(int)response.StatusCode}).", response.StatusCode);
        }
    }

    /// <summary>The API answers errors with { statusCode, code, message } already in the user's language.</summary>
    private static string? ExtractMessage(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.TryGetProperty("message", out var m) && m.ValueKind == JsonValueKind.String
                ? m.GetString()
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }
}
