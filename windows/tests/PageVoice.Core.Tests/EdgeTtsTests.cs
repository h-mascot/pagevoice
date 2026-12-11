using System.Text;

namespace PageVoice.Core.Tests;

public class EdgeTtsTests
{
    // The same vectors as lib/pv-utils.test.js and the Mac checks.
    [Theory]
    [InlineData(0, "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6")]
    [InlineData(1, "52BC7A17B50DFEC9-28C4394775C8751CD2F6859C030C06DB1489ACAB3B3A7651831FC26895177ED6")]
    [InlineData(1700000000, "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2")]
    [InlineData(1764348000, "CE6CB15D565ED5CC-E4C76B08A338E9F8E18D33148F6F63F45540A46134458B44EE310124C15E3DA0")]
    [InlineData(1764355199, "D8C6CFE92D7FC7A1-7DE2C77B8F5A39184D73CB21EB88D86C196A90F790A5F11BADA32A892833A51B")]
    [InlineData(1764355200, "2531DFED1254345B-83096D256CA5F4A0725FD0A3210C15A734C3B7F0241A7AAB773E350C3F6386C4")]
    [InlineData(4102444800, "DD230DB44FEE2FD7-DA0D4FA797866E36C992FABB81DD2F9DB37EB74D675D63228277003DCD3F9F8C")]
    public void TokenMatchesTheReferenceVectors(double unixSeconds, string expected) =>
        Assert.Equal(expected, EdgeTts.SecMsGec(unixSeconds));

    [Fact]
    public void TokenChangesEveryFiveMinutesAndFloorsFractions()
    {
        Assert.Equal(EdgeTts.SecMsGec(1764348000), EdgeTts.SecMsGec(1764348299));
        Assert.NotEqual(EdgeTts.SecMsGec(1764348000), EdgeTts.SecMsGec(1764348300));
        Assert.Equal(EdgeTts.SecMsGec(1764348000), EdgeTts.SecMsGec(1764348000.987));
    }

    [Fact]
    public void SynthesisUrlCarriesConnectionIdTokenAndVersion()
    {
        var url = EdgeTts.SynthesisUrl("abc", 1764348000).AbsoluteUri;
        Assert.StartsWith("wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4&ConnectionId=abc&", url);
        Assert.Contains($"&Sec-MS-GEC={EdgeTts.SecMsGec(1764348000)}", url);
        Assert.EndsWith("&Sec-MS-GEC-Version=2-143.0.3650.75", url);
    }

    [Fact]
    public void ConnectionIdsAre32LowercaseHexCharacters()
    {
        Assert.Matches("^[0-9a-f]{32}$", EdgeTts.ConnectionId());
        Assert.NotEqual(EdgeTts.ConnectionId(), EdgeTts.ConnectionId());
    }

    [Fact]
    public void UserAgentMatchesTheExtensionRule()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "rules", "edge-tts-user-agent.json"))) dir = dir.Parent;
        Assert.NotNull(dir);
        Assert.Contains(EdgeTts.UserAgent, File.ReadAllText(Path.Combine(dir.FullName, "rules", "edge-tts-user-agent.json")));
    }

    [Theory]
    [InlineData(1, "+0%")]
    [InlineData(1.5, "+50%")]
    [InlineData(0.75, "-25%")]
    [InlineData(3, "+200%")]
    public void SpeedBecomesAProsodyRate(double speed, string expected) => Assert.Equal(expected, EdgeTts.ProsodyRate(speed));

    [Fact]
    public void SsmlEscapesTheText()
    {
        Assert.Equal("Tom &amp; &quot;Jerry&quot; &lt;b&gt;&apos;x&apos;&lt;/b&gt;", EdgeTts.EscapeXml("Tom & \"Jerry\" <b>'x'</b>"));
        Assert.Equal("ab", EdgeTts.EscapeXml("a\u0001b"));
        var msg = EdgeTts.SsmlMessage("rid", "en-GB-SoniaNeural", "A < B", 2, "T");
        Assert.StartsWith("X-RequestId:rid\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:T\r\nPath:ssml\r\n\r\n", msg);
        Assert.Contains("<voice name='en-GB-SoniaNeural'><prosody rate='+100%'>A &lt; B</prosody></voice></speak>", msg);
    }

    [Fact]
    public void ConfigAsksForWordBoundariesAndMp3()
    {
        var msg = EdgeTts.ConfigMessage("T");
        Assert.StartsWith("X-Timestamp:T\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n", msg);
        Assert.Contains("\"wordBoundaryEnabled\":\"true\"", msg);
        Assert.Contains("audio-24khz-48kbitrate-mono-mp3", msg);
    }

    [Fact]
    public void TextFramesAreParsed()
    {
        Assert.True(EdgeTts.ParseTextFrame("X-RequestId:1\r\nPath:turn.end\r\n\r\n{}").TurnEnd);
        var frame = EdgeTts.ParseTextFrame("X-RequestId:1\r\nPath:audio.metadata\r\n\r\n" +
            """{"Metadata":[{"Type":"WordBoundary","Data":{"Offset":1000000,"Duration":2500000,"text":{"Text":"Hello"}}},{"Type":"SentenceBoundary","Data":{"Offset":0}}]}""");
        Assert.Equal([new WordBoundary(0.1, "Hello")], frame.Words);
        Assert.Empty(EdgeTts.ParseTextFrame("Path:audio.metadata\r\n\r\n{not json").Words);
        Assert.Empty(EdgeTts.ParseTextFrame("Path:audio.metadata\r\n\r\n{\"Metadata\":[{\"Type\":\"WordBoundary\"}]}").Words);
        Assert.False(EdgeTts.ParseTextFrame("Path:turn.start\r\n\r\n{}").TurnEnd);
    }

    [Fact]
    public void BinaryFramesCarryAudioAfterTheHeader()
    {
        var header = Encoding.UTF8.GetBytes("X-RequestId:1\r\nPath:audio\r\n");
        byte[] prefix = [(byte)(header.Length >> 8), (byte)header.Length, .. header];
        Assert.Equal([1, 2, 3], EdgeTts.ParseBinaryFrame([.. prefix, 1, 2, 3]).ToArray());
        Assert.Empty(EdgeTts.ParseBinaryFrame(prefix).ToArray());
        Assert.Empty(EdgeTts.ParseBinaryFrame([0]).ToArray());
        Assert.Empty(EdgeTts.ParseBinaryFrame([0, 200, 1, 2]).ToArray());
    }

    [Fact]
    public void WordBoundariesMapOntoTheSentence()
    {
        var marks = WordTimeline.Locate("Hello there, world. Hello!",
        [
            new(0.0, "Hello"), new(0.3, "there"), new(0.6, "missing"), new(0.9, "world"), new(1.2, "Hello"),
        ]);
        var timeline = new WordTimeline(marks);
        Assert.Null(timeline.RangeAt(-1));
        Assert.Equal(new TextRange(0, 5), timeline.RangeAt(0.05));
        Assert.Equal(new TextRange(6, 5), timeline.RangeAt(0.5));
        Assert.Equal(new TextRange(13, 5), timeline.RangeAt(1.0));
        Assert.Equal(new TextRange(20, 5), timeline.RangeAt(5));
    }
}
