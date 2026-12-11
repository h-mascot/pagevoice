namespace PageVoice.App.Tests;

// Plays clips against the clock, so the app can be tested on machines without sound.
internal sealed class SilentSpeakers : IClipOutput
{
    private bool _paused;

    public async Task PlayAsync(SpeechClip clip, Action onStarted, Action<double> onTime, CancellationToken cancel)
    {
        onStarted();
        var end = clip.Words.Count > 0 ? clip.Words[^1].Start + 0.4 : 1;
        for (var time = 0.0; time < end; await Task.Delay(40, cancel))
        {
            if (_paused) continue;
            onTime(time);
            time += 0.04;
        }
    }

    public void Pause() => _paused = true;
    public void Resume() => _paused = false;
    public void Stop() => _paused = false;
}
