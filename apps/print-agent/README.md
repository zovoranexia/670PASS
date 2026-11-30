# 670PASS Print Agent

A **.NET 8 Windows service** with a **system-tray monitor** that connects a card printer to the 670PASS server. The server renders every card at 300 DPI; the agent downloads the artwork, prints it (both sides if asked), optionally reads the chip UID and reports the result.

```
Backoffice ──REST/Socket.IO──▶ 670PASS API ◀──Socket.IO (/agents)── Print Agent (Windows service)
                                    │                                    │  GDI+ / spooler  ──▶ HID Fargo · Evolis · Zebra
                                    └─ signed HTTPS asset links ─────────┘  PC/SC reader    ──▶ MIFARE / DESFire UID
                                                                         Tray app ◀─ named pipe ─ service
```

| Project                          | Target                      | Purpose                                                                                                       |
| -------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `src/Pass670.PrintAgent.Core`    | `net8.0`                    | Protocol, pairing, job pipeline, outbox, Socket.IO client, IPC. Platform neutral — unit tested anywhere.      |
| `src/Pass670.PrintAgent.Windows` | `net8.0-windows`            | Spooler driver (GDI+), vendor adapters, PC/SC reader, DPAPI token protection, control pipe, calibration card. |
| `src/Pass670.PrintAgent.Service` | `net8.0-windows`            | The Windows service and the `pair` / `unpair` / `status` command line.                                        |
| `src/Pass670.PrintAgent.Tray`    | `net8.0-windows` (WinForms) | Notification-area monitor, pairing dialog, calibration dialog, test print.                                    |
| `tests/Pass670.PrintAgent.Tests` | `net8.0`                    | xUnit tests (85).                                                                                             |

## Requirements

- Windows 10 / Server 2019 or newer, x64.
- The card printer installed with its **Windows driver** (HID Fargo, Evolis and Zebra drivers all work). Set the driver's default to _CR80, no margins, colour_.
- Network access to the 670PASS server over **HTTPS** (WebSocket upgrade must pass the proxy — the Nginx config in `deploy/` does).
- Optional: a PC/SC smart-card reader (e.g. ACR122U/ACR1252) beside the printer to read the chip UID of printed cards.

## Build and publish

```powershell
cd apps/print-agent
dotnet test                                   # 85 unit tests
dotnet publish src/Pass670.PrintAgent.Service -c Release -r win-x64 --self-contained -o publish/service
dotnet publish src/Pass670.PrintAgent.Tray    -c Release -r win-x64 --self-contained -o publish/tray
```

Self-contained builds need no .NET install on the workstation.

**Installable package.** `scripts\Publish-PrintAgent.ps1 -Version 1.0.0` runs the tests, publishes both programs (self-contained, win-x64) and zips them together with `Install-PrintAgent.ps1` / `Uninstall-PrintAgent.ps1` (`-FrameworkDependent` for a smaller package). The install script does everything in the next section in one go — copy files, lock down the data folder, trust the server certificate, register the service and tray start-up, pair — and supports `-WhatIf`. The operator-facing walkthrough is [docs/windows-print-agent.md](../../docs/windows-print-agent.md).

## Install

Run these in an **elevated** PowerShell on the printing PC.

```powershell
# 1. copy the publish folders, e.g. to C:\Program Files\670PASS\PrintAgent\{service,tray}
# 2. create and start the service (runs as LocalSystem; automatic start, restarts on failure)
sc.exe create "670PASS Print Agent" binPath= "C:\Program Files\670PASS\PrintAgent\service\Pass670.PrintAgent.Service.exe" start= auto
sc.exe failure "670PASS Print Agent" reset= 86400 actions= restart/5000/restart/5000/restart/30000
sc.exe start "670PASS Print Agent"
# 3. start the tray at logon (per user)
reg add HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v 670PASSTray /d "\"C:\Program Files\670PASS\PrintAgent\tray\Pass670.PrintAgent.Tray.exe\"" /f
```

Remove with `sc.exe stop` / `sc.exe delete "670PASS Print Agent"`.

