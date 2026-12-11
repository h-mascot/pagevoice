using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;

namespace PageVoice.App;

internal static class ScreenOcr
{
    private const int Margin = 16;

    public static async Task<string> RecognizeAsync(Bitmap region)
    {
        var engine = OcrEngine.TryCreateFromUserProfileLanguages()
            ?? throw new InvalidOperationException("Windows has no text-recognition language installed. Add one in Settings → Time & language → Language.");
        using var image = Prepare(region, (int)OcrEngine.MaxImageDimension);
        using var pixels = ToSoftwareBitmap(image);
        var result = await engine.RecognizeAsync(pixels);
        return OcrText.Join(result.Lines.Select(line => new Core.OcrLine(
            line.Text,
            line.Words.Min(w => w.BoundingRect.Left), line.Words.Min(w => w.BoundingRect.Top),
            line.Words.Max(w => w.BoundingRect.Right), line.Words.Max(w => w.BoundingRect.Bottom))));
    }

    // Windows OCR misses small screen text and text touching the edge, so enlarge it and add a margin.
    private static Bitmap Prepare(Bitmap region, int maxSide)
    {
        var scale = Math.Min(2.0, (double)(maxSide - 2 * Margin) / Math.Max(region.Width, region.Height));
        int width = Math.Max(1, (int)(region.Width * scale)), height = Math.Max(1, (int)(region.Height * scale));
        var image = new Bitmap(width + 2 * Margin, height + 2 * Margin, PixelFormat.Format32bppPArgb);
        using var graphics = Graphics.FromImage(image);
        graphics.Clear(region.GetPixel(0, 0));
        graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
        graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
        graphics.DrawImage(region, new Rectangle(Margin, Margin, width, height));
        return image;
    }

    private static SoftwareBitmap ToSoftwareBitmap(Bitmap image)
    {
        var data = image.LockBits(new Rectangle(Point.Empty, image.Size), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
        try
        {
            var bytes = new byte[image.Width * image.Height * 4];
            for (var y = 0; y < image.Height; y++)
                System.Runtime.InteropServices.Marshal.Copy(data.Scan0 + y * data.Stride, bytes, y * image.Width * 4, image.Width * 4);
            return SoftwareBitmap.CreateCopyFromBuffer(bytes.AsBuffer(), BitmapPixelFormat.Bgra8, image.Width, image.Height, BitmapAlphaMode.Premultiplied);
        }
        finally { image.UnlockBits(data); }
    }
}
