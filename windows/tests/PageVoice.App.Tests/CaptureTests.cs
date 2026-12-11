using System.Drawing;
using Forms = System.Windows.Forms;

namespace PageVoice.App.Tests;

public class CaptureTests
{
    private const ushort Control = 0xA2, Alt = 0xA4, Escape = 0x1B;

    [Fact]
    public Task CopyingTheSelectionPutsTextAndCustomDataBack() => Desktop.Run(async () =>
    {
        using var hotkeys = new HotkeyCenter();
        using var app = await Desktop.ShowTextApp("The selected words.");
        var before = new Forms.DataObject();
        before.SetData(Forms.DataFormats.UnicodeText, "user's clipboard");
        before.SetData(Forms.DataFormats.Html, "<b>user's</b> clipboard");
        Forms.Clipboard.SetDataObject(before, true);

        var text = await new SelectionReader(new SystemClipboard(hotkeys.WindowHandle)).CopiedSelectionAsync();

        Assert.Equal("The selected words.", text);
        Assert.Equal("user's clipboard", Forms.Clipboard.GetText());
        Assert.Contains("<b>user's</b>", Forms.Clipboard.GetText(Forms.TextDataFormat.Html));
    });

    [Fact]
    public Task AnImageOnTheClipboardSurvives() => Desktop.Run(async () =>
    {
        using var hotkeys = new HotkeyCenter();
        using var app = await Desktop.ShowTextApp("Words.");
        using (var image = new Bitmap(30, 20))
        {
            using (var g = Graphics.FromImage(image)) g.Clear(Color.Crimson);
            Forms.Clipboard.SetImage(image);
        }
        Assert.Equal("Words.", await new SelectionReader(new SystemClipboard(hotkeys.WindowHandle)).CopiedSelectionAsync());
        using var after = (Bitmap)Forms.Clipboard.GetImage()!;
        Assert.Equal(new Size(30, 20), after.Size);
        Assert.Equal(Color.Crimson.ToArgb(), after.GetPixel(5, 5).ToArgb());
    });

    [Fact]
    public Task AnEmptyClipboardStaysEmpty() => Desktop.Run(async () =>
    {
        using var hotkeys = new HotkeyCenter();
        using var app = await Desktop.ShowTextApp("Words.");
        Forms.Clipboard.Clear();
        Assert.Equal("Words.", await new SelectionReader(new SystemClipboard(hotkeys.WindowHandle)).CopiedSelectionAsync());
        Assert.False(Forms.Clipboard.ContainsText());
    });

    [Fact]
    public Task CopyingWorksWhileTheShortcutKeysAreStillHeld() => Desktop.Run(async () =>
    {
        using var hotkeys = new HotkeyCenter();
        using var app = await Desktop.ShowTextApp("Held keys.");
        Native.SendKeys((Control, true), (Alt, true));
        try { Assert.Equal("Held keys.", await new SelectionReader(new SystemClipboard(hotkeys.WindowHandle)).CopiedSelectionAsync()); }
        finally { Native.SendKeys((Alt, false), (Control, false)); }
    });

    [Fact]
    public Task AccessibilityReadsTheSelectionWithoutTheClipboard() => Desktop.Run(async () =>
    {
        using var app = await Desktop.ShowTextApp("Read through accessibility.");
        var sequence = Native.GetClipboardSequenceNumber();
        Assert.Equal("Read through accessibility.", await SelectionReader.AutomationSelectionAsync());
        Assert.Equal(sequence, Native.GetClipboardSequenceNumber());
    });

    [Fact]
    public Task DraggingABoxReturnsThatPartOfTheScreen() => Desktop.Run(async () =>
    {
        using var app = await Desktop.ShowTextApp("");
        app.Controls[0].BackColor = Color.Lime;
        app.Refresh();
        await Task.Delay(300);
        var picking = RegionPicker.PickAsync();
        await Task.Delay(300);
        await Desktop.Drag(100, 120, 300, 180);
        using var region = await picking;
        Assert.NotNull(region);
        Assert.Equal(new Size(200, 60), region.Size);
        Assert.Equal(Color.Lime.ToArgb(), region.GetPixel(100, 30).ToArgb());
    });

    [Fact]
    public Task EscapeCancelsTheRegionAndReturnsTheFocus() => Desktop.Run(async () =>
    {
        using var app = await Desktop.ShowTextApp("x");
        var picking = RegionPicker.PickAsync();
        await Task.Delay(300);
        Desktop.Screenshot("region-picker");
        Desktop.Press(Escape);
        Assert.Null(await picking);
        Assert.True(await Desktop.Until(() => Native.GetForegroundWindow() == app.Handle));
    });

    [Theory]
    [InlineData(14)]
    [InlineData(24)]
    public Task OcrReadsScreenText(int pixels) => Desktop.Run(async () =>
    {
        using var image = new Bitmap(640, 120);
        using (var g = Graphics.FromImage(image))
        using (var font = new Font("Segoe UI", pixels, GraphicsUnit.Pixel))
        {
            g.Clear(Color.White);
            g.DrawString("Reading should feel like listening.", font, Brushes.Black, 8, 8);
            g.DrawString("This is the second line.", font, Brushes.Black, 8, 8 + pixels * 1.5f);
        }
        Assert.Equal("Reading should feel like listening. This is the second line.", await ScreenOcr.RecognizeAsync(image));
    });

    [Fact]
    public Task OcrOfABlankRegionIsEmpty() => Desktop.Run(async () =>
    {
        using var image = new Bitmap(20, 10);
        Assert.Equal("", await ScreenOcr.RecognizeAsync(image));
    });
}
