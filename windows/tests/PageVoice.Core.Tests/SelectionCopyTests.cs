namespace PageVoice.Core.Tests;

public class SelectionCopyTests
{
    private sealed class FakeClipboard(string text) : IClipboard
    {
        public List<ClipboardEntry> Entries = [new(13, System.Text.Encoding.Unicode.GetBytes(text)), new(49161, [9, 9])];
        public bool Locked;
        public uint SequenceNumber { get; private set; }
        public string? Text;
        public ClipboardSnapshot? Snapshot() => Locked ? null : new ClipboardSnapshot([.. Entries]);
        public bool Restore(ClipboardSnapshot snapshot)
        {
            Entries = [.. snapshot.Entries];
            SequenceNumber++;
            return true;
        }
        public string? GetText() => Text;
        public void Clear() { Entries = []; Text = null; SequenceNumber++; }
        public void Copy(string value) { Clear(); Text = value; SequenceNumber++; }
    }

    private static Task<string?> Read(IClipboard clipboard, Action copy, int timeoutMs = 300) =>
        SelectionCopy.ReadAsync(clipboard, copy, TimeSpan.FromMilliseconds(timeoutMs), TimeSpan.FromMilliseconds(5));

    [Fact]
    public async Task ReturnsTheCopiedTextAndRestoresThePreviousClipboard()
    {
        var clipboard = new FakeClipboard("user's clipboard");
        var original = clipboard.Entries.ToArray();
        Assert.Equal("selected words", await Read(clipboard, () => clipboard.Copy("selected words")));
        Assert.Equal(original, clipboard.Entries);
    }

    [Fact]
    public async Task LeavesTheClipboardAloneWhenNothingIsCopied()
    {
        var clipboard = new FakeClipboard("keep me");
        Assert.Null(await Read(clipboard, () => { }, 50));
        Assert.Equal(0u, clipboard.SequenceNumber);
    }

    [Fact]
    public async Task ABlankCopyIsNoSelectionButStillRestores()
    {
        var clipboard = new FakeClipboard("keep me");
        var original = clipboard.Entries.ToArray();
        Assert.Null(await Read(clipboard, () => clipboard.Copy("  \r\n")));
        Assert.Equal(original, clipboard.Entries);
    }

    [Fact]
    public async Task WaitsForTextThatArrivesAfterTheClipboardIsEmptied()
    {
        var clipboard = new FakeClipboard("keep me");
        Assert.Equal("slow", await Read(clipboard, () =>
        {
            clipboard.Clear();
            _ = Task.Delay(40).ContinueWith(_ => clipboard.Copy("slow"));
        }, 2000));
    }

    [Fact]
    public async Task NeverCopiesWhenTheClipboardCannotBeSaved()
    {
        var copied = false;
        Assert.Null(await Read(new FakeClipboard("precious") { Locked = true }, () => copied = true, 50));
        Assert.False(copied);
    }

    [Theory]
    [InlineData("WindowsTerminal", CopyKeys.None)]
    [InlineData("cmd", CopyKeys.None)]
    [InlineData("PuTTY", CopyKeys.None)]
    [InlineData("Code", CopyKeys.CtrlInsert)]
    [InlineData("idea64", CopyKeys.CtrlInsert)]
    [InlineData("chrome", CopyKeys.CtrlC)]
    [InlineData("WINWORD", CopyKeys.CtrlC)]
    [InlineData(null, CopyKeys.CtrlC)]
    public void NeverSendsCtrlCToATerminal(string? process, CopyKeys expected) => Assert.Equal(expected, SelectionCopy.KeysFor(process, null));

    [Fact]
    public void RecognisesAConsoleWindowByItsClass() => Assert.Equal(CopyKeys.None, SelectionCopy.KeysFor("myserver", "ConsoleWindowClass"));
}
