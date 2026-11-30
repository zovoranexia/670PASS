# Installing the 670PASS Print Agent on a Windows PC

The Print Agent is a small Windows service (plus a tray icon) that sits next to the card printer, receives approved cards from the server over a secure connection, prints them, and reports the result. It never stores card artwork on disk.

> **Technical reference** (protocol, configuration keys, vendor adapters): [apps/print-agent/README.md](../apps/print-agent/README.md). This page is the step-by-step guide for the person who sets up the printing PC.

## 1. Before you start

| Requirement             | Detail                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| PC                      | Windows 10 / 11 or Windows Server 2019+, 64-bit, always on while cards are printed. Administrator rights for the install.           |
| Printer                 | A CR80 card printer (HID Fargo, Evolis, Zebra …) **installed with its Windows driver** and able to print a test page.               |
| Printer driver defaults | Card size **CR80** (85.6 × 54 mm), **no margins**, colour. Set this in _Printing preferences_ once.                                 |
| Network                 | The PC must reach `https://<server>` on port **443** (outbound only — nothing needs to reach the PC). The server name must resolve. |
| Server certificate      | If the server uses a private/self-signed certificate: the `fullchain.pem` file (or its SHA-256 fingerprint).                        |
| A pairing code          | Backoffice → **Print → Agents → Pair new print station** (valid 15 minutes, single use).                                            |
| Card reader (optional)  | A PC/SC smart-card reader beside the printer if chip UIDs must be read after printing.                                              |

