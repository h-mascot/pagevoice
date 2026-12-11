using System.Windows;
using System.Windows.Interop;
using Forms = System.Windows.Forms;

namespace PageVoice.App.Tests;

public class AppTests
{
    private const ushort Control = 0xA2, Alt = 0xA4, R = 0x52, O = 0x4F;
    private const string Passage = "PageVoice reads the text you select. Press the shortcut again to stop.";

    private static Native.Rect Bounds(PlayerWindow player)
    {
        Native.GetWindowRect(new WindowInteropHelper(player).Handle, out var rect);
        return rect;
    }

    [Fact]
    public Task TheShortcutReadsTheSelectionAndStopsOnTheSecondPress() => Desktop.Run(async () =>
    {
        using var controller = new AppController(Desktop.NewSettings(), new SilentSpeakers());
        controller.Start();
        using var app = await Desktop.ShowTextApp(Passage);
        Forms.Clipboard.SetText("user's clipboard");

        Desktop.Press(Control, Alt, R);
        Assert.True(await Desktop.Until(() => controller.Reader.State is { Phase: ReaderPhase.Playing, Word: not null }), controller.Reader.State.ToString());
        Assert.Equal("PageVoice reads the text you select.", controller.Reader.State.Sentence);
        Assert.Equal(2, controller.Reader.State.Total);
        await Desktop.Until(() => controller.Reader.State.Word?.Start > 0);
        Assert.True(controller.Player.IsVisible);
        Assert.Equal(app.Handle, Native.GetForegroundWindow());
        Desktop.Screenshot("player");

        Desktop.Press(Control, Alt, R);
        Assert.True(await Desktop.Until(() => controller.Reader.State.Phase == ReaderPhase.Idle), controller.Reader.State.ToString());
        Assert.False(controller.Player.IsVisible);
        Assert.Equal("user's clipboard", Forms.Clipboard.GetText());
    });

    [Fact]
    public Task TheShortcutSwitchesToANewSelection() => Desktop.Run(async () =>
    {
        using var controller = new AppController(Desktop.NewSettings(), new SilentSpeakers());
        controller.Start();
        using var app = await Desktop.ShowTextApp(Passage);
        Desktop.Press(Control, Alt, R);
        Assert.True(await Desktop.Until(() => controller.Reader.State.Phase == ReaderPhase.Playing));
        var box = (Forms.TextBox)app.Controls[0];
        box.Text = "Something new.";
        box.SelectAll();
        Desktop.Press(Control, Alt, R);
        Assert.True(await Desktop.Until(() => controller.Reader.State is { Phase: ReaderPhase.Playing, Sentence: "Something new." }), controller.Reader.State.ToString());
    });

    [Fact]
    public Task TheRegionShortcutReadsTextOnTheScreen() => Desktop.Run(async () =>
    {
        using var controller = new AppController(Desktop.NewSettings(), new SilentSpeakers());
        controller.Start();
        using var app = await Desktop.ShowTextApp("");
        var label = new Forms.Label { Text = "Text inside the box.", Font = new System.Drawing.Font("Segoe UI", 18), Dock = Forms.DockStyle.Fill, BackColor = System.Drawing.Color.White };
        app.Controls.Add(label);
        label.BringToFront();
        app.Refresh();
        await Task.Delay(300);
        Desktop.Press(Control, Alt, O);
        await Task.Delay(500);
        var area = label.RectangleToScreen(label.ClientRectangle);
        await Desktop.Drag(area.Left + 1, area.Top + 1, area.Left + 350, area.Top + 60);
        Assert.True(await Desktop.Until(() => controller.Reader.State.Sentence == "Text inside the box."), controller.Reader.State.ToString());
    });

    [Fact]
    public Task TheTrayMenuReadsTheClipboard() => Desktop.Run(async () =>
    {
        using var controller = new AppController(Desktop.NewSettings(), new SilentSpeakers());
        controller.Start();
        Forms.Clipboard.SetText("From the clipboard.");
        var items = controller.BuildMenu().OfType<Forms.ToolStripMenuItem>().ToList();
        items.Single(i => i.Text == "Read Clipboard").PerformClick();
        Assert.True(await Desktop.Until(() => controller.Reader.State is { Phase: ReaderPhase.Playing, Sentence: "From the clipboard." }), controller.Reader.State.ToString());
        Assert.Contains(controller.BuildMenu().OfType<Forms.ToolStripMenuItem>(), i => i.Text == "Stop");
    });

