using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

[assembly: CollectionBehavior(DisableTestParallelization = true)]

namespace PageVoice.App.Tests;

// One real UI thread shared by every test, plus real mouse and keyboard input.
internal static partial class Desktop
{
    private static readonly Lazy<Dispatcher> Ui = new(() =>
    {
        var ready = new TaskCompletionSource<Dispatcher>();
        var thread = new Thread(() =>
        {
            _ = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext());
            ready.SetResult(Dispatcher.CurrentDispatcher);
            Dispatcher.Run();
        }) { IsBackground = true };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        return ready.Task.Result;
    });

    public static Task Run(Func<Task> test) => Ui.Value.InvokeAsync(test).Task.Unwrap().WaitAsync(TimeSpan.FromSeconds(60));

    public static async Task<bool> Until(Func<bool> condition, int milliseconds = 5000)
    {
        for (var waited = 0; waited < milliseconds; waited += 20)
        {
            if (condition()) return true;
            await Task.Delay(20);
        }
        return condition();
    }

    public static async Task Drag(int x1, int y1, int x2, int y2)
    {
        const uint down = 2, up = 4, move = 1;
        SetCursorPos(x1, y1);
        await Task.Delay(50);
        mouse_event(down, 0, 0, 0, 0);
        await Task.Delay(50);
        for (var step = 1; step <= 5; step++)
        {
            SetCursorPos(x1 + (x2 - x1) * step / 5, y1 + (y2 - y1) * step / 5);
            mouse_event(move, 0, 0, 0, 0);
            await Task.Delay(30);
        }
        mouse_event(up, 0, 0, 0, 0);
        await Task.Delay(100);
    }

    public static void Press(params ushort[] keys) =>
        Native.SendKeys([.. keys.Select(k => (k, true)), .. keys.Reverse().Select(k => (k, false))]);

    // A window from "another app", with its text selected and the keyboard focus.
    public static async Task<Forms.Form> ShowTextApp(string text)
    {
        var box = new Forms.TextBox { Multiline = true, Dock = Forms.DockStyle.Fill, Text = text, HideSelection = false };
        var form = new Forms.Form { Text = "Another app", Width = 600, Height = 200, StartPosition = Forms.FormStartPosition.Manual, Location = new System.Drawing.Point(40, 40), TopMost = true };
        form.Controls.Add(box);
        form.Show();
        // Windows only lets a process take the foreground after some input. The unassigned key stops Alt opening a menu.
        Press(0x12, 0xE8);
        Native.SetForegroundWindow(form.Handle);
        form.Activate();
        box.Focus();
        box.SelectAll();
        Assert.True(await Until(() => Native.GetForegroundWindow() == form.Handle && box.Focused), "the test window did not get the focus");
        return form;
    }

    public static void Screenshot(string name)
    {
        if (Environment.GetEnvironmentVariable("PAGEVOICE_SCREENSHOTS") is not { Length: > 0 } folder) return;
        Directory.CreateDirectory(folder);
        var area = Forms.SystemInformation.VirtualScreen;
        using var image = new Bitmap(area.Width, area.Height);
        using (var graphics = Graphics.FromImage(image)) graphics.CopyFromScreen(area.Location, System.Drawing.Point.Empty, area.Size);
        image.Save(Path.Combine(folder, name + ".png"));
    }

    public static AppSettings NewSettings() =>
        new(Path.Combine(Path.GetTempPath(), "pagevoice-tests", Guid.NewGuid().ToString("N"), "settings.json"));

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool SetCursorPos(int x, int y);

    [LibraryImport("user32.dll")]
    private static partial void mouse_event(uint flags, int dx, int dy, uint data, nint extra);
}
