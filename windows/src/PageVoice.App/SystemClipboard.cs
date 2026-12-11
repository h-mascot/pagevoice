using System.Runtime.InteropServices;

namespace PageVoice.App;

internal sealed class SystemClipboard(nint owner) : IClipboard
{
    private const uint CF_BITMAP = 2, CF_METAFILEPICT = 3, CF_PALETTE = 9, CF_UNICODETEXT = 13, CF_ENHMETAFILE = 14;
    private const uint CF_OWNERDISPLAY = 0x80, CF_GDIOBJLAST = 0x3FF;
    private const uint GMEM_MOVEABLE = 2;

    // OLE bookkeeping that points at the app that copied; it is meaningless once we own the clipboard.
    private static readonly uint[] OleFormats = [Native.RegisterClipboardFormat("DataObject"), Native.RegisterClipboardFormat("Ole Private Data")];
    private static readonly uint ExcludeFromHistory = Native.RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing");

    public uint SequenceNumber => Native.GetClipboardSequenceNumber();

    public ClipboardSnapshot? Snapshot() => WithClipboard<ClipboardSnapshot?>(null, () =>
    {
        var entries = new List<ClipboardEntry>();
        for (var format = Native.EnumClipboardFormats(0); format != 0; format = Native.EnumClipboardFormats(format))
        {
            if (!CanSave(format) || Native.GetClipboardData(format) is var handle && handle == 0) continue;
            if (Read(format, handle) is { } data) entries.Add(new ClipboardEntry(format, data));
        }
        return new ClipboardSnapshot(entries);
    });

    public bool Restore(ClipboardSnapshot snapshot) => WithClipboard(false, () =>
    {
        Native.EmptyClipboard();
        foreach (var entry in snapshot.Entries) Write(entry.Format, entry.Data);
        // Windows already has this item in its clipboard history from when the user copied it.
        if (snapshot.Entries.Count > 0) Write(ExcludeFromHistory, [0]);
        return true;
    });

    public string? GetText() => WithClipboard<string?>(null, () =>
    {
        if (Native.GetClipboardData(CF_UNICODETEXT) is var handle && handle == 0) return null;
        return Read(CF_UNICODETEXT, handle) is { } data ? MemoryMarshal.Cast<byte, char>(data).ToString().Split('\0')[0] : null;
    });

    // Windows rebuilds CF_BITMAP from the saved DIB, so images survive without the GDI handle formats.
    private static bool CanSave(uint format) =>
        format is not (CF_BITMAP or CF_METAFILEPICT or CF_PALETTE or (>= CF_OWNERDISPLAY and <= CF_GDIOBJLAST)) && !OleFormats.Contains(format);

    private static byte[]? Read(uint format, nint handle)
    {
        if (format == CF_ENHMETAFILE)
        {
            var bits = new byte[Native.GetEnhMetaFileBits(handle, 0, null)];
            return Native.GetEnhMetaFileBits(handle, (uint)bits.Length, bits) > 0 ? bits : null;
        }
        var pointer = Native.GlobalLock(handle);
        if (pointer == 0) return null;
        try
        {
            var data = new byte[(int)Native.GlobalSize(handle)];
            Marshal.Copy(pointer, data, 0, data.Length);
            return data;
        }
        finally { Native.GlobalUnlock(handle); }
    }

    private static void Write(uint format, byte[] data)
    {
        if (format == CF_ENHMETAFILE)
        {
            var metafile = Native.SetEnhMetaFileBits((uint)data.Length, data);
            if (metafile != 0 && Native.SetClipboardData(format, metafile) == 0) Native.DeleteEnhMetaFile(metafile);
            return;
        }
        var handle = Native.GlobalAlloc(GMEM_MOVEABLE, (nuint)data.Length);
        if (handle == 0) return;
        var pointer = Native.GlobalLock(handle);
        if (pointer != 0)
        {
            Marshal.Copy(data, 0, pointer, data.Length);
            Native.GlobalUnlock(handle);
        }
        // The clipboard owns the memory once this succeeds.
        if (Native.SetClipboardData(format, handle) == 0) Native.GlobalFree(handle);
    }

    private T WithClipboard<T>(T unavailable, Func<T> work)
    {
        // Other apps hold the clipboard for a few milliseconds at a time.
        for (var attempt = 0; !Native.OpenClipboard(owner); attempt++)
        {
            if (attempt == 10) return unavailable;
            Thread.Sleep(10);
        }
        try { return work(); }
        finally { Native.CloseClipboard(); }
    }
}
