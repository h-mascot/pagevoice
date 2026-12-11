namespace PageVoice.Core.Tests;

public class OcrTextTests
{
    [Fact]
    public void LinesAreOrderedAndGroupedIntoParagraphs() =>
        Assert.Equal("Para one starts second line of para one\n\nPara two after a gap", OcrText.Join(
        [
            new("second line of para one", 10, 14, 90, 18),
            new("Para one starts", 10, 10, 90, 14),
            new("Para two after a gap", 10, 30, 90, 34),
        ]));

    [Fact]
    public void SameRowReadsLeftToRightAndHyphenatedBreaksRejoin() =>
        Assert.Equal("left right an example here", OcrText.Join(
        [
            new("right", 50, 10, 60, 14),
            new("left", 10, 10.5, 20, 14.5),
            new("an exam-", 10, 15, 50, 19),
            new("ple here", 10, 20, 50, 24),
        ]));

    [Fact]
    public void BlankInputGivesEmptyText()
    {
        Assert.Equal("", OcrText.Join([]));
        Assert.Equal("", OcrText.Join([new("  ", 0, 0, 1, 1)]));
    }
}
