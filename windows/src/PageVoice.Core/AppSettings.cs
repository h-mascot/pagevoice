using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PageVoice.Core;

// Declaration order is the menu order: the offline default first.
public enum EngineId { System, Edge, Kokoro }

public sealed class AppSettings
{
    // The offline Windows voice, so nothing leaves the PC until the user picks another engine.
    public const EngineId DefaultEngine = EngineId.System;
    public const double MinSpeed = 0.5;
    public const double MaxSpeed = 3.0;
    public const double SpeedStep = 0.25;

    private readonly string _path;
    private readonly JsonObject _values;

    public AppSettings(string path)
    {
        _path = path;
        _values = Load(path);
    }

    public static string DefaultPath =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "PageVoice", "settings.json");

    public EngineId Engine
    {
        get => Enum.TryParse<EngineId>(Read<string>("engine"), true, out var engine) && Enum.IsDefined(engine) ? engine : DefaultEngine;
        set => Write("engine", Key(value));
    }

    public double Speed
    {
        get => NormalizeSpeed(Read<double?>("speed") ?? 1);
        set => Write("speed", NormalizeSpeed(value));
    }

    public Hotkey ReadSelectionHotkey
    {
        get => ReadHotkey("hotkey.readSelection") ?? Hotkey.DefaultReadSelection;
        set => WriteHotkey("hotkey.readSelection", value);
    }

    public Hotkey ReadRegionHotkey
    {
        get => ReadHotkey("hotkey.readRegion") ?? Hotkey.DefaultReadRegion;
        set => WriteHotkey("hotkey.readRegion", value);
    }

    // Bottom-left corner of the player in screen pixels; null means the default spot.
    public PixelPoint? PlayerAnchor
    {
        get => Read<int[]>("player.anchor") is [var x, var y] ? new PixelPoint(x, y) : null;
        set => Write("player.anchor", value is { } p ? new JsonArray(p.X, p.Y) : null);
    }

    public string? VoiceFor(EngineId engine) => Read<string>($"voice.{Key(engine)}") ?? DefaultVoice(engine);

    public void SetVoice(EngineId engine, string? voice) => Write($"voice.{Key(engine)}", voice);

    public static string? DefaultVoice(EngineId engine) => engine switch
    {
        EngineId.Edge => "en-GB-SoniaNeural",
        EngineId.Kokoro => Kokoro.DefaultVoice,
        _ => null,
    };

    public static string DisplayName(EngineId engine) => engine switch
    {
        EngineId.Edge => "Edge TTS",
        EngineId.Kokoro => "Kokoro",
        _ => "Windows voice",
    };

    public static double NormalizeSpeed(double value) => double.IsFinite(value)
        ? Math.Clamp(Math.Round(value / SpeedStep, MidpointRounding.AwayFromZero) * SpeedStep, MinSpeed, MaxSpeed)
        : 1;

    public static string SpeedLabel(double speed) => speed.ToString("0.##", CultureInfo.InvariantCulture) + "×";

    private static string Key(EngineId engine) => engine.ToString().ToLowerInvariant();

    private static JsonObject Load(string path)
    {
        try { return JsonNode.Parse(File.ReadAllText(path)) as JsonObject ?? []; }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException) { return []; }
    }

    private T? Read<T>(string key)
    {
        try { return _values[key] is { } node ? node.Deserialize<T>() : default; }
        catch (JsonException) { return default; }
    }

    private void Write(string key, JsonNode? value)
    {
        if (value is null) _values.Remove(key);
        else _values[key] = value;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_path)!);
            var temp = _path + ".tmp";
            File.WriteAllText(temp, _values.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
            File.Move(temp, _path, true);
        }
        // An unwritable folder still leaves the choice working until the app closes.
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    private Hotkey? ReadHotkey(string key)
    {
        if (Read<uint[]>(key) is not [var code, var modifiers]) return null;
        var hotkey = new Hotkey(code, (HotkeyModifiers)modifiers & (HotkeyModifiers)15);
        return hotkey.Validate(null) == HotkeyProblem.None ? hotkey : null;
    }

    private void WriteHotkey(string key, Hotkey hotkey) => Write(key, new JsonArray(hotkey.Key, (uint)hotkey.Modifiers));
}
