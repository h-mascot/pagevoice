using System.Text.RegularExpressions;

namespace PageVoice.Core;

public static partial class TextChunking
{
    [GeneratedRegex(@"\r\n|[\r\v\f\u0085  ]")]
    private static partial Regex LineBreak();

    [GeneratedRegex(@"(\p{L})-[ \t]*\n[ \t]*(\p{L})")]
    private static partial Regex HyphenBreak();

    [GeneratedRegex(@"[^.!?]+(?:[.!?]+|$)")]
    private static partial Regex Sentence();

    [GeneratedRegex(@"\s+")]
    private static partial Regex Whitespace();

    // Same sentence rule as lib/pv-utils.js, but line breaks also end a sentence, for headings and lists.
    public static List<string> SplitIntoSentences(string text)
    {
        var joined = HyphenBreak().Replace(LineBreak().Replace(text, "\n"), "$1$2");
        var sentences = new List<string>();
        foreach (var rawLine in joined.Split('\n'))
        {
            var line = Whitespace().Replace(rawLine, " ").Trim();
            foreach (Match match in Sentence().Matches(line))
            {
                var sentence = match.Value.Trim();
                if (sentence.Length > 0) sentences.Add(sentence);
            }
        }
        return sentences;
    }

    public static List<string> BuildChunks(string text, int maxLength = 1000)
    {
        var chunks = new List<string>();
        foreach (var sentence in SplitIntoSentences(text))
        {
            var rest = sentence;
            while (rest.Length > maxLength)
            {
                var cut = rest.LastIndexOf(' ', maxLength);
                if (cut <= 0) cut = char.IsHighSurrogate(rest[maxLength - 1]) && maxLength > 1 ? maxLength - 1 : maxLength;
                chunks.Add(rest[..cut].Trim());
                rest = rest[cut..].Trim();
            }
            if (rest.Length > 0) chunks.Add(rest);
        }
        return chunks;
    }
}
