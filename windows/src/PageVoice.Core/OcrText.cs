namespace PageVoice.Core;

// A recognised line in image pixels, with y growing downward.
public readonly record struct OcrLine(string Text, double Left, double Top, double Right, double Bottom)
{
    public double MiddleY => (Top + Bottom) / 2;
}

public static class OcrText
{
    private const double ParagraphGapRatio = 0.75;

    private sealed class Row(OcrLine first)
    {
        public readonly List<OcrLine> Lines = [first];
        public double Top = first.Top;
        public double Bottom = first.Bottom;
    }

    public static string Join(IEnumerable<OcrLine> lines)
    {
        var rows = new List<Row>();
        foreach (var line in lines.Select(l => l with { Text = l.Text.Trim() }).Where(l => l.Text.Length > 0).OrderBy(l => l.Top).ThenBy(l => l.Left))
        {
            if (rows.Count > 0 && line.MiddleY >= rows[^1].Top && line.MiddleY <= rows[^1].Bottom)
            {
                var row = rows[^1];
                row.Lines.Add(line);
                row.Top = Math.Min(row.Top, line.Top);
                row.Bottom = Math.Max(row.Bottom, line.Bottom);
            }
            else rows.Add(new Row(line));
        }
        if (rows.Count == 0) return "";

        var medianHeight = rows.Select(r => r.Bottom - r.Top).Order().ElementAt(rows.Count / 2);
        var paragraphs = new List<string>();
        var current = "";
        for (var i = 0; i < rows.Count; i++)
        {
            if (i > 0 && rows[i].Top - rows[i - 1].Bottom > medianHeight * ParagraphGapRatio)
            {
                paragraphs.Add(current);
                current = "";
            }
            current = Append(current, string.Join(' ', rows[i].Lines.OrderBy(l => l.Left).Select(l => l.Text)));
        }
        paragraphs.Add(current);
        return string.Join("\n\n", paragraphs);
    }

    private static string Append(string paragraph, string row)
    {
        if (paragraph.Length == 0) return row;
        var hyphenated = paragraph.Length > 1 && paragraph[^1] == '-' && char.IsLetter(paragraph[^2]) && char.IsLower(row[0]);
        return hyphenated ? paragraph[..^1] + row : paragraph + " " + row;
    }
}
