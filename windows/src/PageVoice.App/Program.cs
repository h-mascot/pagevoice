using System.Windows;

namespace PageVoice.App;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        using var single = new Mutex(true, @"Local\PageVoice.SingleInstance", out var isFirst);
        if (!isFirst)
        {
            MessageBox.Show("PageVoice is already running. Look for its icon in the system tray.", "PageVoice");
            return;
        }
        System.Windows.Forms.Application.EnableVisualStyles();
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        using var controller = new AppController(new AppSettings(AppSettings.DefaultPath));
        app.Startup += (_, _) => controller.Start();
        app.Run();
    }
}
