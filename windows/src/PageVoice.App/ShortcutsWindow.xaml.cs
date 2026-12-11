using System.Windows;
using System.Windows.Input;
using System.Windows.Media;

namespace PageVoice.App;

public enum ShortcutAction { ReadSelection = 1, ReadRegion = 2 }

public partial class ShortcutsWindow : Window
{
    private readonly AppSettings _settings;
    private readonly HotkeyCenter _hotkeys;
    private readonly Func<IReadOnlySet<ShortcutAction>> _apply;
    private ShortcutAction? _recording;

    // `apply` registers the saved shortcuts and returns the ones another app already owns.
    internal ShortcutsWindow(AppSettings settings, HotkeyCenter hotkeys, Func<IReadOnlySet<ShortcutAction>> apply)
    {
        _settings = settings;
        _hotkeys = hotkeys;
        _apply = apply;
        InitializeComponent();
        PreviewKeyDown += OnKey;
        Deactivated += (_, _) => StopRecording();
        Closed += (_, _) => StopRecording();
        ShowResult(_apply());
    }

    internal void Record(ShortcutAction action)
    {
        _recording = action;
        _hotkeys.Suspend();
        ShowShortcuts();
        ShowStatus("Press the new keys. Esc cancels.", false);
    }

    internal void Accept(Hotkey candidate)
    {
        if (_recording is not { } action) return;
        var other = action == ShortcutAction.ReadSelection ? _settings.ReadRegionHotkey : _settings.ReadSelectionHotkey;
        var problem = candidate.Validate(other);
        if (problem != HotkeyProblem.None)
        {
            ShowStatus($"{candidate}: {Hotkey.Explain(problem)}", true);
            return;
        }
        if (action == ShortcutAction.ReadSelection) _settings.ReadSelectionHotkey = candidate;
        else _settings.ReadRegionHotkey = candidate;
        _recording = null;
        ShowResult(_apply());
    }

    private void OnKey(object sender, KeyEventArgs e)
    {
        if (_recording is null) return;
        e.Handled = true;
        var key = e.Key switch { Key.System => e.SystemKey, Key.ImeProcessed => e.ImeProcessedKey, _ => e.Key };
        if (key is Key.LeftCtrl or Key.RightCtrl or Key.LeftAlt or Key.RightAlt or Key.LeftShift or Key.RightShift or Key.LWin or Key.RWin) return;
        // WPF and Win32 use the same modifier bits.
        var modifiers = (HotkeyModifiers)(uint)Keyboard.Modifiers;
        if (key == Key.Escape && modifiers == HotkeyModifiers.None) StopRecording();
        else Accept(new Hotkey((uint)KeyInterop.VirtualKeyFromKey(key), modifiers));
    }

    private void StopRecording()
    {
        if (_recording is null) return;
        _recording = null;
        ShowResult(_apply());
    }

    private void ShowResult(IReadOnlySet<ShortcutAction> taken)
    {
        ShowShortcuts();
        if (taken.Count == 0)
        {
            ShowStatus("Click a shortcut, then press the new keys.", false);
            return;
        }
        var names = taken.Select(a => (a == ShortcutAction.ReadSelection ? _settings.ReadSelectionHotkey : _settings.ReadRegionHotkey).ToString());
        ShowStatus($"{string.Join(" and ", names)} won't work because another app is using it. Choose a different shortcut.", true);
    }

    private void ShowShortcuts()
    {
        SelectionButton.Content = _recording == ShortcutAction.ReadSelection ? "Type a shortcut…" : _settings.ReadSelectionHotkey.ToString();
        RegionButton.Content = _recording == ShortcutAction.ReadRegion ? "Type a shortcut…" : _settings.ReadRegionHotkey.ToString();
    }

    private void ShowStatus(string text, bool isProblem)
    {
        StatusText.Text = text;
        StatusText.Foreground = isProblem ? Brushes.Firebrick : Brushes.DimGray;
    }

    private void OnRecordSelection(object sender, RoutedEventArgs e) => Record(ShortcutAction.ReadSelection);
    private void OnRecordRegion(object sender, RoutedEventArgs e) => Record(ShortcutAction.ReadRegion);

    private void OnRestoreDefaults(object sender, RoutedEventArgs e)
    {
        _recording = null;
        _settings.ReadSelectionHotkey = Hotkey.DefaultReadSelection;
        _settings.ReadRegionHotkey = Hotkey.DefaultReadRegion;
        ShowResult(_apply());
    }
}
