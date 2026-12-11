namespace PageVoice.Core;

public readonly record struct WordMark(double Start, TextRange Range);

public sealed record SpeechClip(byte[] Audio, string ContentType, IReadOnlyList<WordMark> Words);

public interface ISpeechSource
{
    Task<SpeechClip> SynthesizeAsync(string text, string? voice, double speed, CancellationToken cancel);
}

public interface IClipOutput
{
    Task PlayAsync(SpeechClip clip, Action onStarted, Action<double> onTime, CancellationToken cancel);
    void Pause();
    void Resume();
    void Stop();
}

public interface ISentencePlayer
{
    Task PlayAsync(string text, string? voice, double speed, Action onStarted, Action<TextRange> onWord, CancellationToken cancel);
    void Prefetch(string text, string? voice, double speed);
    void Pause();
    void Resume();
    void Stop();
}

public sealed class WordTimeline(IReadOnlyList<WordMark> marks)
{
    public TextRange? RangeAt(double time)
    {
        TextRange? current = null;
        foreach (var mark in marks)
        {
            if (mark.Start > time) break;
            current = mark.Range;
        }
        return current;
    }

    public static List<WordMark> Locate(string sentence, IEnumerable<WordBoundary> words)
    {
        var cursor = 0;
        var marks = new List<WordMark>();
        foreach (var word in words)
        {
            if (word.Text.Length == 0) continue;
            var found = sentence.IndexOf(word.Text, cursor, StringComparison.Ordinal);
            if (found < 0) continue;
            marks.Add(new WordMark(word.Offset, new TextRange(found, word.Text.Length)));
            cursor = found + word.Text.Length;
        }
        return marks;
    }
}

public sealed class ClipSentencePlayer(ISpeechSource source, IClipOutput output) : ISentencePlayer
{
    private sealed record Pending((string, string?, double) Key, Task<SpeechClip> Clip, CancellationTokenSource Cancel);

    private Pending? _next;

    public void Prefetch(string text, string? voice, double speed)
    {
        var key = (text, voice, speed);
        if (_next?.Key == key) return;
        DropPrefetch();
        var cancel = new CancellationTokenSource();
        var clip = source.SynthesizeAsync(text, voice, speed, cancel.Token);
        // Observed here so a failed prefetch that is never played cannot surface as an unhandled exception.
        _ = clip.ContinueWith(t => t.Exception, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
        _next = new Pending(key, clip, cancel);
    }

    public async Task PlayAsync(string text, string? voice, double speed, Action onStarted, Action<TextRange> onWord, CancellationToken cancel)
    {
        Task<SpeechClip> pending;
        if (_next is { } next && next.Key == (text, voice, speed))
        {
            _next = null;
            pending = next.Clip;
        }
        else pending = source.SynthesizeAsync(text, voice, speed, cancel);

        var clip = await pending.WaitAsync(cancel);
        var timeline = new WordTimeline(clip.Words);
        TextRange? last = null;
        await output.PlayAsync(clip, onStarted, time =>
        {
            if (timeline.RangeAt(time) is not { } range || range == last) return;
            last = range;
            onWord(range);
        }, cancel);
    }

    public void Pause() => output.Pause();
    public void Resume() => output.Resume();

    public void Stop()
    {
        DropPrefetch();
        output.Stop();
    }

    private void DropPrefetch()
    {
        _next?.Cancel.Cancel();
        _next = null;
    }
}
