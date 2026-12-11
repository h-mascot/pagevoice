using System.Diagnostics;

namespace PageVoice.App.Tests;

public class SpeechTests
{
    private const string Sentence = "Hello there, quiet world.";

    [Fact]
    public async Task TheWindowsVoiceSpeaksOfflineWithATimingForEveryWord()
    {
        var clip = await new WindowsSpeechSource().SynthesizeAsync(Sentence, null, 1, default);
        Assert.Equal("RIFF"u8.ToArray(), clip.Audio[..4]);
        Assert.Equal(["Hello", "there", "quiet", "world"], clip.Words.Select(w => Sentence.Substring(w.Range.Start, w.Range.Length).Trim(',', '.')));
        Assert.True(clip.Words.Zip(clip.Words.Skip(1)).All(p => p.First.Start < p.Second.Start));
    }

    [Fact]
    public async Task SpeedChangesTheLengthOfTheAudio()
    {
        var source = new WindowsSpeechSource();
        var normal = await source.SynthesizeAsync(Sentence, null, 1, default);
        var fast = await source.SynthesizeAsync(Sentence, null, 3, default);
        var slow = await source.SynthesizeAsync(Sentence, null, 0.5, default);
        Assert.True(fast.Audio.Length < normal.Audio.Length * 0.6, $"{fast.Audio.Length} vs {normal.Audio.Length}");
        Assert.True(slow.Audio.Length > normal.Audio.Length * 1.4, $"{slow.Audio.Length} vs {normal.Audio.Length}");
    }

    [Fact]
    public async Task AnUnknownVoiceFallsBackToTheDefault() =>
        Assert.NotEmpty((await new WindowsSpeechSource().SynthesizeAsync("Hi.", "removed-voice", 1, default)).Audio);

    [SoundFact]
    public Task PlaybackPausesResumesAndReachesTheEnd() => Desktop.Run(async () =>
    {
        var clip = await new WindowsSpeechSource().SynthesizeAsync(Sentence, null, 1, default);
        var output = new MediaClipOutput();
        var started = false;
        var time = 0.0;
        var playing = output.PlayAsync(clip, () => started = true, t => time = t, default);
        Assert.True(await Desktop.Until(() => started && time > 0.2), "playback did not start");
        output.Pause();
        await Task.Delay(200);
        var pausedAt = time;
        await Task.Delay(500);
        Assert.Equal(pausedAt, time);
        output.Resume();
        await playing;
        Assert.True(time > 1, $"stopped at {time}");
    });

    [SoundFact]
    public Task CancellingStopsPlaybackAtOnce() => Desktop.Run(async () =>
    {
        var clip = await new WindowsSpeechSource().SynthesizeAsync(Sentence, null, 0.5, default);
        using var cancel = new CancellationTokenSource();
        var started = false;
        var playing = new MediaClipOutput().PlayAsync(clip, () => started = true, _ => { }, cancel.Token);
        await Desktop.Until(() => started);
        var watch = Stopwatch.StartNew();
        cancel.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => playing);
        Assert.True(watch.ElapsedMilliseconds < 500);
    });

    [SoundFact]
    public Task DamagedAudioIsAnErrorNotASilentHang() => Desktop.Run(() =>
        Assert.ThrowsAsync<IOException>(() => new MediaClipOutput().PlayAsync(new SpeechClip([1, 2, 3, 4], "audio/wav", []), () => { }, _ => { }, default)));

    [Fact]
    public Task WithoutASoundDeviceTheErrorSaysSo() => Desktop.Run(async () =>
    {
        if (MediaClipOutput.HasSoundOutput) return;
        var error = await Assert.ThrowsAsync<IOException>(() => new MediaClipOutput().PlayAsync(new SpeechClip([], "audio/wav", []), () => { }, _ => { }, default));
        Assert.Contains("no sound output", error.Message);
    });
}

// Real playback needs a sound device, which GitHub's machines don't always have.
internal sealed class SoundFactAttribute : FactAttribute
{
    public SoundFactAttribute()
    {
        if (!MediaClipOutput.HasSoundOutput) Skip = "This machine has no sound device";
    }
}