    [Fact]
    public Task PausingFromTheMenuHoldsTheWord() => Desktop.Run(async () =>
    {
        using var controller = new AppController(Desktop.NewSettings(), new SilentSpeakers());
        controller.Start();
        Forms.Clipboard.SetText(Passage);
        controller.ReadClipboard();
        Assert.True(await Desktop.Until(() => controller.Reader.State.Word?.Start > 0));
        controller.BuildMenu().OfType<Forms.ToolStripMenuItem>().Single(i => i.Text == "Pause").PerformClick();
        var word = controller.Reader.State.Word;
        await Task.Delay(800);
        Assert.Equal((ReaderPhase.Paused, word), (controller.Reader.State.Phase, controller.Reader.State.Word));
        controller.BuildMenu().OfType<Forms.ToolStripMenuItem>().Single(i => i.Text == "Resume").PerformClick();
        Assert.True(await Desktop.Until(() => controller.Reader.State.Phase == ReaderPhase.Finished, 10000), controller.Reader.State.ToString());
    });

    [Fact]
    public Task WhenKokoroIsNotRunningTheWindowsVoiceTakesOver() => Desktop.Run(async () =>
    {
        var settings = Desktop.NewSettings();
        settings.Engine = EngineId.Kokoro;
        using var controller = new AppController(settings, new SilentSpeakers());
        controller.Start();
        Forms.Clipboard.SetText("Still reading.");
        controller.ReadClipboard();
        Assert.True(await Desktop.Until(() => controller.Reader.State is { Phase: ReaderPhase.Playing, Word: not null }, 10000), controller.Reader.State.ToString());
        Assert.Equal("Still reading.", controller.Reader.State.Sentence);
        Assert.Equal("Kokoro unavailable — continuing with the Windows voice", controller.Player.NoticeText.Text);
    });

    [Fact]
    public Task AShortcutIsRecordedFromTheKeyboardAndWorksStraightAway() => Desktop.Run(async () =>
    {
        const ushort k = 0x4B, escape = 0x1B;
        var settings = Desktop.NewSettings();
        using var hotkeys = new HotkeyCenter();
        var pressed = 0;
        IReadOnlySet<ShortcutAction> Apply()
        {
            hotkeys.Register(1, settings.ReadSelectionHotkey, () => pressed++);
            return new HashSet<ShortcutAction>();
        }
        var window = new ShortcutsWindow(settings, hotkeys, Apply);
        window.Show();
        var handle = new WindowInteropHelper(window).Handle;
        Desktop.Press(0x12, 0xE8);
        Native.SetForegroundWindow(handle);
        Assert.True(await Desktop.Until(() => window.IsActive));

        window.Record(ShortcutAction.ReadSelection);
        Desktop.Press(escape);
        await Task.Delay(200);
        Assert.Equal(Hotkey.DefaultReadSelection, settings.ReadSelectionHotkey);

        window.Record(ShortcutAction.ReadSelection);
        Desktop.Press(Control, Alt, k);
        Assert.True(await Desktop.Until(() => settings.ReadSelectionHotkey.ToString() == "Ctrl+Alt+K"), window.StatusText.Text);
        Assert.Equal(0, pressed);
        Desktop.Press(Control, Alt, k);
        Assert.True(await Desktop.Until(() => pressed == 1));
        window.Close();
    });

    [Fact]
    public Task MenuChoicesAreSaved() => Desktop.Run(() =>
    {
        var settings = Desktop.NewSettings();
        using var controller = new AppController(settings, new SilentSpeakers());
        Forms.ToolStripMenuItem Choice(string menu, string item) => controller.BuildMenu().OfType<Forms.ToolStripMenuItem>()
            .Single(i => i.Text == menu).DropDownItems.OfType<Forms.ToolStripMenuItem>().First(i => i.Text!.StartsWith(item));
        Assert.True(Choice("Voice Engine", "Windows voice").Checked);
        Assert.True(Choice("Voice", "System default").Checked);
        Choice("Voice Engine", "Edge TTS").PerformClick();
        Choice("Voice", "Ryan").PerformClick();
        Choice("Speed", "2.5×").PerformClick();
        Assert.Equal(EngineId.Edge, settings.Engine);
        Assert.Equal("en-GB-RyanNeural", settings.VoiceFor(EngineId.Edge));
        Assert.Equal(2.5, settings.Speed);
        Assert.True(Choice("Voice", "Ryan").Checked);
        return Task.CompletedTask;
    });

