using System.Drawing.Drawing2D;

namespace Pass670.PrintAgent.Tray;

/// <summary>Tray icons drawn in code (a printer-ish rounded square with a status dot): no binary assets to ship.</summary>
internal static class StatusIcons
{
    public static Icon For(AgentConnectionState? state, bool printerReady)
    {
        var dot = state switch
        {
            AgentConnectionState.Online when printerReady => Color.FromArgb(34, 160, 80),
            AgentConnectionState.Online => Color.FromArgb(230, 160, 20),
            AgentConnectionState.Connecting => Color.FromArgb(230, 160, 20),
            AgentConnectionState.Offline or AgentConnectionState.Revoked => Color.FromArgb(205, 50, 50),
            _ => Color.FromArgb(130, 130, 130),
        };

        using var bitmap = new Bitmap(32, 32);
        using (var g = Graphics.FromImage(bitmap))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using var body = new SolidBrush(Color.FromArgb(31, 41, 55));
            using var path = RoundedRect(new Rectangle(2, 6, 28, 22), 5);
            g.FillPath(body, path);
            using var card = new SolidBrush(Color.White);
            g.FillRectangle(card, 8, 3, 16, 12);
            using var line = new Pen(Color.FromArgb(31, 41, 55), 2);
            g.DrawLine(line, 11, 7, 21, 7);
            g.DrawLine(line, 11, 11, 18, 11);
            using var dotBrush = new SolidBrush(dot);
            using var ring = new Pen(Color.White, 2);
            g.FillEllipse(dotBrush, 18, 17, 12, 12);
            g.DrawEllipse(ring, 18, 17, 12, 12);
        }

        var handle = bitmap.GetHicon();
        try
        {
            using var temp = Icon.FromHandle(handle);
            return (Icon)temp.Clone();
        }
        finally
        {
            DestroyIcon(handle);
        }
    }

    private static GraphicsPath RoundedRect(Rectangle r, int radius)
    {
        var d = radius * 2;
        var path = new GraphicsPath();
        path.AddArc(r.X, r.Y, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    [System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(IntPtr handle);
}
