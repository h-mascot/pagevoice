using System.Windows;
using Forms = System.Windows.Forms;

namespace PageVoice.App;

internal sealed class AppController : IDisposable
{
    private static readonly TimeSpan Brief = TimeSpan.FromSeconds(2.5);

    private readonly AppSettings _settings;
    private readonly HotkeyCenter _hotkeys = new();
    private readonly SystemClipboard _clipboard;
    private readonly SelectionReader _selection;
    private readonly Reader _reader;
    private readonly PlayerWindow _player;
    private readonly Forms.ContextMenuStrip _menu = new();
    private readonly Forms.NotifyIcon _tray;
    private readonly HashSet<ShortcutAction> _taken = [];
    private ShortcutsWindow? _shortcuts;
    private string[]? _kokoroVoices;
    private string? _lastText;
    private bool _busy;

    public AppController(AppSettings settings, IClipOutput? speakers = null)
    {
        _settings = settings;
        _clipboard = new SystemClipboard(_hotkeys.WindowHandle);
        _selection = new SelectionReader(_clipboard);
        var output = speakers ?? new MediaClipOutput();
        _reader = new Reader(new Dictionary<EngineId, ISentencePlayer>
        {
            [EngineId.System] = new ClipSentencePlayer(new WindowsSpeechSource(), output),
            [EngineId.Edge] = new ClipSentencePlayer(new EdgeSpeechSource(), output),
            [EngineId.Kokoro] = new ClipSentencePlayer(new KokoroSpeechSource(), output),
        });
        _player = new PlayerWindow(settings);
        _reader.Updated += _player.Render;
        _player.PauseClicked += _reader.TogglePause;
        _player.StopClicked += _reader.Stop;
        _player.CloseClicked += _reader.Stop;
        _player.CloseClicked += _player.HidePlayer;
        _player.SpeedPicked += SetSpeed;

        _menu.Opening += (_, e) =>
        {
            BuildMenu();
            e.Cancel = false;
        };
        using var icon = Application.GetResourceStream(new Uri("pack://application:,,,/PageVoice;component/app.ico")).Stream;
        _tray = new Forms.NotifyIcon
        {
            Icon = new System.Drawing.Icon(icon, Forms.SystemInformation.SmallIconSize),
            Text = "PageVoice",
            ContextMenuStrip = _menu,
        };
        _tray.MouseClick += (_, e) =>
        {
            if (e.Button != Forms.MouseButtons.Left) return;
            // Without this the menu stays open when the user clicks elsewhere.
            Native.SetForegroundWindow(_hotkeys.WindowHandle);
            _menu.Show(Forms.Cursor.Position);
        };
    }

    internal Reader Reader => _reader;
    internal PlayerWindow Player => _player;

    public void Start()
    {
        _tray.Visible = true;
        RegisterHotkeys();
        RefreshKokoroVoices();
        _player.Flash(_taken.Count > 0
            ? $"{string.Join(" and ", _taken.Select(ShortcutFor))} is used by another app. Right-click the PageVoice tray icon to change it."
            : $"PageVoice is ready. Select text and press {_settings.ReadSelectionHotkey}.", TimeSpan.FromSeconds(5));
    }

    public void Dispose()
    {
        _reader.Stop();
        _tray.Visible = false;
        _tray.Dispose();
        _menu.Dispose();
        _hotkeys.Dispose();
        _player.Close();
    }

    internal Task ReadSelectionAsync() => WhileFreeAsync(async () =>
    {
        var blocked = SelectionReader.ForegroundIsElevated();
        var text = await _selection.ReadAsync();
        if (_reader.IsActive && (text is null || text == _lastText)) _reader.Stop();
        else if (text is not null) StartReading(text);
        else _player.Flash(blocked ? "Windows doesn't let PageVoice read apps that run as administrator" : "No text selected", Brief);
    });

    internal Task ReadRegionAsync() => WhileFreeAsync(async () =>
    {
        using var region = await RegionPicker.PickAsync();
        if (region is null) return;
        _reader.Stop();
        _player.Flash("Reading text…", null);
        var text = await ScreenOcr.RecognizeAsync(region);
        if (string.IsNullOrWhiteSpace(text)) _player.Flash("No text found", Brief);
        else StartReading(text);
    });

    private async void ReadRegionFromMenu()
    {
        // Gives the menu time to fade, or it would be part of the frozen screen.
        await Task.Delay(250);
        await ReadRegionAsync();
    }

    internal void ReadClipboard()
    {
        var text = _clipboard.GetText();
        if (string.IsNullOrWhiteSpace(text)) _player.Flash("The clipboard has no text", Brief);
        else StartReading(text);
    }

    private async Task WhileFreeAsync(Func<Task> action)
    {
        if (_busy) return;
        _busy = true;
        try { await action(); }
        catch (Exception e) { _player.Flash(e.Message, TimeSpan.FromSeconds(6)); }
        finally { _busy = false; }
    }

    private async void StartReading(string text)
    {
        _lastText = text;
        try
        {
            if (!await _reader.ReadAsync(text, _settings.Engine, _settings.VoiceFor(_settings.Engine), _settings.Speed)) _player.Flash("No text to read", Brief);
        }
        catch (Exception e) { _player.Flash(e.Message, TimeSpan.FromSeconds(6)); }
    }

    private void SetSpeed(double speed)
    {
        _settings.Speed = speed;
        _reader.Speed = _settings.Speed;
        _player.ShowSpeed(_settings.Speed);
    }

