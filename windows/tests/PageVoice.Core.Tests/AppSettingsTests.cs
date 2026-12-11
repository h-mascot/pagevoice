namespace PageVoice.Core.Tests;

public sealed class AppSettingsTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "pagevoice-tests-" + Guid.NewGuid().ToString("N"));
    private string File_ => Path.Combine(_dir, "settings.json");
    public void Dispose() { if (Directory.Exists(_dir)) Directory.Delete(_dir, true); }

    [Fact]
    public void DefaultsKeepTextOnThePc()
    {
        var s = new AppSettings(File_);
        Assert.Equal(EngineId.System, s.Engine);
        Assert.Equal(1.0, s.Speed);
        Assert.Null(s.VoiceFor(EngineId.System));
        Assert.Equal("en-GB-SoniaNeural", s.VoiceFor(EngineId.Edge));
        Assert.Equal("af_heart", s.VoiceFor(EngineId.Kokoro));
        Assert.Equal(Hotkey.DefaultReadSelection, s.ReadSelectionHotkey);
        Assert.Equal(Hotkey.DefaultReadRegion, s.ReadRegionHotkey);
        Assert.Null(s.PlayerAnchor);
    }

    [Fact]
    public void EverythingSurvivesARestart()
    {
        var s = new AppSettings(File_) { Engine = EngineId.Kokoro, Speed = 2.25 };
        s.SetVoice(EngineId.Kokoro, "bm_george");
        s.ReadSelectionHotkey = new Hotkey('J', HotkeyModifiers.Control | HotkeyModifiers.Shift);
        s.ReadRegionHotkey = new Hotkey('K', HotkeyModifiers.Windows | HotkeyModifiers.Alt);
        s.PlayerAnchor = new PixelPoint(-1600, 900);

        var r = new AppSettings(File_);
        Assert.Equal(EngineId.Kokoro, r.Engine);
        Assert.Equal(2.25, r.Speed);
        Assert.Equal("bm_george", r.VoiceFor(EngineId.Kokoro));
        Assert.Equal(new Hotkey('J', HotkeyModifiers.Control | HotkeyModifiers.Shift), r.ReadSelectionHotkey);
        Assert.Equal(new Hotkey('K', HotkeyModifiers.Windows | HotkeyModifiers.Alt), r.ReadRegionHotkey);
        Assert.Equal(new PixelPoint(-1600, 900), r.PlayerAnchor);

        r.PlayerAnchor = null;
        r.SetVoice(EngineId.Kokoro, null);
        var again = new AppSettings(File_);
        Assert.Null(again.PlayerAnchor);
        Assert.Equal("af_heart", again.VoiceFor(EngineId.Kokoro));
    }

    [Theory]
    [InlineData(9, 3)]
    [InlineData(0.1, 0.5)]
    [InlineData(1.3, 1.25)]
    [InlineData(double.NaN, 1)]
    public void SpeedIsClampedAndSnapped(double set, double expected) =>
        Assert.Equal(expected, new AppSettings(File_) { Speed = set }.Speed);

    [Theory]
    [InlineData("not json")]
    [InlineData("[]")]
    [InlineData("")]
    [InlineData("""{"engine":"garbage","speed":"fast","hotkey.readSelection":5,"player.anchor":[1],"hotkey.readRegion":{"key":0,"modifiers":0}}""")]
    public void DamagedSettingsFallBackToDefaults(string json)
    {
        Directory.CreateDirectory(_dir);
        File.WriteAllText(File_, json);
        var s = new AppSettings(File_);
        Assert.Equal(EngineId.System, s.Engine);
        Assert.Equal(1.0, s.Speed);
        Assert.Equal(Hotkey.DefaultReadSelection, s.ReadSelectionHotkey);
        Assert.Equal(Hotkey.DefaultReadRegion, s.ReadRegionHotkey);
        Assert.Null(s.PlayerAnchor);
        s.Speed = 2;
        Assert.Equal(2, new AppSettings(File_).Speed);
    }

    [Theory]
    [InlineData(1, "1×")]
    [InlineData(1.25, "1.25×")]
    [InlineData(1.5, "1.5×")]
    public void SpeedLabels(double speed, string expected) => Assert.Equal(expected, AppSettings.SpeedLabel(speed));
}
