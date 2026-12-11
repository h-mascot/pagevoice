using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using System.Windows.Automation.Text;

namespace PageVoice.App;

internal sealed class SelectionReader(IClipboard clipboard)
{
    private static readonly int[] ModifierKeys = [0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5, 0x5B, 0x5C];

    public async Task<string?> ReadAsync()
    {
        return await AutomationSelectionAsync() ?? await CopiedSelectionAsync();
    }

    internal async Task<string?> CopiedSelectionAsync()
    {
        var window = Native.GetForegroundWindow();
        var keys = SelectionCopy.KeysFor(ProcessNameOf(window), Native.ClassNameOf(window));
        if (keys == CopyKeys.None) return null;
        await ReleaseModifiersAsync();
        return await SelectionCopy.ReadAsync(clipboard, () => PressCopy(keys), TimeSpan.FromMilliseconds(600), TimeSpan.FromMilliseconds(15));
    }

    // Windows blocks normal apps from reading or typing into windows that run as administrator.
    public static bool ForegroundIsElevated()
    {
        const uint queryLimitedInformation = 0x1000, tokenQuery = 8;
        const int accessDenied = 5;
        Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out var id);
        var process = Native.OpenProcess(queryLimitedInformation, false, id);
        if (process == 0) return false;
        try
        {
            if (!Native.OpenProcessToken(process, tokenQuery, out var token)) return Marshal.GetLastPInvokeError() == accessDenied;
            Native.CloseHandle(token);
            return false;
        }
        finally { Native.CloseHandle(process); }
    }

    internal static async Task<string?> AutomationSelectionAsync()
    {
        // An app that is not responding would otherwise hold this call for many seconds.
        try { return await Task.Run(AutomationSelection).WaitAsync(TimeSpan.FromMilliseconds(700)); }
        catch (TimeoutException) { return null; }
    }

    private static string? AutomationSelection()
    {
        try
        {
            var focused = AutomationElement.FocusedElement;
            if (focused is null || focused.Current.IsPassword) return null;
            if (!focused.TryGetCurrentPattern(TextPattern.Pattern, out var pattern)) return null;
            var text = string.Join("\n", ((TextPattern)pattern).GetSelection().Select((TextPatternRange r) => r.GetText(-1)));
            return string.IsNullOrWhiteSpace(text) ? null : text;
        }
        // Apps raise all sorts of errors through accessibility; the clipboard route covers every one of them.
        catch (Exception) { return null; }
    }

    private static string? ProcessNameOf(nint window)
    {
        Native.GetWindowThreadProcessId(window, out var id);
        try
        {
            using var process = Process.GetProcessById((int)id);
            return process.ProcessName;
        }
        catch (Exception e) when (e is ArgumentException or InvalidOperationException) { return null; }
    }

    // The shortcut's own keys are still held when it fires and would turn Ctrl+C into Ctrl+Alt+C.
    private static async Task ReleaseModifiersAsync()
    {
        for (var waited = 0; waited < 600 && ModifierKeys.Any(Native.IsKeyDown); waited += 15) await Task.Delay(15);
        var held = ModifierKeys.Where(Native.IsKeyDown).Select(k => ((ushort)k, false)).ToArray();
        if (held.Length == 0) return;
        // An unassigned key first, so letting go of Alt or Win on its own doesn't open a menu.
        Native.SendKeys([(0xE8, true), (0xE8, false), .. held]);
    }

    private static void PressCopy(CopyKeys keys)
    {
        const ushort control = 0xA2, c = 0x43, insert = 0x2D;
        var key = keys == CopyKeys.CtrlInsert ? insert : c;
        Native.SendKeys((control, true), (key, true), (key, false), (control, false));
    }
}
