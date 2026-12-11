using System.Text;
using System.Text.Json;

namespace PageVoice.Core;

public static class Kokoro
{
    public const string DefaultVoice = "af_heart";
    private const string BaseUrl = "http://127.0.0.1:8881";
    internal static readonly HttpClient Http = new(new SocketsHttpHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(30) };

    public static string[]? ParseVoices(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            var list = document.RootElement;
            if (list.ValueKind == JsonValueKind.Object && !list.TryGetProperty("voices", out list)) return null;
            if (list.ValueKind != JsonValueKind.Array) return null;
            return [.. list.EnumerateArray().Select(VoiceId).OfType<string>()];
        }
        catch (JsonException) { return null; }
    }

    private static string? VoiceId(JsonElement item)
    {
        if (item.ValueKind == JsonValueKind.String) return item.GetString();
        if (item.ValueKind != JsonValueKind.Object) return null;
        if (!item.TryGetProperty("id", out var id) && !item.TryGetProperty("name", out id)) return null;
        return id.ValueKind == JsonValueKind.String ? id.GetString() : null;
    }

    public static HttpRequestMessage SpeechRequest(string voice, string text, double speed) =>
        new(HttpMethod.Post, $"{BaseUrl}/v1/text-to-speech/{Uri.EscapeDataString(voice)}")
        {
            Content = new StringContent(JsonSerializer.Serialize(new { text, speed = Math.Clamp(speed, 0.5, 3.0) }), Encoding.UTF8, "application/json"),
        };

    // Any HTTP answer means the server is alive; only connection errors mean it is not.
    public static async Task<string[]?> ProbeVoicesAsync()
    {
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        try
        {
            using var response = await Http.GetAsync($"{BaseUrl}/v1/voices", limit.Token).ConfigureAwait(false);
            return ParseVoices(await response.Content.ReadAsStringAsync(limit.Token).ConfigureAwait(false)) ?? [];
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException) { return null; }
    }
}

public sealed class KokoroSpeechSource : ISpeechSource
{
    public async Task<SpeechClip> SynthesizeAsync(string text, string? voice, double speed, CancellationToken cancel)
    {
        using var request = Kokoro.SpeechRequest(voice ?? Kokoro.DefaultVoice, text, speed);
        using var response = await Kokoro.Http.SendAsync(request, cancel).ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        return new SpeechClip(await response.Content.ReadAsByteArrayAsync(cancel).ConfigureAwait(false), "audio/wav", []);
    }
}