    private Hotkey ShortcutFor(ShortcutAction action) =>
        action == ShortcutAction.ReadSelection ? _settings.ReadSelectionHotkey : _settings.ReadRegionHotkey;

    internal IReadOnlySet<ShortcutAction> RegisterHotkeys()
    {
        _taken.Clear();
        // Release both first, so swapping the two shortcuts doesn't look like a clash.
        _hotkeys.Suspend();
        if (!_hotkeys.Register((int)ShortcutAction.ReadSelection, _settings.ReadSelectionHotkey, () => _ = ReadSelectionAsync())) _taken.Add(ShortcutAction.ReadSelection);
        if (!_hotkeys.Register((int)ShortcutAction.ReadRegion, _settings.ReadRegionHotkey, () => _ = ReadRegionAsync())) _taken.Add(ShortcutAction.ReadRegion);
        return _taken;
    }

    private async void RefreshKokoroVoices() => _kokoroVoices = await Kokoro.ProbeVoicesAsync();

    private void ShowShortcuts()
    {
        if (_shortcuts is null)
        {
            _shortcuts = new ShortcutsWindow(_settings, _hotkeys, RegisterHotkeys);
            _shortcuts.Closed += (_, _) => _shortcuts = null;
            _shortcuts.Show();
        }
        _shortcuts.Activate();
    }

    internal Forms.ToolStripItemCollection BuildMenu()
    {
        _menu.Items.Clear();
        // Opening this menu takes focus from the app, so reading a selection only works from the keyboard.
        _menu.Items.Add(new Forms.ToolStripMenuItem($"Select text, then press {Label(ShortcutAction.ReadSelection)}") { Enabled = false });
        _menu.Items.Add(Item($"Read Screen Region\t{Label(ShortcutAction.ReadRegion)}", ReadRegionFromMenu));
        _menu.Items.Add(Item("Read Clipboard", ReadClipboard));
        if (_reader.IsActive)
        {
            _menu.Items.Add(Item(_reader.State.Phase == ReaderPhase.Paused ? "Resume" : "Pause", _reader.TogglePause));
            _menu.Items.Add(Item("Stop", _reader.Stop));
        }
        _menu.Items.Add(new Forms.ToolStripSeparator());
        _menu.Items.Add(Submenu("Voice Engine", Enum.GetValues<EngineId>().Select(EngineItem)));
        _menu.Items.Add(Submenu("Voice", VoiceItems()));
        _menu.Items.Add(Submenu("Speed", SpeedItems()));
        _menu.Items.Add(new Forms.ToolStripSeparator());
        _menu.Items.Add(Item("Keyboard Shortcuts…", ShowShortcuts));
        if (_settings.PlayerAnchor is not null) _menu.Items.Add(Item("Reset Player Position", _player.ResetPosition));
        _menu.Items.Add(new Forms.ToolStripSeparator());
        _menu.Items.Add(Item("Quit PageVoice", Application.Current is { } app ? app.Shutdown : () => { }));
        RefreshKokoroVoices();
        return _menu.Items;
    }

    private string Label(ShortcutAction action) => ShortcutFor(action) + (_taken.Contains(action) ? " (in use by another app)" : "");

    private Forms.ToolStripMenuItem EngineItem(EngineId engine)
    {
        var detail = engine switch
        {
            EngineId.Edge => "free, online",
            EngineId.Kokoro => _kokoroVoices is null ? "not running" : "local server",
            _ => "offline",
        };
        return Item($"{AppSettings.DisplayName(engine)} ({detail})", () => _settings.Engine = engine, _settings.Engine == engine);
    }

    private IEnumerable<Forms.ToolStripMenuItem> VoiceItems()
    {
        var engine = _settings.Engine;
        IEnumerable<(string? Id, string Label)> voices = engine switch
        {
            EngineId.Edge => EdgeTts.Voices.Select(v => ((string?)v.Id, v.Label)),
            EngineId.Kokoro => (_kokoroVoices is { Length: > 0 } found ? found : [Kokoro.DefaultVoice]).Select(v => ((string?)v, v)),
            _ => WindowsSpeechSource.AvailableVoices().Select(v => ((string?)v.Id, $"{v.DisplayName} ({v.Language})")).Prepend((null, "System default")),
        };
        var current = _settings.VoiceFor(engine);
        return voices.Select(v => Item(v.Label, () => _settings.SetVoice(engine, v.Id), v.Id == current));
    }

    private IEnumerable<Forms.ToolStripMenuItem> SpeedItems()
    {
        for (var speed = AppSettings.MinSpeed; speed <= AppSettings.MaxSpeed; speed += AppSettings.SpeedStep)
        {
            var choice = speed;
            yield return Item(AppSettings.SpeedLabel(choice), () => SetSpeed(choice), choice == _settings.Speed);
        }
    }

    private static Forms.ToolStripMenuItem Item(string text, Action clicked, bool isChecked = false)
    {
        var parts = text.Split('\t');
        var item = new Forms.ToolStripMenuItem(parts[0].Replace("&", "&&")) { Checked = isChecked };
        if (parts.Length > 1) item.ShortcutKeyDisplayString = parts[1];
        item.Click += (_, _) => clicked();
        return item;
    }

    private static Forms.ToolStripMenuItem Submenu(string text, IEnumerable<Forms.ToolStripMenuItem> items)
    {
        var menu = new Forms.ToolStripMenuItem(text);
        menu.DropDownItems.AddRange([.. items]);
        return menu;
    }
}
