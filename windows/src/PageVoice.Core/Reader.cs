namespace PageVoice.Core;

public enum ReaderPhase { Idle, Loading, Playing, Paused, Finished, Failed }

public sealed record ReaderState(
    ReaderPhase Phase = ReaderPhase.Idle,
    string Sentence = "",
    int Index = 0,
    int Total = 0,
    TextRange? Word = null,
    string? Notice = null,
    string? Error = null);

// Reads one text at a time, sentence by sentence. Call it from a single thread.
public sealed class Reader(IReadOnlyDictionary<EngineId, ISentencePlayer> players)
{
    private const EngineId Fallback = EngineId.System;

    private CancellationTokenSource? _reading;
    private ISentencePlayer? _current;
    private bool _paused;

    public event Action<ReaderState>? Updated;
    public ReaderState State { get; private set; } = new();
    public double Speed { get; set; } = 1;
    public bool IsActive => State.Phase is ReaderPhase.Loading or ReaderPhase.Playing or ReaderPhase.Paused;

    public async Task<bool> ReadAsync(string text, EngineId engine, string? voice, double speed)
    {
        var chunks = TextChunking.BuildChunks(text);
        if (chunks.Count == 0) return false;
        Halt();
        var cancel = (_reading = new CancellationTokenSource()).Token;
        Speed = speed;
        string? notice = null;

        for (var index = 0; index < chunks.Count;)
        {
            var player = players[engine];
            _current = player;
            Publish(new ReaderState(index == 0 ? ReaderPhase.Loading : ReaderPhase.Playing, chunks[index], index, chunks.Count, Notice: notice));
            if (cancel.IsCancellationRequested) return true;
            if (_paused) player.Pause();
            try
            {
                var playing = player.PlayAsync(chunks[index], voice, Speed,
                    () => { if (!cancel.IsCancellationRequested) Publish(State with { Phase = ReaderPhase.Playing }); },
                    word => { if (!cancel.IsCancellationRequested) Publish(State with { Phase = ReaderPhase.Playing, Word = word }); },
                    cancel);
                if (index + 1 < chunks.Count && !cancel.IsCancellationRequested) player.Prefetch(chunks[index + 1], voice, Speed);
                await playing;
                if (cancel.IsCancellationRequested) return true;
                index++;
            }
            catch (Exception) when (cancel.IsCancellationRequested) { return true; }
            catch (Exception e)
            {
                if (engine == Fallback)
                {
                    _current = null;
                    Publish(State with { Phase = ReaderPhase.Failed, Error = e.Message });
                    return true;
                }
                player.Stop();
                notice = $"{AppSettings.DisplayName(engine)} unavailable — continuing with the Windows voice";
                engine = Fallback;
                voice = null;
            }
        }
        _current = null;
        Publish(State with { Phase = ReaderPhase.Finished, Word = null });
        return true;
    }

    public void Pause()
    {
        if (State.Phase is not (ReaderPhase.Playing or ReaderPhase.Loading)) return;
        _paused = true;
        _current?.Pause();
        Publish(State);
    }

    public void Resume()
    {
        if (State.Phase != ReaderPhase.Paused) return;
        _paused = false;
        _current?.Resume();
        Publish(State with { Phase = ReaderPhase.Playing });
    }

    public void TogglePause()
    {
        if (State.Phase == ReaderPhase.Paused) Resume();
        else Pause();
    }

    public void Stop()
    {
        Halt();
        Publish(new ReaderState());
    }

    private void Halt()
    {
        _reading?.Cancel();
        _paused = false;
        _current = null;
        foreach (var player in players.Values) player.Stop();
    }

    private void Publish(ReaderState state)
    {
        if (_paused && state.Phase is (ReaderPhase.Playing or ReaderPhase.Loading)) state = state with { Phase = ReaderPhase.Paused };
        State = state;
        Updated?.Invoke(state);
    }
}
