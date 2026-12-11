using System.Globalization;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Xml;

namespace PageVoice.Core;

public readonly record struct WordBoundary(double Offset, string Text);

public sealed record EdgeTextFrame(bool TurnEnd, IReadOnlyList<WordBoundary> Words);

public static class EdgeTts
{
    public const string TrustedClientToken = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
    public const string SecMsGecVersion = "2-143.0.3650.75";
    // Must stay in sync with rules/edge-tts-user-agent.json: Microsoft rejects non-Edge user agents.
    public const string UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
    private const string BaseUrl = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=" + TrustedClientToken;

    public static readonly IReadOnlyList<(string Id, string Label)> Voices =
    [
        ("en-GB-SoniaNeural", "Sonia — British female"),
        ("en-GB-RyanNeural", "Ryan — British male"),
        ("en-US-JennyNeural", "Jenny — US female"),
        ("en-US-GuyNeural", "Guy — US male"),
        ("en-US-AriaNeural", "Aria — US female, conversational"),
        ("en-AU-NatashaNeural", "Natasha — Australian female"),
        ("en-AU-WilliamNeural", "William — Australian male"),
    ];

    public static string SecMsGec(double unixSeconds) => EdgeToken.Create(unixSeconds, TrustedClientToken);

    public static Uri SynthesisUrl(string connectionId, double unixSeconds) =>
        new($"{BaseUrl}&ConnectionId={connectionId}&Sec-MS-GEC={SecMsGec(unixSeconds)}&Sec-MS-GEC-Version={SecMsGecVersion}");

    // A dashed UUID passes the handshake but then gets a 1002 protocol error.
    public static string ConnectionId() => Guid.NewGuid().ToString("N");

    public static string EscapeXml(string text) =>
        string.Concat(text.Where(c => XmlConvert.IsXmlChar(c) || char.IsSurrogate(c)))
            .Replace("&", "&amp;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\"", "&quot;").Replace("'", "&apos;");

    public static string ProsodyRate(double speed)
    {
        var percent = (int)Math.Round((speed - 1) * 100, MidpointRounding.AwayFromZero);
        return (percent >= 0 ? "+" : "") + percent.ToString(CultureInfo.InvariantCulture) + "%";
    }

    public static string ConfigMessage(string timestamp) =>
        $"X-Timestamp:{timestamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n" +
        """{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"true"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}""";

    public static string SsmlMessage(string requestId, string voice, string text, double speed, string timestamp) =>
        $"X-RequestId:{requestId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{timestamp}\r\nPath:ssml\r\n\r\n" +
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
        $"<voice name='{voice}'><prosody rate='{ProsodyRate(speed)}'>{EscapeXml(text)}</prosody></voice></speak>";

    public static EdgeTextFrame ParseTextFrame(string frame)
    {
        var split = frame.IndexOf("\r\n\r\n", StringComparison.Ordinal);
        var headers = split < 0 ? frame : frame[..split];
        if (headers.Contains("Path:turn.end")) return new(true, []);
        if (split < 0 || !headers.Contains("Path:audio.metadata")) return new(false, []);
        var words = new List<WordBoundary>();
        try
        {
            using var json = JsonDocument.Parse(frame[(split + 4)..]);
            foreach (var item in json.RootElement.GetProperty("Metadata").EnumerateArray())
            {
                if (item.GetProperty("Type").GetString() != "WordBoundary") continue;
                var data = item.GetProperty("Data");
                words.Add(new(data.GetProperty("Offset").GetDouble() / 10_000_000, data.GetProperty("text").GetProperty("Text").GetString() ?? ""));
            }
        }
        // Word timings only drive highlighting, so a malformed frame must not stop the audio.
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException) { }
        return new(false, words);
    }

    public static ReadOnlySpan<byte> ParseBinaryFrame(ReadOnlySpan<byte> frame)
    {
        if (frame.Length < 2) return [];
        var headerLength = frame[0] << 8 | frame[1];
        if (frame.Length < 2 + headerLength) return [];
        return Encoding.UTF8.GetString(frame.Slice(2, headerLength)).Contains("Path:audio") ? frame[(2 + headerLength)..] : [];
    }
}

public sealed class EdgeSpeechSource : ISpeechSource
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(15);

    public async Task<SpeechClip> SynthesizeAsync(string text, string? voice, double speed, CancellationToken cancel)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        limit.CancelAfter(Timeout);
        try
        {
            return await RequestAsync(text, voice ?? AppSettings.DefaultVoice(EngineId.Edge)!, speed, limit.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (!cancel.IsCancellationRequested)
        {
            throw new TimeoutException("Edge TTS timed out");
        }
    }

    private static async Task<SpeechClip> RequestAsync(string text, string voice, double speed, CancellationToken cancel)
    {
        using var socket = new ClientWebSocket();
        socket.Options.SetRequestHeader("User-Agent", EdgeTts.UserAgent);
        socket.Options.SetRequestHeader("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold");
        socket.Options.SetRequestHeader("Pragma", "no-cache");
        socket.Options.SetRequestHeader("Cache-Control", "no-cache");
        var now = DateTimeOffset.UtcNow;
        await socket.ConnectAsync(EdgeTts.SynthesisUrl(EdgeTts.ConnectionId(), now.ToUnixTimeMilliseconds() / 1000.0), cancel).ConfigureAwait(false);

        var timestamp = now.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
        await SendAsync(socket, EdgeTts.ConfigMessage(timestamp), cancel).ConfigureAwait(false);
        await SendAsync(socket, EdgeTts.SsmlMessage(EdgeTts.ConnectionId(), voice, text, speed, timestamp), cancel).ConfigureAwait(false);

        using var audio = new MemoryStream();
        var words = new List<WordBoundary>();
        var buffer = new byte[16 * 1024];
        using var message = new MemoryStream();
        while (true)
        {
            message.SetLength(0);
            WebSocketReceiveResult part;
            do
            {
                part = await socket.ReceiveAsync(buffer, cancel).ConfigureAwait(false);
                message.Write(buffer, 0, part.Count);
            } while (!part.EndOfMessage);

            if (part.MessageType == WebSocketMessageType.Close) throw new IOException("Edge TTS closed the connection early");
            var bytes = message.GetBuffer().AsSpan(0, (int)message.Length);
            if (part.MessageType == WebSocketMessageType.Binary)
            {
                audio.Write(EdgeTts.ParseBinaryFrame(bytes));
                continue;
            }
            var frame = EdgeTts.ParseTextFrame(Encoding.UTF8.GetString(bytes));
            words.AddRange(frame.Words);
            if (!frame.TurnEnd) continue;
            if (audio.Length == 0) throw new IOException("Edge TTS returned no audio");
            return new SpeechClip(audio.ToArray(), "audio/mpeg", WordTimeline.Locate(text, words));
        }
    }

    private static Task SendAsync(ClientWebSocket socket, string text, CancellationToken cancel) =>
        socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, cancel);
}