    [Fact]
    public Task AShortcutOwnedByAnotherAppIsFlagged() => Desktop.Run(() =>
    {
        using var otherApp = new HotkeyCenter();
        Assert.True(otherApp.Register(1, Hotkey.DefaultReadSelection, () => { }));
        var settings = Desktop.NewSettings();
        using var controller = new AppController(settings, new SilentSpeakers());
        controller.Start();
        Assert.Contains("is used by another app", controller.Player.MessageText.Text);
        Assert.Contains("in use by another app", controller.BuildMenu()[0].Text);

        using var hotkeys = new HotkeyCenter();
        var window = new ShortcutsWindow(settings, hotkeys, controller.RegisterHotkeys);
        Assert.Contains("won't work", window.StatusText.Text);
        window.Record(ShortcutAction.ReadSelection);
        window.Accept(new Hotkey('O', HotkeyModifiers.Control | HotkeyModifiers.Alt));
        Assert.Contains("already used", window.StatusText.Text);
        window.Accept(new Hotkey('J', HotkeyModifiers.Control | HotkeyModifiers.Alt));
        Assert.DoesNotContain("won't work", window.StatusText.Text);
        Assert.Equal("Ctrl+Alt+J", settings.ReadSelectionHotkey.ToString());
        window.Show();
        window.UpdateLayout();
        Desktop.Screenshot("shortcuts");
        window.Close();
        return Task.CompletedTask;
    });

    [Fact]
    public Task ThePlayerCanBeDraggedAndReopensInTheSamePlace() => Desktop.Run(async () =>
    {
        var settings = Desktop.NewSettings();
        var player = new PlayerWindow(settings);
        player.Render(new ReaderState(ReaderPhase.Playing, "Drag me.", 0, 2));
        await Task.Delay(200);
        var start = Bounds(player);
        var work = Forms.Screen.PrimaryScreen!.WorkingArea;
        Assert.InRange((start.Left + start.Right) / 2, work.Left + work.Width / 2 - 2, work.Left + work.Width / 2 + 2);
        Assert.True(start.Bottom <= work.Bottom);

        await Desktop.Drag(start.Left + 200, start.Top + 28, start.Left + 100, start.Top - 172);
        var moved = Bounds(player);
        Assert.Equal((start.Left - 100, start.Top - 200), (moved.Left, moved.Top));
        player.Close();

        var reopened = new PlayerWindow(settings);
        reopened.Render(new ReaderState(ReaderPhase.Playing, "Drag me.", 0, 2));
        Assert.Equal((moved.Left, moved.Bottom), (Bounds(reopened).Left, Bounds(reopened).Bottom));
        reopened.ResetPosition();
        Assert.Equal((start.Left, start.Top), (Bounds(reopened).Left, Bounds(reopened).Top));
        Assert.Null(settings.PlayerAnchor);
        reopened.Close();
    });

    [Fact]
    public Task ALongSentenceKeepsTheSpokenWordInView() => Desktop.Run(async () =>
    {
        var player = new PlayerWindow(Desktop.NewSettings());
        var sentence = string.Join(' ', Enumerable.Range(1, 90).Select(i => $"word{i}"));
        var last = sentence.IndexOf("word88", StringComparison.Ordinal);
        player.Render(new ReaderState(ReaderPhase.Playing, sentence, 0, 1, new TextRange(0, 5)));
        Assert.Equal(0, player.SentenceScroll.VerticalOffset);
        player.Render(new ReaderState(ReaderPhase.Playing, sentence, 0, 1, new TextRange(last, 6), "Edge TTS unavailable — continuing with the Windows voice"));
        await Task.Delay(200);
        Assert.True(player.SentenceScroll.VerticalOffset > 40, $"{player.SentenceScroll.VerticalOffset}");
        Desktop.Screenshot("long-sentence");
        player.Close();
    });
}
