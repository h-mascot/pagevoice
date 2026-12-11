using System.Windows.Interop;

namespace PageVoice.App;

// Owns the hidden window that receives global shortcuts and holds the clipboard while it is written.
internal sealed class HotkeyCenter : IDisposable
{
    private readonly HwndSource _window = new(new HwndSourceParameters("PageVoice") { ParentWindow = Native.HWND_MESSAGE, WindowStyle = 0 });
    private readonly Dictionary<int, (Hotkey Hotkey, Action Pressed)> _hotkeys = [];

    public HotkeyCenter() => _window.AddHook(OnMessage);

    public nint WindowHandle => _window.Handle;

    // Returns false when another app already owns the shortcut.
    public bool Register(int id, Hotkey hotkey, Action pressed)
    {
        Native.UnregisterHotKey(_window.Handle, id);
        _hotkeys[id] = (hotkey, pressed);
        return Activate(id);
    }

    // Lets the shortcuts window record a combination that is currently registered.
    public void Suspend()
    {
        foreach (var id in _hotkeys.Keys) Native.UnregisterHotKey(_window.Handle, id);
    }

    public void Resume()
    {
        foreach (var id in _hotkeys.Keys) Activate(id);
    }

    public void Dispose()
    {
        Suspend();
        _window.Dispose();
    }

    private bool Activate(int id)
    {
        var hotkey = _hotkeys[id].Hotkey;
        return Native.RegisterHotKey(_window.Handle, id, (uint)hotkey.Modifiers | Native.MOD_NOREPEAT, hotkey.Key);
    }

    private nint OnMessage(nint window, int message, nint wParam, nint lParam, ref bool handled)
    {
        if (message != Native.WM_HOTKEY || !_hotkeys.TryGetValue((int)wParam, out var entry)) return 0;
        handled = true;
        entry.Pressed();
        return 0;
    }
}
