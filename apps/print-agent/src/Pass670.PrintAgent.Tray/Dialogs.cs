using Pass670.PrintAgent.Configuration;

namespace Pass670.PrintAgent.Tray;

/// <summary>Small code-built dialog base: consistent font, padding and OK/Cancel handling.</summary>
internal abstract class DialogBase : Form
{
    protected readonly TableLayoutPanel Grid = new()
    {
        Dock = DockStyle.Top,
        AutoSize = true,
        ColumnCount = 2,
        Padding = new Padding(16, 16, 16, 8),
    };

    protected readonly Button Ok = new() { Text = "OK", DialogResult = DialogResult.OK, AutoSize = true };
    protected readonly Button Cancel = new() { Text = "Cancel", DialogResult = DialogResult.Cancel, AutoSize = true };

    protected DialogBase(string title, int width = 460)
    {
        Text = title;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = MinimizeBox = false;
        ShowInTaskbar = true;
        StartPosition = FormStartPosition.CenterScreen;
        Font = SystemFonts.MessageBoxFont ?? Font;
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(width, 200);
        Grid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        Grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));

        var buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Padding = new Padding(12) };
        buttons.Controls.AddRange([Cancel, Ok]);
        Controls.Add(Grid);
        Controls.Add(buttons);
        AcceptButton = Ok;
        CancelButton = Cancel;
    }

    protected T AddRow<T>(string label, T control) where T : Control
    {
        var row = Grid.RowCount++;
        Grid.Controls.Add(new Label { Text = label, AutoSize = true, Anchor = AnchorStyles.Left, Margin = new Padding(0, 6, 12, 6) }, 0, row);
        control.Dock = DockStyle.Fill;
        control.Margin = new Padding(0, 3, 0, 3);
        Grid.Controls.Add(control, 1, row);
        return control;
    }

    protected void AddNote(string text)
    {
        var row = Grid.RowCount++;
        var note = new Label { Text = text, AutoSize = true, MaximumSize = new Size(ClientSize.Width - 40, 0), ForeColor = SystemColors.GrayText, Margin = new Padding(0, 8, 0, 4) };
        Grid.Controls.Add(note, 0, row);
        Grid.SetColumnSpan(note, 2);
    }

    protected override void OnShown(EventArgs e)
    {
        base.OnShown(e);
        ClientSize = new Size(ClientSize.Width, Grid.Height + 60);
    }
}

internal sealed class PairDialog : DialogBase
{
    private readonly TextBox _server = new() { PlaceholderText = "https://670pass.example.org" };
    private readonly TextBox _code = new() { PlaceholderText = "XXXX-XXXX-XXXX", CharacterCasing = CharacterCasing.Upper, MaxLength = 14 };

    public PairDialog(string? currentServer)
        : base("Pair with 670PASS")
    {
        AddRow("Server address", _server).Text = currentServer ?? "";
        AddRow("Pairing code", _code);
        AddNote("In the Backoffice open Print → Agents → Add agent, then type the code shown there (valid for 15 minutes).");
        Ok.Text = "Pair";
    }

    public string ServerUrl => _server.Text.Trim();

    public string Code => _code.Text.Trim();
}

internal sealed class CalibrationDialog : DialogBase
{
    private readonly NumericUpDown _x = Mm(-3, 3, 0.05m);
    private readonly NumericUpDown _y = Mm(-3, 3, 0.05m);
    private readonly NumericUpDown _scale = Mm(95, 105, 0.05m);
    private readonly Button _test = new() { Text = "Print calibration card", AutoSize = true };

    public CalibrationDialog(CalibrationOptions current, Func<Task<string?>> printTestCard)
        : base("Printer calibration")
    {
        AddRow("Offset X (mm)", _x).Value = (decimal)current.OffsetXMm;
        AddRow("Offset Y (mm)", _y).Value = (decimal)current.OffsetYMm;
        AddRow("Scale (%)", _scale).Value = (decimal)current.ScalePercent;
        AddRow("", _test);
        AddNote("1. Print the calibration card.  2. Measure the gap between the printed border and the card edge: " +
                "enter a positive offset to move the artwork right/down, negative left/up.  3. If the red bar is not exactly " +
                "80 mm, set Scale = 100 × 80 ÷ measured length.");
        Ok.Text = "Save";
        _test.Click += async (_, _) =>
        {
            _test.Enabled = false;
            try
            {
                if (Persist is not null) await Persist(Value); // print with the values currently on screen
                var error = await printTestCard();
                if (error is not null) MessageBox.Show(this, error, Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            finally
            {
                _test.Enabled = true;
            }
        };
    }

    /// <summary>Raised when the operator asks to print the card with the values on screen.</summary>
    public Func<CalibrationOptions, Task>? Persist { get; set; }

    public CalibrationOptions Value => new((double)_x.Value, (double)_y.Value, (double)_scale.Value);

    private static NumericUpDown Mm(decimal min, decimal max, decimal step) => new()
    {
        Minimum = min,
        Maximum = max,
        Increment = step,
        DecimalPlaces = 2,
        Value = min <= 0 && max >= 0 ? 0 : 100,
        Width = 120,
        Anchor = AnchorStyles.Left,
        Dock = DockStyle.None,
    };
}
