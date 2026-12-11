namespace PageVoice.Core;

// Values match the Win32 MOD_* flags.
[Flags]
public enum HotkeyModifiers : uint { None = 0, Alt = 1, Control = 2, Shift = 4, Windows = 8 }

public enum HotkeyProblem { None, NeedsModifier, Duplicate, UnsupportedKey }

public sealed record Hotkey(uint Key, HotkeyModifiers Modifiers)
{
    public static readonly Hotkey DefaultReadSelection = new('R', HotkeyModifiers.Control | HotkeyModifiers.Alt);
    public static readonly Hotkey DefaultReadRegion = new('O', HotkeyModifiers.Control | HotkeyModifiers.Alt);

    private static readonly Dictionary<uint, string> KeyNames = BuildKeyNames();

    public HotkeyProblem Validate(Hotkey? other)
    {
        if (!KeyNames.ContainsKey(Key)) return HotkeyProblem.UnsupportedKey;
        if ((Modifiers & ~HotkeyModifiers.Shift) == 0) return HotkeyProblem.NeedsModifier;
        return this == other ? HotkeyProblem.Duplicate : HotkeyProblem.None;
    }

    public static string Explain(HotkeyProblem problem) => problem switch
    {
        HotkeyProblem.NeedsModifier => "Use Ctrl, Alt or the Windows key so the shortcut doesn't block typing.",
        HotkeyProblem.Duplicate => "That shortcut is already used by the other PageVoice action.",
        HotkeyProblem.UnsupportedKey => "That key can't be used for a shortcut.",
        _ => "",
    };

    public override string ToString()
    {
        var parts = new List<string>();
        if (Modifiers.HasFlag(HotkeyModifiers.Windows)) parts.Add("Win");
        if (Modifiers.HasFlag(HotkeyModifiers.Control)) parts.Add("Ctrl");
        if (Modifiers.HasFlag(HotkeyModifiers.Alt)) parts.Add("Alt");
        if (Modifiers.HasFlag(HotkeyModifiers.Shift)) parts.Add("Shift");
        parts.Add(KeyNames.GetValueOrDefault(Key, "?"));
        return string.Join('+', parts);
    }

    private static Dictionary<uint, string> BuildKeyNames()
    {
        var names = new Dictionary<uint, string>
        {
            [0x08] = "Backspace", [0x09] = "Tab", [0x0D] = "Enter", [0x1B] = "Esc", [0x20] = "Space",
            [0x21] = "Page Up", [0x22] = "Page Down", [0x23] = "End", [0x24] = "Home",
            [0x25] = "←", [0x26] = "↑", [0x27] = "→", [0x28] = "↓", [0x2D] = "Insert", [0x2E] = "Delete",
            [0xBA] = ";", [0xBB] = "=", [0xBC] = ",", [0xBD] = "-", [0xBE] = ".", [0xBF] = "/",
            [0xC0] = "`", [0xDB] = "[", [0xDC] = "\\", [0xDD] = "]", [0xDE] = "'",
        };
        for (uint c = 'A'; c <= 'Z'; c++) names[c] = ((char)c).ToString();
        for (uint c = '0'; c <= '9'; c++) names[c] = ((char)c).ToString();
        for (uint i = 0; i < 24; i++) names[0x70 + i] = $"F{i + 1}";
        return names;
    }
}