> The printer must be installed **for the whole machine** (a printer added only to one user's profile is invisible to a service). Check in _Settings → Printers & scanners_ that it is listed when you sign in as an administrator, and that "Let Windows manage my default printer" does not switch away from it.

## 2. Get the package

IT builds it from the repository (on a Windows machine with the .NET 8 SDK):

```powershell
cd apps\print-agent\scripts
.\Publish-PrintAgent.ps1 -Version 1.0.0
# -> apps\print-agent\publish\670PASS-PrintAgent-1.0.0-win-x64.zip  (+ .sha256)
```

The package is self-contained: nothing else has to be installed on the printing PC. Copy the zip to the PC (USB or share), check the hash (`Get-FileHash <zip>` against the `.sha256` file) and extract it, e.g. to `C:\Temp\PrintAgent`.

> **Code signing.** Unsigned programs make Windows SmartScreen and antivirus products show warnings. Before distributing to many PCs, sign `Pass670.PrintAgent.Service.exe` and `Pass670.PrintAgent.Tray.exe` with your organisation's code-signing certificate (`signtool sign /fd SHA256 /tr <timestamp-url> /td SHA256 /a <exe>`) and re-zip.

## 3. Install

Open **PowerShell as administrator**, go to the extracted folder and run (adjust the values):

```powershell
cd C:\Temp\PrintAgent\670PASS-PrintAgent-1.0.0-win-x64
Set-ExecutionPolicy -Scope Process Bypass
.\Install-PrintAgent.ps1 `
    -ServerUrl https://670pass.ministry.local `
    -PairingCode ABCD-EFGH-JKMN `
    -TrustCertificate C:\Temp\fullchain.pem `
    -PrinterName 'Fargo DTC4500e'
```

What the script does, in order — and it is safe to run again to upgrade (pairing and calibration are kept):

1. copies the program to `C:\Program Files\670PASS\PrintAgent`;
2. creates `C:\ProgramData\670PASS\agent` and **restricts it to SYSTEM and Administrators** (it holds the encrypted agent token and the report outbox);
3. adds the server certificate to the machine's _Trusted Root_ store (only if `-TrustCertificate` is given);
4. writes your driver/printer settings to `C:\ProgramData\670PASS\agent\appsettings.local.json`;
5. registers the **670PASS Print Agent** service (automatic start, restarts itself after failures) and adds the tray icon to every user's start-up;
6. pairs with the server and starts the service.

Useful options: `-WhatIf` (show what would happen, change nothing), `-Driver File` (dry run: writes PNG files instead of printing — handy for commissioning), `-CertificatePin <sha256>` (pin the server certificate instead of trusting it), `-NoTray`, `-InstallDir`.

Without `-ServerUrl/-PairingCode` the agent installs unpaired; pair it afterwards from the tray (§4) or with `& "C:\Program Files\670PASS\PrintAgent\service\Pass670.PrintAgent.Service.exe" pair --server https://… --code …` from an elevated prompt.

**Check it:** in the Backoffice, _Print → Agents_ shows the station **Online** with the printer name and its capabilities (Duplex / UV / RFID). On the PC, the tray icon turns green.

## 4. The tray icon

| Icon colour | Meaning                                                                              |
| ----------- | ------------------------------------------------------------------------------------ |
| 🟢 green    | Online and the printer is ready                                                      |
| 🟠 orange   | Connecting, or online but the printer is not ready (cover open, out of cards/ribbon) |
| 🔴 red      | Offline (retrying) or revoked — pair again                                           |
| ⚪ grey     | Not paired, or the service is not running                                            |

Right-click for: status, **Open 670PASS Backoffice**, **Pair with server…** / **Remove pairing…**, **Printer calibration…**, and **Restart as administrator** (pairing, unpairing, calibration and test prints need administrator rights; viewing status does not). Balloon notifications announce state changes and failed print jobs.

## 5. Calibrate the printer (once per printer, after every head or driver change)

Tray → **Printer calibration…** → _Print calibration card_. The card has a hairline border on the exact card edge, 10 mm ticks and a red 80 mm bar. Measure with a ruler:

- the gap between the border and the card edge on the left/top — enter it as **Offset X / Y** (positive moves the artwork right/down, negative left/up);
- the bar length — enter **Scale = 100 × 80 ÷ measured length**.

Print again until the border sits on the edge, then **Save**. The correction applies to every later card.

## 6. Upgrading and removing

- **Upgrade:** extract the newer package and run `Install-PrintAgent.ps1` again (no parameters needed). Update the server first.
- **Uninstall:** `.\Uninstall-PrintAgent.ps1` (keeps pairing/calibration) or `.\Uninstall-PrintAgent.ps1 -RemoveData`. Then revoke or delete the station in the Backoffice.
- **Move to another PC:** install there with a **new pairing code** (_Pair new print station_ → _New pairing code_ on the existing station). The token cannot be copied between PCs by design.

## 7. Printers with UV panels or built-in chip encoders

Colour and two-sided printing work out of the box. Printing a **UV security panel** or encoding the chip **inside** the printer requires the printer maker's SDK, which cannot be shipped with 670PASS. Ask your 670PASS vendor for the adapter for your model; it is a single DLL (`Pass670.PrintAgent.Vendor.<Name>.dll`) placed next to the service executable, with `Driver` set to `HidFargo`, `Evolis` or `Zebra`. Without it the Backoffice does not offer the UV option for that station, and a job that needs UV fails with `UV_NOT_SUPPORTED` rather than producing a card without its security layer.

## 8. Troubleshooting

| Symptom                                | What to do                                                                                                                                                                        |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tray icon grey, "service not running"  | `Get-Service '670PASS Print Agent'`; start it. Windows **Event Viewer → Windows Logs → Application**, source `670PASS Print Agent`.                                               |
| Red / "Offline — retrying"             | From the PC open `https://<server>/api/v1/health` in a browser. Certificate warning → trust the certificate (§3) or fix the clock. A proxy must allow WebSockets (`/socket.io/`). |
| "Revoked — pair again"                 | The station was re-paired or revoked in the Backoffice. Create a new pairing code and pair again.                                                                                 |
| Pairing: "code is invalid or expired"  | Codes last 15 minutes and work once. Generate a new one. Check the server name and that the PC clock is correct.                                                                  |
| Pairing: "administrator rights"        | Use _Restart as administrator_ in the tray menu or an elevated PowerShell.                                                                                                        |
| Jobs fail `PRINTER_NOT_READY`          | The message is the Windows spooler status: cover open, out of cards/ribbon, offline. Fix the printer; the job is retried.                                                         |
| Jobs fail `DUPLEX_NOT_SUPPORTED`       | The driver does not report duplex. Enable the duplex module in the printer driver, or print single-sided.                                                                         |
| Printed card shifted or slightly small | Run the calibration (§5).                                                                                                                                                         |
| Chip UID missing on printed cards      | Needs a PC/SC reader in the print path and `"Pcsc": { "Enabled": true }` in `appsettings.local.json`; the card is still booked and the UID can be entered by hand.                |
| After a Windows update nothing prints  | Re-check that the printer is installed machine-wide and still the right one: `Agent:PrinterName` in `appsettings.local.json`.                                                     |

Collect for support: the Event Log entries of source `670PASS Print Agent`, `& '…\Pass670.PrintAgent.Service.exe' status`, and the file `C:\ProgramData\670PASS\agent\appsettings.local.json` (it contains no secrets).
