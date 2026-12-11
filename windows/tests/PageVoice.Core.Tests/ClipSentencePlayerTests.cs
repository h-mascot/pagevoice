namespace PageVoice.Core.Tests;

public class ClipSentencePlayerTests
{
    private sealed class FakeSource : ISpeechSource
    {
        public readonly List<string> Requests = [];
        public Task<SpeechClip> SynthesizeAsync(string text, string? voice, double speed, CancellationToken cancel)
        {
            Requests.Add(text);
            return Task.FromResult(new SpeechClip([1], "audio/wav", [new(0, new(0, 2)), new(0.5, new(3, 2))]));
        }
    }

    private sealed class FakeOutput : IClipOutput
    {
        public Task PlayAsync(SpeechClip clip, Action onStarted, Action<double> onTime, CancellationToken cancel)
        {
            onStarted();
            foreach (var t in new[] { 0.0, 0.1, 0.5, 0.6 }) onTime(t);
            return Task.CompletedTask;
        }
        public void Pause() { }
        public void Resume() { }
        public void Stop() { }
    }

    [Fact]
    public async Task ReportsEachWordOnce()
    {
        var words = new List<TextRange>();
        await new ClipSentencePlayer(new FakeSource(), new FakeOutput()).PlayAsync("ab cd", null, 1, () => { }, words.Add, default);
        Assert.Equal([new(0, 2), new(3, 2)], words);
    }

    [Fact]
    public async Task UsesThePrefetchedClipOnlyForTheSameVoiceAndSpeed()
    {
        var source = new FakeSource();
        var player = new ClipSentencePlayer(source, new FakeOutput());
        player.Prefetch("a", null, 1);
        player.Prefetch("a", null, 1);
        await player.PlayAsync("a", null, 1, () => { }, _ => { }, default);
        Assert.Single(source.Requests);
        player.Prefetch("b", null, 1);
        await player.PlayAsync("b", null, 2, () => { }, _ => { }, default);
        Assert.Equal(3, source.Requests.Count);
    }
}