## Pair with the server

1. In the Backoffice open **Print → Agents → Add agent** and give the station a name. A one-time code `XXXX-XXXX-XXXX` is shown (valid 15 minutes, single use).
2. On the printing PC either
   - tray icon → **Pair with server…** (run the tray as administrator once — _Restart as administrator_ in its menu), enter the server address and the code; or
   - from an elevated prompt: `Pass670.PrintAgent.Service.exe pair --server https://670pass.example.org --code ABCD-EFGH-JKMN`
3. The agent card in the Backoffice turns **Online**. The agent token is stored encrypted with DPAPI (machine scope) in `%ProgramData%\670PASS\agent\state.json`; copying that file to another PC makes it useless (it asks to be paired again).

Re-pairing or revoking an agent in the Backoffice disconnects it immediately; its queued jobs are cancelled and the cards return to _Approved_.

### Private certificate authority

If the server uses a certificate from a private CA, either install the CA in the Windows _Trusted Root_ store (preferred), or pin the server certificate in `%ProgramData%\670PASS\agent\appsettings.local.json`:

```json
{ "Agent": { "CertificateSha256Pin": "AB:CD:…:EF" } }
```

The pin is the SHA-256 of the DER-encoded certificate file: `certutil -hashfile server.cer SHA256`.

## Configuration

`appsettings.json` ships next to the service; **site overrides go in `%ProgramData%\670PASS\agent\appsettings.local.json`** (survives upgrades). Environment variables work too (`Agent__Driver=File`).

| Key                          | Default                       | Meaning                                                                                         |
| ---------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------- |
| `Agent:Driver`               | `WindowsSpooler`              | `WindowsSpooler`, `HidFargo`, `Evolis`, `Zebra`, or `File` (writes PNGs to a folder — dry run). |
| `Agent:PrinterName`          | _(default printer)_           | Exact Windows printer name.                                                                     |
| `Agent:Duplex:Mode`          | `Horizontal`                  | `Horizontal` = flip on the short edge (usual for cards), `Vertical` = long edge.                |
| `Agent:Spooler:Paper*`       | 337 × 213                     | CR80 paper size in hundredths of an inch.                                                       |
| `Agent:HeartbeatSeconds`     | `20`                          | Printer status heartbeat to the server (5–120).                                                 |
| `Agent:Pcsc:Enabled`         | `false`                       | Read the chip UID with a PC/SC reader after printing. `ReaderNameContains` picks the reader.    |
| `Agent:File:OutputDirectory` | `…\agent\output`              | Folder for the `File` driver; `SimulatedRfidUid` pretends a chip was encoded.                   |
| `Agent:CertificateSha256Pin` | _(none)_                      | See above.                                                                                      |
| `Agent:DataDirectory`        | `%ProgramData%\670PASS\agent` | State, calibration and the durable outbox.                                                      |

Logs go to the Windows **Event Log** (source `670PASS Print Agent`) and the console when run interactively (`Pass670.PrintAgent.Service.exe` without arguments).

## Calibrate the printer

Every printer feeds a few tenths of a millimetre off. Tray → **Printer calibration…**:

1. **Print calibration card** — a hairline border on the nominal 85.6 × 53.98 mm edge, 10 mm ticks and an 80 mm red bar.
2. Measure the gap between the border and the card edge (mm) and the bar length. Enter a positive offset to move the artwork right/down, negative to move it left/up; set **Scale = 100 × 80 ÷ measured length**.
3. **Save.** Values are clamped to ±3 mm and 95–105 % and apply to every later job (`calibration.json`).

## Vendor SDK adapters (UV panel, in-printer chip encoding)

Colour and duplex printing need no SDK. A **UV security panel** and **in-printer chip encoding** do, and the vendors' SDKs cannot be redistributed, so the agent defines a small contract, `IVendorSdk` (`Pass670.PrintAgent.Core/Printing/IVendorSdk.cs`):

