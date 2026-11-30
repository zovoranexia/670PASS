using System.Runtime.Versioning;
using System.Security.Cryptography;
using Pass670.PrintAgent.State;

namespace Pass670.PrintAgent.Windows;

/// <summary>
/// Encrypts the agent token with DPAPI in machine scope: only this computer can decrypt it, and
/// copying <c>state.json</c> to another PC yields a file that is useless (the agent then asks to re-pair).
/// Machine scope (not user scope) because the service runs as LocalSystem / a service account while an
/// administrator may pair from their own session.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class DpapiSecretProtector : ISecretProtector
{
    private static readonly byte[] Entropy = "670PASS/print-agent/token/v1"u8.ToArray();

    public byte[] Protect(byte[] plain) => ProtectedData.Protect(plain, Entropy, DataProtectionScope.LocalMachine);

    public byte[] Unprotect(byte[] protectedData) => ProtectedData.Unprotect(protectedData, Entropy, DataProtectionScope.LocalMachine);
}
