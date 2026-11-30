using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.Versioning;
using Pass670.PrintAgent.Printing;

namespace Pass670.PrintAgent.Windows;

/// <summary>
/// Draws the commissioning card: a hairline border on the nominal 85.6 × 53.98 mm edge, 10 mm grid
/// ticks, a 80 mm scale bar and a cross in the centre. The operator measures how far the border sits
/// from the real card edge on each side and the length of the scale bar, and enters the corrections in
/// the tray's calibration dialog (offset X/Y in mm, scale in %).
/// </summary>
[SupportedOSPlatform("windows")]
public static class CalibrationCard
{
    public static byte[] Render()
    {
        using var bitmap = new Bitmap(Cr80.WidthPx, Cr80.HeightPx, PixelFormat.Format24bppRgb);
        bitmap.SetResolution(Cr80.Dpi, Cr80.Dpi);
        using (var g = Graphics.FromImage(bitmap))
        {
            g.Clear(Color.White);
            g.SmoothingMode = SmoothingMode.None;
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            using var pen = new Pen(Color.Black, 2);
            using var red = new Pen(Color.FromArgb(200, 0, 0), 2);

            // nominal card edge
            g.DrawRectangle(pen, 1, 1, Cr80.WidthPx - 3, Cr80.HeightPx - 3);

            // 10 mm ticks along the top and left edges, labelled every 20 mm
            using var font = new Font("Arial", 22, FontStyle.Regular, GraphicsUnit.Pixel);
            for (var mm = 10; mm < Cr80.WidthMm; mm += 10)
            {
                var x = Cr80.MmToPx(mm);
                g.DrawLine(pen, x, 1, x, mm % 20 == 0 ? 40 : 24);
                if (mm % 20 == 0) g.DrawString(mm.ToString(System.Globalization.CultureInfo.InvariantCulture), font, Brushes.Black, x - 14, 44);
            }

            for (var mm = 10; mm < Cr80.HeightMm; mm += 10)
            {
                var y = Cr80.MmToPx(mm);
                g.DrawLine(pen, 1, y, mm % 20 == 0 ? 40 : 24, y);
            }

            // 80 mm scale bar (centred horizontally)
            var barLength = Cr80.MmToPx(80);
            var barX = (Cr80.WidthPx - barLength) / 2;
            var barY = Cr80.HeightPx - 140;
            g.DrawLine(red, barX, barY, barX + barLength, barY);
            g.DrawLine(red, barX, barY - 14, barX, barY + 14);
            g.DrawLine(red, barX + barLength, barY - 14, barX + barLength, barY + 14);

            // centre cross
            var cx = Cr80.WidthPx / 2;
            var cy = Cr80.HeightPx / 2 - 40;
            g.DrawLine(pen, cx - 30, cy, cx + 30, cy);
            g.DrawLine(pen, cx, cy - 30, cx, cy + 30);

            using var title = new Font("Arial", 30, FontStyle.Bold, GraphicsUnit.Pixel);
            var format = new StringFormat { Alignment = StringAlignment.Center };
            g.DrawString("670PASS printer calibration", title, Brushes.Black, new RectangleF(0, 90, Cr80.WidthPx, 40), format);
            g.DrawString("Measure the border gap to the card edge (mm)\nand the red bar length (should be 80.0 mm)", font, Brushes.Black,
                new RectangleF(0, cy + 50, Cr80.WidthPx, 80), format);
            g.DrawString("Scale bar = 80 mm", font, Brushes.DarkRed, new RectangleF(0, barY + 22, Cr80.WidthPx, 30), format);
        }

        using var stream = new MemoryStream();
        bitmap.Save(stream, ImageFormat.Png);
        return stream.ToArray();
    }
}
