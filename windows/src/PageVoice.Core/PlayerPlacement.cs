namespace PageVoice.Core;

public readonly record struct PixelPoint(int X, int Y);

public readonly record struct PixelSize(int Width, int Height);

public readonly record struct PixelRect(int X, int Y, int Width, int Height)
{
    public int Right => X + Width;
    public int Bottom => Y + Height;

    public long OverlapArea(PixelRect other)
    {
        long width = Math.Min(Right, other.Right) - Math.Max(X, other.X);
        long height = Math.Min(Bottom, other.Bottom) - Math.Max(Y, other.Y);
        return width > 0 && height > 0 ? width * height : 0;
    }
}

public static class PlayerPlacement
{
    // The anchor is the bottom-left corner, so the player grows upward when a sentence wraps.
    public static PixelPoint TopLeft(PixelPoint? anchor, PixelSize size, IReadOnlyList<PixelRect> screens, PixelRect fallback, int bottomInset)
    {
        if (anchor is { } a)
        {
            var wanted = new PixelRect(a.X, a.Y - size.Height, size.Width, size.Height);
            var best = screens.OrderByDescending(wanted.OverlapArea).FirstOrDefault();
            if (wanted.OverlapArea(best) > 0) return Clamp(wanted, best);
        }
        var centred = new PixelRect(fallback.X + (fallback.Width - size.Width) / 2, fallback.Bottom - bottomInset - size.Height, size.Width, size.Height);
        return Clamp(centred, fallback);
    }

    private static PixelPoint Clamp(PixelRect rect, PixelRect screen) => new(
        Math.Max(screen.X, Math.Min(rect.X, screen.Right - rect.Width)),
        Math.Max(screen.Y, Math.Min(rect.Y, screen.Bottom - rect.Height)));
}
