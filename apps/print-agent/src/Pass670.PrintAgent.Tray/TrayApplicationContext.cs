using System.Diagnostics;
using Pass670.PrintAgent.Ipc;

namespace Pass670.PrintAgent.Tray;

/// <summary>
/// Notification-area monitor: shows the agent's state (poll over the local pipe every 3 s), raises a
/// balloon when it changes or a job fails, and offers pairing, calibration and a test print. Everything
/// that changes the agent needs administrator rights (enforced by the service); the menu offers to
/// restart the tray elevated when that is the reason a command was refused.
/// </summary>
internal sealed class TrayApplicationContext : ApplicationContext
{
    private static readonly TimeSpan PollEvery = TimeSpan.FromSeconds(3);

    private readonly bool _elevated;
    private readonly NotifyIcon _icon;
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = (int)PollEvery.TotalMilliseconds };
    private readonly ToolStripMenuItem _header = new() { Enabled = false };
    private readonly ToolStripMenuItem _detail = new() { Enabled = false };
    private readonly ToolStripMenuItem _backoffice = new("Open 670PASS Backoffice");
    private readonly ToolStripMenuItem _pair = new("Pair with server…");
    private readonly ToolStripMenuItem _unpair = new("Remove pairing…");
    private readonly ToolStripMenuItem _calibrate = new("Printer calibration…");
    private readonly ToolStripMenuItem _elevate = new("Restart as administrator");
    private AgentStatus? _status;
    private string? _serviceError;
    private string? _lastShownError;
    private AgentConnectionState? _lastState;
    private bool _polling;

    public TrayApplicationContext(bool elevated)
    {
        _elevated = elevated;
        var menu = new ContextMenuStrip();
        menu.Items.AddRange([_header, _detail, new ToolStripSeparator(), _backoffice, new ToolStripSeparator(), _pair, _unpair, _calibrate]);
        if (!elevated) menu.Items.AddRange([new ToolStripSeparator(), _elevate]);
        var exit = new ToolStripMenuItem("Exit tray");
        menu.Items.AddRange([new ToolStripSeparator(), exit]);

        _icon = new NotifyIcon { ContextMenuStrip = menu, Visible = true, Icon = StatusIcons.For(null, false), Text = "670PASS Print Agent" };
        _icon.DoubleClick += (_, _) => ShowSummary();
        _backoffice.Click += (_, _) => OpenBackoffice();
        _pair.Click += async (_, _) => await PairAsync();
        _unpair.Click += async (_, _) => await UnpairAsync();
        _calibrate.Click += async (_, _) => await CalibrateAsync();
        _elevate.Click += (_, _) => RestartElevated();
        exit.Click += (_, _) => ExitThread();

        _timer.Tick += async (_, _) => await PollAsync();
        _timer.Start();
        _ = PollAsync();
    }

    protected override void ExitThreadCore()
    {
        _timer.Stop();
        _icon.Visible = false;
        _icon.Dispose();
        base.ExitThreadCore();
    }

    // ───────────────────────── status ─────────────────────────

    private async Task PollAsync()
    {
        if (_polling) return;
        _polling = true;
        try
        {
            var response = await IpcClient.SendAsync(new IpcRequest(IpcCommands.Status), TimeSpan.FromSeconds(5));
            _status = response.Status;
            _serviceError = response.Ok ? null : response.Error == IpcClient.ServiceUnavailable ? "The agent service is not running" : response.Error;
            Render();
        }
        finally
        {
            _polling = false;
        }
    }

    private void Render()
    {
        var s = _status;
        var state = s?.State;
        var ready = s?.PrinterReady ?? false;
        var previous = _icon.Icon;
        _icon.Icon = StatusIcons.For(state, ready);
        previous?.Dispose();

        _header.Text = s is null ? _serviceError ?? "Not connected" : Describe(s);
        _detail.Text = s is null
            ? "Start the “670PASS Print Agent” Windows service"
            : $"{s.DriverName}: {(s.PrinterReady ? "ready" : "not ready")}{(string.IsNullOrEmpty(s.PrinterMessage) ? "" : " — " + s.PrinterMessage)}";
        var tooltip = s is null ? "670PASS Print Agent — service not running" : $"670PASS Print Agent — {Describe(s)}";
        _icon.Text = tooltip.Length > 62 ? tooltip[..62] : tooltip;

        _backoffice.Enabled = s?.ServerUrl is not null;
        _pair.Text = s?.State == AgentConnectionState.Unpaired || s?.State == AgentConnectionState.Revoked ? "Pair with server…" : "Pair again…";
        _pair.Enabled = s is not null;
        _unpair.Enabled = s is { State: not AgentConnectionState.Unpaired };
        _calibrate.Enabled = s is not null;

        if (state != _lastState)
        {
            if (_lastState is not null) Balloon("670PASS Print Agent", Describe(s), state == AgentConnectionState.Online ? ToolTipIcon.Info : ToolTipIcon.Warning);
            _lastState = state;
        }

        if (s?.LastError is { } error && error != _lastShownError && state != AgentConnectionState.Revoked)
        {
            _lastShownError = error;
            Balloon("Print job problem", error, ToolTipIcon.Error);
        }
        else if (s?.LastError is null) _lastShownError = null;
    }

    private static string Describe(AgentStatus? s) => s?.State switch
    {
        AgentConnectionState.Online => s.PendingJobs > 0 ? $"Online — {s.PendingJobs} job(s), {s.CurrentStage}" : "Online",
        AgentConnectionState.Connecting => "Connecting…",
        AgentConnectionState.Offline => "Offline — retrying",
        AgentConnectionState.Revoked => "Revoked — pair again",
        AgentConnectionState.Unpaired => "Not paired",
        _ => "Unknown",
    };

    private void Balloon(string title, string? text, ToolTipIcon icon)
    {
        _icon.BalloonTipTitle = title;
        _icon.BalloonTipText = string.IsNullOrWhiteSpace(text) ? "-" : text;
        _icon.BalloonTipIcon = icon;
        _icon.ShowBalloonTip(6000);
    }

    private void ShowSummary()
    {
        var s = _status;
        var text = s is null
            ? _serviceError ?? "No status"
            : $"{Describe(s)}\nServer: {s.ServerUrl ?? "-"}\nPrinter: {s.PrinterModel ?? "?"} ({(s.PrinterReady ? "ready" : "not ready")})\nVersion: {s.Version}" +
              (s.LastError is null ? "" : $"\nLast error: {s.LastError}");
        MessageBox.Show(text, "670PASS Print Agent", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    private void OpenBackoffice()
    {
        if (_status?.ServerUrl is { } url && Uri.TryCreate(url, UriKind.Absolute, out var uri))
            Process.Start(new ProcessStartInfo(new Uri(uri, "/print/agents").ToString()) { UseShellExecute = true });
    }

    // ───────────────────────── commands ─────────────────────────

    private async Task PairAsync()
    {
        using var dialog = new PairDialog(_status?.ServerUrl);
        if (dialog.ShowDialog() != DialogResult.OK) return;
        await SendAsync(new IpcRequest(IpcCommands.Pair, dialog.ServerUrl, dialog.Code), "Paired with the server.", TimeSpan.FromSeconds(45));
    }

    private async Task UnpairAsync()
    {
        var confirm = MessageBox.Show("Remove the pairing? This computer will no longer receive print jobs until it is paired again.",
            "670PASS Print Agent", MessageBoxButtons.OKCancel, MessageBoxIcon.Warning);
        if (confirm == DialogResult.OK) await SendAsync(new IpcRequest(IpcCommands.Unpair), "Pairing removed.", TimeSpan.FromSeconds(15));
    }

    private async Task CalibrateAsync()
    {
        var current = await IpcClient.SendAsync(new IpcRequest(IpcCommands.GetCalibration), TimeSpan.FromSeconds(5));
        if (current.Calibration is null) { ShowError(current.Error); return; }

        using var dialog = new CalibrationDialog(current.Calibration, PrintTestCardAsync)
        {
            Persist = async value =>
            {
                var saved = await IpcClient.SendAsync(new IpcRequest(IpcCommands.SetCalibration, Calibration: value), TimeSpan.FromSeconds(10));
                if (!saved.Ok) ShowError(saved.Error);
            },
        };
        if (dialog.ShowDialog() == DialogResult.OK && dialog.Persist is { } persist) await persist(dialog.Value);
    }

    private async Task<string?> PrintTestCardAsync()
    {
        var response = await IpcClient.SendAsync(new IpcRequest(IpcCommands.TestPrint), TimeSpan.FromMinutes(2));
        return response.Ok ? null : Translate(response.Error);
    }

    private async Task SendAsync(IpcRequest request, string success, TimeSpan timeout)
    {
        var response = await IpcClient.SendAsync(request, timeout);
        if (response.Ok) Balloon("670PASS Print Agent", success, ToolTipIcon.Info);
        else ShowError(response.Error);
        await PollAsync();
    }

    private void ShowError(string? error) =>
        MessageBox.Show(Translate(error), "670PASS Print Agent", MessageBoxButtons.OK, MessageBoxIcon.Warning);

    private string Translate(string? error) => error switch
    {
        IpcCommandHandler.AdminRequired when !_elevated =>
            "This action needs administrator rights. Use “Restart as administrator” in the tray menu, then try again.",
        IpcCommandHandler.AdminRequired => "Windows did not grant administrator rights to this process.",
        IpcClient.ServiceUnavailable => "The “670PASS Print Agent” service is not running.",
        null or "" => "The action failed.",
        _ => error,
    };

    private void RestartElevated()
    {
        try
        {
            Process.Start(new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = true, Verb = "runas" });
            ExitThread();
        }
        catch (System.ComponentModel.Win32Exception)
        {
            // the operator cancelled the UAC prompt
        }
    }
}
