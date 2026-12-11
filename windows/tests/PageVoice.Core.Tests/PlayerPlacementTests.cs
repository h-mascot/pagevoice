namespace PageVoice.Core.Tests;

public class PlayerPlacementTests
{
    private static readonly PixelRect Main = new(0, 0, 1920, 1040);
    private static readonly PixelRect Left = new(-2560, -200, 2560, 1400);
    private static readonly PixelSize Pill = new(480, 90);

    private static PixelPoint Place(PixelPoint? anchor, params PixelRect[] screens) =>
        PlayerPlacement.TopLeft(anchor, Pill, screens, Main, 72);

    [Fact]
    public void DefaultsToBottomCentre() => Assert.Equal(new PixelPoint(720, 878), Place(null, Main));

    [Fact]
    public void ASavedSpotIsUsedOnAnyMonitor()
    {
        Assert.Equal(new PixelPoint(100, 410), Place(new(100, 500), Main, Left));
        Assert.Equal(new PixelPoint(-2000, 410), Place(new(-2000, 500), Main, Left));
    }

    [Fact]
    public void ASpotHangingOffAnEdgeIsPulledBack()
    {
        Assert.Equal(new PixelPoint(1440, 950), Place(new(1800, 1080), Main));
        Assert.Equal(new PixelPoint(0, 0), Place(new(-100, 40), Main));
    }

    [Fact]
    public void AStraddlingSpotGoesToTheMonitorHoldingMostOfIt() =>
        Assert.Equal(new PixelPoint(-480, 410), Place(new(-380, 500), Main, Left));

    [Fact]
    public void AnUnpluggedMonitorFallsBackToTheDefaultSpot()
    {
        Assert.Equal(new PixelPoint(720, 878), Place(new(-2000, 500), Main));
        Assert.Equal(new PixelPoint(720, 878), Place(new(0, 0)));
    }

    [Fact]
    public void APlayerBiggerThanTheScreenIsPinnedToItsTopLeft()
    {
        var tiny = new PixelRect(0, 0, 300, 60);
        Assert.Equal(new PixelPoint(0, 0), PlayerPlacement.TopLeft(new(10, 50), Pill, [tiny], tiny, 72));
    }

    [Fact]
    public void AGrowingPlayerKeepsItsBottomEdge()
    {
        var tall = PlayerPlacement.TopLeft(new(100, 500), new(480, 130), [Main], Main, 72);
        Assert.Equal(new PixelPoint(100, 370), tall);
    }
}
