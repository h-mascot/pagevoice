namespace PageVoice.Core.Tests;

public class ReaderTests
{
    private sealed class FakePlayer : ISentencePlayer
    {
        public readonly List<string> Spoken = [];
        public readonly List<double> Speeds = [];
        public readonly List<string?> Voices = [];
        public int? FailAt;
        public Exception Failure = new InvalidOperationException("boom");
        public bool Paused;
        public bool Words = true;
        public TaskCompletionSource? Gate;

        public async Task PlayAsync(string text, string? voice, double speed, Action onStarted, Action<TextRange> onWord, CancellationToken cancel)
        {
            if (FailAt == Spoken.Count) throw Failure;
            Spoken.Add(text);
            Speeds.Add(speed);
            Voices.Add(voice);
            onStarted();
            if (Words) onWord(new TextRange(0, Math.Min(3, text.Length)));
            if (Gate is { } gate) await gate.Task.WaitAsync(cancel);
            await Task.Yield();
            cancel.ThrowIfCancellationRequested();
        }
        public void Prefetch(string text, string? voice, double speed) { }
        public void Pause() => Paused = true;
        public void Resume() => Paused = false;
        public void Stop() => Paused = false;
    }

    private readonly FakePlayer _edge = new();
    private readonly FakePlayer _system = new();
    private readonly List<ReaderState> _updates = [];
    private Reader MakeReader()
    {
        var reader = new Reader(new Dictionary<EngineId, ISentencePlayer> { [EngineId.Edge] = _edge, [EngineId.System] = _system });
        reader.Updated += _updates.Add;
        return reader;
    }

    [Fact]
    public async Task ReadsEverySentenceInOrderAndFinishes()
    {
        var reader = MakeReader();
        Assert.True(await reader.ReadAsync("One. Two. Three.", EngineId.Edge, "v", 1.5));
        Assert.Equal(["One.", "Two.", "Three."], _edge.Spoken);
        Assert.Equal([1.5, 1.5, 1.5], _edge.Speeds);
        Assert.Empty(_system.Spoken);
        Assert.Equal(ReaderPhase.Loading, _updates[0].Phase);
        Assert.Equal(3, _updates[0].Total);
        Assert.Equal(ReaderPhase.Finished, reader.State.Phase);
    }

    [Fact]
    public async Task AFailureContinuesFromTheSameSentenceInTheWindowsVoice()
    {
        _edge.FailAt = 1;
        var reader = MakeReader();
        await reader.ReadAsync("One. Two. Three.", EngineId.Edge, "en-GB-SoniaNeural", 1);
        Assert.Equal(["One."], _edge.Spoken);
        Assert.Equal(["Two.", "Three."], _system.Spoken);
        Assert.All(_system.Voices, Assert.Null);
        Assert.Equal(["Edge TTS unavailable — continuing with the Windows voice"], _updates.Select(u => u.Notice).OfType<string>().Distinct());
        Assert.Equal(ReaderPhase.Finished, reader.State.Phase);
    }

    [Fact]
    public async Task ARequestTimeoutFallsBackInsteadOfStopping()
    {
        _edge.FailAt = 0;
        _edge.Failure = new TaskCanceledException("HttpClient timeout");
        var reader = MakeReader();
        await reader.ReadAsync("One.", EngineId.Edge, null, 1);
        Assert.Equal(["One."], _system.Spoken);
        Assert.Equal(ReaderPhase.Finished, reader.State.Phase);
    }

    [Fact]
    public async Task AFailureOfTheWindowsVoiceItselfEndsWithAnError()
    {
        _system.FailAt = 0;
        var reader = MakeReader();
        await reader.ReadAsync("One.", EngineId.System, null, 1);
        Assert.Equal(ReaderPhase.Failed, reader.State.Phase);
        Assert.Equal("boom", reader.State.Error);
    }

    [Fact]
    public async Task ASpeedChangeAppliesFromTheNextSentence()
    {
        var reader = MakeReader();
        reader.Updated += u => { if (u is { Index: 0, Phase: ReaderPhase.Playing }) reader.Speed = 2; };
        await reader.ReadAsync("One. Two.", EngineId.Edge, null, 1);
        Assert.Equal([1, 2], _edge.Speeds);
    }

    [Fact]
    public async Task StopEndsReadingAndReportsIdle()
    {
        _edge.Gate = new();
        var reader = MakeReader();
        var reading = reader.ReadAsync("One. Two.", EngineId.Edge, null, 1);
        Assert.True(reader.IsActive);
        reader.Stop();
        await reading;
        Assert.Equal(["One."], _edge.Spoken);
        Assert.Empty(_system.Spoken);
        Assert.Equal(ReaderPhase.Idle, reader.State.Phase);
    }

    [Fact]
    public async Task NewTextReplacesWhatIsBeingRead()
    {
        _edge.Gate = new();
        var reader = MakeReader();
        var first = reader.ReadAsync("Old one. Old two.", EngineId.Edge, null, 1);
        _edge.Gate = null;
        await reader.ReadAsync("New.", EngineId.Edge, null, 1);
        await first;
        Assert.Equal(["Old one.", "New."], _edge.Spoken);
        Assert.Equal("New.", reader.State.Sentence);
        Assert.Equal(ReaderPhase.Finished, reader.State.Phase);
    }

    [Fact]
    public async Task PauseAndResume()
    {
        _edge.Gate = new();
        var reader = MakeReader();
        var reading = reader.ReadAsync("One.", EngineId.Edge, null, 1);
        reader.TogglePause();
        Assert.Equal(ReaderPhase.Paused, reader.State.Phase);
        Assert.True(_edge.Paused);
        reader.TogglePause();
        Assert.Equal(ReaderPhase.Playing, reader.State.Phase);
        Assert.False(_edge.Paused);
        _edge.Gate.SetResult();
        await reading;
    }

    [Fact]
    public async Task APauseCarriesOverToTheFallbackVoice()
    {
        _edge.Gate = new();
        _system.Gate = new();
        var reader = MakeReader();
        var reading = reader.ReadAsync("One.", EngineId.Edge, null, 1);
        reader.Pause();
        _edge.Gate.SetException(new InvalidOperationException("dropped"));
        SpinWait.SpinUntil(() => _system.Spoken.Count == 1, 2000);
        Assert.True(_system.Paused);
        Assert.Equal(ReaderPhase.Paused, reader.State.Phase);
        _system.Gate.SetResult();
        await reading;
    }

    [Fact]
    public async Task AnEngineWithoutWordTimingsStillShowsAsPlaying()
    {
        _edge.Words = false;
        await MakeReader().ReadAsync("One.", EngineId.Edge, null, 1);
        Assert.Contains(_updates, u => u is { Phase: ReaderPhase.Playing, Index: 0 });
    }

    [Fact]
    public async Task UpdatesCarryTheWordRange()
    {
        await MakeReader().ReadAsync("Alpha beta. Gamma.", EngineId.Edge, null, 1);
        var words = _updates.Where(u => u.Word is not null && u.Phase == ReaderPhase.Playing).ToList();
        Assert.Equal("Alpha beta.", words[0].Sentence);
        Assert.Equal(new TextRange(0, 3), words[0].Word);
        Assert.Equal(1, words[^1].Index);
    }

    [Fact]
    public async Task BlankTextIsNotRead() => Assert.False(await MakeReader().ReadAsync("  ", EngineId.System, null, 1));
}
