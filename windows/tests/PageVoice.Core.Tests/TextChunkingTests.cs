namespace PageVoice.Core.Tests;

public class TextChunkingTests
{
    [Fact]
    public void SplitsSentencesLikeTheExtension()
    {
        Assert.Equal(["Hello world.", "How are you?", "Fine!"], TextChunking.SplitIntoSentences("Hello world. How are you? Fine!"));
        Assert.Equal(["No terminal punctuation"], TextChunking.SplitIntoSentences("No terminal punctuation"));
        Assert.Equal(["Wait...", "what?!", "Yes."], TextChunking.SplitIntoSentences("Wait... what?! Yes."));
    }

    [Theory]
    [InlineData("")]
    [InlineData("   \n\t ")]
    [InlineData("\r\n\r\n")]
    public void BlankTextHasNoSentences(string text) => Assert.Empty(TextChunking.SplitIntoSentences(text));

    [Theory]
    [InlineData("\n")]
    [InlineData("\r\n")]
    [InlineData("\r")]
    [InlineData("\v")]
    public void EveryKindOfLineBreakEndsASentence(string br)
    {
        Assert.Equal(["Introduction", "The body starts here.", "It continues."],
            TextChunking.SplitIntoSentences($"Introduction{br}The body starts here. It continues."));
        Assert.Equal(["• one", "• two", "last"], TextChunking.SplitIntoSentences($"• one{br}• two{br}{br}last"));
    }

    [Theory]
    [InlineData("An exam-\nple sentence.")]
    [InlineData("An exam-\r\nple sentence.")]
    public void HyphenatedLineBreaksAreRejoined(string text) =>
        Assert.Equal(["An example sentence."], TextChunking.SplitIntoSentences(text));

    [Fact]
    public void LongSentencesAreSplitToTheLimit()
    {
        var chunks = TextChunking.BuildChunks("Short one. " + new string('a', 25) + ".", 10);
        Assert.Equal("Short one.", chunks[0]);
        Assert.Equal(4, chunks.Count);
        Assert.All(chunks, c => Assert.True(c.Length <= 10));
        Assert.Empty(TextChunking.BuildChunks("  ", 10));
    }

    [Fact]
    public void LongSentencesBreakBetweenWordsWhenTheyCan() =>
        Assert.Equal(["alpha beta", "gamma"], TextChunking.BuildChunks("alpha beta gamma", 12));

    [Fact]
    public void SplittingNeverCutsAnEmojiInHalf()
    {
        var chunks = TextChunking.BuildChunks(string.Concat(Enumerable.Repeat("😀", 7)), 5);
        Assert.Equal(string.Concat(Enumerable.Repeat("😀", 7)), string.Concat(chunks));
        Assert.All(chunks, c => Assert.False(char.IsHighSurrogate(c[^1])));
    }
}