```csharp
public sealed class FargoSdk : IVendorSdk
{
    public string Vendor => "HidFargo";           // HidFargo | Evolis | Zebra
    public bool SupportsUv => true;
    public bool SupportsRfid => true;
    public Task<PrinterStatus?> GetStatusAsync(string printer, CancellationToken ct) { … }
    public Task PrintUvPanelAsync(string printer, string serial, byte[] uvPng, CancellationToken ct) { … }
    public Task<string?> EncodeChipAsync(string printer, string serial, CancellationToken ct) { … }
}
```

Build it into `Pass670.PrintAgent.Vendor.<Name>.dll` (reference `Pass670.PrintAgent.Core`), drop it next to the service executable and set `Agent:Driver` to the vendor. The agent then advertises `uvPanel` / `rfidEncoder` to the server, so the Backoffice only offers those options for that station. **Without the adapter a job that needs UV fails with `UV_NOT_SUPPORTED`** instead of delivering a card without its security layer. A chip that cannot be read after printing never fails the job (the card exists): the card is booked without a UID and the operator records it manually.

## What happens to a job

```
dispatched ─▶ started (card → PRINTING) ─▶ download + SHA-256 ─▶ printer ready? ─▶ print ─▶ read chip ─▶ completed (card → PRINTED)
                                   │            │                    │               │
                          cancelled on server   └──────── any failure ───────────────┴▶ failed {code, retryable}
```

- Jobs run **one at a time**; artwork lives only in memory and is zeroed afterwards.
- Download links are HMAC-signed and short-lived (default 10 min); an expired link yields `LINK_EXPIRED` and the server sends a fresh one.
- **Terminal reports are written to disk first** (`outbox.json`) and removed only after the server acknowledged them, so a card that was printed is booked even if the network or the PC dies right after.
- On reconnect the agent sends `AGENT_HELLO` with the jobs it holds; the server fails (and retries) jobs it thinks are printing that the agent no longer has (`AGENT_RESTARTED`).
- Retryable failures are re-sent automatically up to `PRINT_MAX_RETRIES` times; then operators are notified.

## Commissioning without a printer

```powershell
$env:Agent__Driver = "File"; $env:Agent__File__SimulatedRfidUid = "04A1B2C3D4E5F6"
.\Pass670.PrintAgent.Service.exe pair --server http://localhost:4670 --code ABCD-EFGH-JKMN
.\Pass670.PrintAgent.Service.exe          # console mode; PNGs appear in %ProgramData%\670PASS\agent\output
```

The repository also contains an opt-in end-to-end test that runs this real agent against the real API (`apps/api/test/agent-e2e.int.test.ts`):

```powershell
dotnet build apps/print-agent/Pass670.PrintAgent.sln -c Release
$env:PRINT_AGENT_EXE = "$PWD\apps\print-agent\src\Pass670.PrintAgent.Service\bin\Release\net8.0-windows\Pass670.PrintAgent.Service.exe"
$env:TEST_ADMIN_DATABASE_URL = "postgresql://user:pass@127.0.0.1:5432/postgres"
pnpm --filter @670pass/api exec vitest run test/agent-e2e.int.test.ts
```

## Troubleshooting

| Symptom                               | Check                                                                                                                             |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Tray icon grey, “service not running” | `sc.exe query "670PASS Print Agent"`; Event Log for startup errors.                                                               |
| Icon red / “Offline — retrying”       | Reach `https://<server>/api/v1/health` from the PC; proxy must allow WebSocket upgrade on `/socket.io/`; certificate trust / pin. |
| “Revoked — pair again”                | The agent was re-paired or revoked in the Backoffice; pair it again with a new code.                                              |
| Jobs fail `PRINTER_NOT_READY`         | Printer offline/cover open/out of cards or ribbon — the message comes from the Windows spooler status.                            |
| Artwork shifted or slightly scaled    | Run the calibration (above).                                                                                                      |
| Pairing says “administrator rights”   | The pipe only lets administrators pair, unpair or calibrate: use _Restart as administrator_ or an elevated prompt.                |
| Chip UID missing on printed cards     | Enable `Agent:Pcsc`, check `ReaderNameContains`; the card must reach the reader field (needs an encoder station).                 |
