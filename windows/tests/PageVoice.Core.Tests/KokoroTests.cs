using System.Text.Json;

namespace PageVoice.Core.Tests;

public class KokoroTests
{
    [Theory]
    [InlineData("""{"voices":["af_heart","bm_george"]}""", new[] { "af_heart", "bm_george" })]
    [InlineData("""["af_bella"]""", new[] { "af_bella" })]
    [InlineData("""{"voices":[{"id":"af_sky"},{"name":"am_adam"},7]}""", new[] { "af_sky", "am_adam" })]
    [InlineData("nope", null)]
    [InlineData("""{"other":1}""", null)]
    public void VoiceListAcceptsTheServerShapes(string json, string[]? expected) => Assert.Equal(expected, Kokoro.ParseVoices(json));

    [Fact]
    public async Task SpeechRequestPostsTextAndAClampedSpeed()
    {
        using var request = Kokoro.SpeechRequest("af_heart", "Hi", 9);
        Assert.Equal("http://127.0.0.1:8881/v1/text-to-speech/af_heart", request.RequestUri!.AbsoluteUri);
        Assert.Equal(HttpMethod.Post, request.Method);
        using var body = JsonDocument.Parse(await request.Content!.ReadAsStringAsync());
        Assert.Equal("Hi", body.RootElement.GetProperty("text").GetString());
        Assert.Equal(3.0, body.RootElement.GetProperty("speed").GetDouble());
    }
}
