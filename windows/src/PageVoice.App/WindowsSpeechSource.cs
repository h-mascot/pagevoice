using System.Globalization;
using System.IO;
using Windows.Media.Core;
using Windows.Media.SpeechSynthesis;

namespace PageVoice.App;

internal sealed class WindowsSpeechSource : ISpeechSource
{
    public static IReadOnlyList<VoiceInformation> AvailableVoices()
    {
        var language = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
        var matching = SpeechSynthesizer.AllVoices.Where(v => v.Language.StartsWith(language, StringComparison.OrdinalIgnoreCase)).ToList();
        return [.. (matching.Count > 0 ? matching : SpeechSynthesizer.AllVoices).OrderBy(v => v.DisplayName)];
    }

    public async Task<SpeechClip> SynthesizeAsync(string text, string? voice, double speed, CancellationToken cancel)
    {
        using var synthesizer = new SpeechSynthesizer();
        var voices = AvailableVoices();
        if (voices.Count == 0)
            throw new InvalidOperationException("Windows has no voices installed. Add one in Settings → Time & language → Speech.");
        var systemDefault = SpeechSynthesizer.DefaultVoice?.Id;
        synthesizer.Voice = SpeechSynthesizer.AllVoices.FirstOrDefault(v => v.Id == voice) ?? voices.FirstOrDefault(v => v.Id == systemDefault) ?? voices[0];
        synthesizer.Options.SpeakingRate = speed;
        synthesizer.Options.IncludeWordBoundaryMetadata = true;
        synthesizer.Options.AppendedSilence = SpeechAppendedSilence.Min;

        using var stream = await synthesizer.SynthesizeTextToStreamAsync(text).AsTask(cancel);
        using var audio = new MemoryStream();
        await stream.AsStreamForRead().CopyToAsync(audio, cancel);
        return new SpeechClip(audio.ToArray(), stream.ContentType, Marks(stream, text.Length));
    }

    private static List<WordMark> Marks(SpeechSynthesisStream stream, int textLength)
    {
        var marks = new List<WordMark>();
        foreach (var cue in stream.TimedMetadataTracks.SelectMany(track => track.Cues).OfType<SpeechCue>().OrderBy(cue => cue.StartTime))
        {
            // Both positions are inclusive.
            if (cue.StartPositionInInput is not { } start || cue.EndPositionInInput is not { } end) continue;
            if (start >= 0 && end >= start && end < textLength) marks.Add(new WordMark(cue.StartTime.TotalSeconds, new TextRange(start, end - start + 1)));
        }
        return marks;
    }
}
