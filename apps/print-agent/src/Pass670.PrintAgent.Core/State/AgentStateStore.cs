using System.Text.Json;
using Pass670.PrintAgent.Configuration;

namespace Pass670.PrintAgent.State;

/// <summary>Protects the agent token at rest (DPAPI on Windows; a no-op only in tests).</summary>
public interface ISecretProtector
{
    byte[] Protect(byte[] plain);

    byte[] Unprotect(byte[] protectedData);
}

/// <summary>What pairing leaves behind. The token is stored only in protected form.</summary>
public sealed record AgentState(string ServerUrl, Guid AgentId, string ProtectedToken);

/// <summary>
/// Persistent state in the data directory: <c>state.json</c> (server, agent id, protected token) and
/// <c>calibration.json</c>. Writes are atomic (temp file + replace) so a power cut never leaves a
/// half-written file.
/// </summary>
public sealed class AgentStateStore(string directory, ISecretProtector protector)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { WriteIndented = true };
    private readonly object _gate = new();

    public string Directory { get; } = directory;

    private string StatePath => Path.Combine(Directory, "state.json");

    private string CalibrationPath => Path.Combine(Directory, "calibration.json");

    public static string DefaultDirectory() =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "670PASS", "agent");

    public (string ServerUrl, Guid AgentId, string Token)? LoadPairing()
    {
        lock (_gate)
        {
            var state = Read<AgentState>(StatePath);
            if (state is null || string.IsNullOrWhiteSpace(state.ProtectedToken)) return null;
            try
            {
                var token = System.Text.Encoding.UTF8.GetString(
                    protector.Unprotect(Convert.FromBase64String(state.ProtectedToken)));
                return (state.ServerUrl, state.AgentId, token);
            }
            catch (Exception ex) when (ex is FormatException or System.Security.Cryptography.CryptographicException)
            {
                // e.g. the file was copied to another machine: the token cannot be decrypted -> re-pair
                return null;
            }
        }
    }

    public void SavePairing(string serverUrl, Guid agentId, string token)
    {
        var protectedToken = Convert.ToBase64String(protector.Protect(System.Text.Encoding.UTF8.GetBytes(token)));
        lock (_gate) Write(StatePath, new AgentState(serverUrl.TrimEnd('/'), agentId, protectedToken));
    }

    public void ClearPairing()
    {
        lock (_gate)
        {
            if (File.Exists(StatePath)) File.Delete(StatePath);
        }
    }

    public CalibrationOptions LoadCalibration()
    {
        lock (_gate) return (Read<CalibrationOptions>(CalibrationPath) ?? CalibrationOptions.Default).Normalised();
    }

    public void SaveCalibration(CalibrationOptions calibration)
    {
        lock (_gate) Write(CalibrationPath, calibration.Normalised());
    }

    internal T? Read<T>(string path)
    {
        try
        {
            return File.Exists(path) ? JsonSerializer.Deserialize<T>(File.ReadAllText(path), Json) : default;
        }
        catch (JsonException)
        {
            return default; // a corrupt file is treated as absent rather than crashing the service
        }
    }

    internal void Write<T>(string path, T value)
    {
        System.IO.Directory.CreateDirectory(Directory);
        var temp = path + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(value, Json));
        File.Move(temp, path, overwrite: true);
    }
}
