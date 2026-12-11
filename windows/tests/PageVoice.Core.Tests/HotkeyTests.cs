namespace PageVoice.Core.Tests;

public class HotkeyTests
{
    [Fact]
    public void Defaults()
    {
        Assert.Equal("Ctrl+Alt+R", Hotkey.DefaultReadSelection.ToString());
        Assert.Equal("Ctrl+Alt+O", Hotkey.DefaultReadRegion.ToString());
    }

    [Fact]
    public void DisplayNames()
    {
        Assert.Equal("Win+Ctrl+Alt+Shift+R", new Hotkey('R', HotkeyModifiers.Windows | HotkeyModifiers.Shift | HotkeyModifiers.Alt | HotkeyModifiers.Control).ToString());
        Assert.Equal("Alt+F1", new Hotkey(0x70, HotkeyModifiers.Alt).ToString());
        Assert.Equal("Ctrl+Space", new Hotkey(0x20, HotkeyModifiers.Control).ToString());
    }

    [Fact]
    public void Validation()
    {
        Assert.Equal(HotkeyProblem.NeedsModifier, new Hotkey('O', HotkeyModifiers.None).Validate(null));
        Assert.Equal(HotkeyProblem.NeedsModifier, new Hotkey('O', HotkeyModifiers.Shift).Validate(null));
        Assert.Equal(HotkeyProblem.None, new Hotkey('O', HotkeyModifiers.Alt).Validate(null));
        Assert.Equal(HotkeyProblem.Duplicate, Hotkey.DefaultReadRegion.Validate(Hotkey.DefaultReadRegion));
        Assert.Equal(HotkeyProblem.UnsupportedKey, new Hotkey(0xFFFF, HotkeyModifiers.Alt).Validate(null));
        Assert.Equal(HotkeyProblem.UnsupportedKey, new Hotkey(0x11, HotkeyModifiers.Control).Validate(null));
    }
}
