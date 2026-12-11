namespace PageVoice.Core;

public sealed record ClipboardEntry(uint Format, byte[] Data);

public sealed record ClipboardSnapshot(IReadOnlyList<ClipboardEntry> Entries);

public interface IClipboard
{
    uint SequenceNumber { get; }
    ClipboardSnapshot? Snapshot();
    bool Restore(ClipboardSnapshot snapshot);
    string? GetText();
}

public enum CopyKeys { None, CtrlC, CtrlInsert }

public static class SelectionCopy
{
    private static readonly HashSet<string> Terminals = new(StringComparer.OrdinalIgnoreCase)
    {
        "WindowsTerminal", "OpenConsole", "conhost", "cmd", "powershell", "pwsh", "wsl", "bash", "mintty", "putty", "kitty",
        "alacritty", "wezterm-gui", "Hyper", "Tabby", "ConEmu", "ConEmu64", "Warp", "MobaXterm", "SecureCRT",
    };

    private static readonly HashSet<string> TerminalWindowClasses = new(StringComparer.OrdinalIgnoreCase)
    {
        "ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS", "mintty", "PuTTY",
    };

    private static readonly HashSet<string> EditorsWithTerminals = new(StringComparer.OrdinalIgnoreCase)
    {
        "Code", "Code - Insiders", "VSCodium", "Cursor", "Windsurf", "devenv", "zed", "idea64", "pycharm64", "webstorm64",
        "rider64", "clion64", "goland64", "phpstorm64", "rubymine64", "datagrip64", "studio64",
    };

    // Ctrl+C with nothing selected would interrupt whatever is running in a terminal.
    public static CopyKeys KeysFor(string? processName, string? windowClass)
    {
        if (windowClass is not null && TerminalWindowClasses.Contains(windowClass)) return CopyKeys.None;
        if (processName is null) return CopyKeys.CtrlC;
        if (Terminals.Contains(processName)) return CopyKeys.None;
        return EditorsWithTerminals.Contains(processName) ? CopyKeys.CtrlInsert : CopyKeys.CtrlC;
    }

    // Presses copy, waits for the text to arrive, then puts the user's previous clipboard back.
    public static async Task<string?> ReadAsync(IClipboard clipboard, Action sendCopy, TimeSpan timeout, TimeSpan poll)
    {
        if (clipboard.Snapshot() is not { } saved) return null;
        var before = clipboard.SequenceNumber;
        sendCopy();

        var deadline = DateTime.UtcNow + timeout;
        string? text = null;
        while (text is null && DateTime.UtcNow < deadline)
        {
            await Task.Delay(poll);
            if (clipboard.SequenceNumber != before) text = clipboard.GetText();
        }
        if (clipboard.SequenceNumber == before) return null;

        for (var attempt = 0; attempt < 5 && !clipboard.Restore(saved); attempt++) await Task.Delay(poll);
        return string.IsNullOrWhiteSpace(text) ? null : text;
    }
}
